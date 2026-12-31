import {
  env, full, AutoModel, AutoProcessor, AutoTokenizer, MoonshineForConditionalGeneration, Tensor, WhisperForConditionalGeneration,
} from '@huggingface/transformers';
import { Segmenter, clean, join } from './segmenter.js';

env.allowLocalModels = false;
if (MODEL_HOST) env.remoteHost = MODEL_HOST; // tests use a local copy of the models
env.useWasmCache = false; // it would load code from a blob URL, which extensions forbid
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('ort-wasm-simd-threaded.asyncify.mjs', self.location.href).href,
  wasm: new URL('ort-wasm-simd-threaded.asyncify.wasm', self.location.href).href,
};
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency - 1)) : 1;

const MODELS = {
  base: ['onnx-community/whisper-base', '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c'],
  small: ['onnx-community/whisper-small', '36050c46d777d46dc4b5f43f6d90574fc38f8732'],
};
// English only, and several times faster than Whisper without a graphics card.
const MOONSHINE = ['onnx-community/moonshine-base-ONNX', 'b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad'];
const VAD = ['onnx-community/silero-vad', 'e71cae966052b992a7eca6b17738916ce0eca4ec'];
const MAX_WAITING_SECONDS = 20;

let lastStatus;
const status = (text) => { if (text !== lastStatus) postMessage({ type: 'status', text: lastStatus = text }); };
const seconds = (phrase) => phrase.frames.length * 0.032;

let settings;
let vad, whisper, moonshine, languageTokens;

const incoming = [];       // sound frames not looked at yet
const phrases = [];        // finished phrases waiting to be written down
const segmenter = new Segmenter();
let vadState = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
const RATE = new Tensor('int64', new BigInt64Array([16000n]), []);

let detected = null;       // { language, evidence, sure }
let sinceCheck = 0;
let guess = { id: 0, length: 0 };
let cost = Infinity;       // milliseconds the last phrase took

async function hasGpu() {
  try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; }
}

const files = new Map();
function progress_callback(p) {
  if (p.status !== 'progress' || !p.total) return;
  files.set(p.name + p.file, [p.loaded, p.total]);
  let loaded = 0, total = 0;
  for (const [l, t] of files.values()) { loaded += l; total += t; }
  if (total > 1e7) status(`Loading the speech model… ${Math.floor((loaded / total) * 20) * 5}% of ${Math.round(total / 1e6)} MB`);
}

async function loadModel(Model, [id, revision], device, dtype) {
  const [processor, tokenizer, model] = await Promise.all([
    AutoProcessor.from_pretrained(id, { revision }),
    AutoTokenizer.from_pretrained(id, { revision }),
    Model.from_pretrained(id, { revision, device, dtype, progress_callback }),
  ]);
  return { processor, tokenizer, model };
}

const SMALLEST = { encoder_model: 'q8', decoder_model_merged: 'q8' };

async function loadWhisper() {
  const name = MODELS[settings.model] ?? MODELS.base;
  if (await hasGpu()) {
    try {
      whisper = await loadModel(WhisperForConditionalGeneration, name, 'webgpu', { encoder_model: 'fp32', decoder_model_merged: 'q4' });
      status('Preparing the graphics card…');
      await withWhisper(await listen(new Float32Array(16000)), 1, 'en');
    } catch (e) {
      console.warn('Graphics card not usable, using the processor instead', e);
      whisper = null;
    }
  }
  whisper ??= await loadModel(WhisperForConditionalGeneration, name, 'wasm', SMALLEST);
  languageTokens = Object.entries(whisper.model.generation_config.lang_to_id).map(([token, i]) => [token.slice(2, -2), i]);
}

/** Loads whatever the current settings need and is not loaded yet. */
async function prepare() {
  const english = settings.spoken === 'en';
  const fast = settings.model === 'base';
  const missing = [];
  if (!vad) missing.push(async () => { vad = await AutoModel.from_pretrained(VAD[0], { revision: VAD[1], config: { model_type: 'custom' }, dtype: 'fp32', device: 'wasm' }); });
  if (!moonshine && fast && (english || settings.spoken === 'auto')) missing.push(async () => { moonshine = await loadModel(MoonshineForConditionalGeneration, MOONSHINE, 'wasm', SMALLEST); });
  if (!whisper && !(fast && english)) missing.push(loadWhisper);
  if (!missing.length) return;
  status('Loading the speech model…');
  for (const load of missing) await load();
  incoming.length = phrases.length = 0; // sound from while the model loaded is old news
  status('Listening…');
}

/** The slow half of Whisper. Its result serves both the language check and the text. */
async function listen(audio) {
  const { model, processor } = whisper;
  const { input_features } = await processor(audio);
  if (!model.forward_params.includes('encoder_outputs')) model.forward_params = [...model.forward_params, 'encoder_outputs'];
  return model._prepare_encoder_decoder_kwargs_for_generation({
    inputs_tensor: input_features, model_inputs: { input_features }, model_input_name: 'input_features', generation_config: model.generation_config,
  });
}

/** The language to use without checking again, or null when it is time to check. */
function knownLanguage(length) {
  if (settings.spoken !== 'auto') return settings.spoken;
  if (!detected) return null;
  if (detected.sure && length < 1.5) return detected.language; // too short to tell
  return detected.sure && ++sinceCheck < 10 ? detected.language : null;
}

// Short phrases mislead, so evidence adds up over phrases and older evidence slowly fades.
async function findLanguage(heard, length) {
  const { logits } = await whisper.model({
    ...heard, decoder_input_ids: full([1, 1], BigInt(whisper.model.generation_config.decoder_start_token_id)),
  });
  const scores = languageTokens.map(([, i]) => logits.data[i]);
  const top = Math.max(...scores);
  const total = Math.log(scores.reduce((sum, x) => sum + Math.exp(x - top), 0)) + top;
  const weight = Math.min(1, length / 3);
  const evidence = scores.map((x, i) => (detected?.evidence[i] ?? 0) * 0.7 + (x - total) * weight);
  const order = evidence.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0]);
  detected = { language: languageTokens[order[0][1]][0], evidence, sure: order[0][0] - order[1][0] > 1.5 };
  sinceCheck = 0;
  return detected.language;
}

const decode = ({ tokenizer }, output) => tokenizer.batch_decode(output, { skip_special_tokens: true })[0];

// The token limits and the repeat limit stop the models from looping on unclear sound.
async function withWhisper(heard, length, language) {
  const max_new_tokens = Math.min(200, Math.ceil(16 + length * 14));
  return decode(whisper, await whisper.model.generate({ ...heard, language, task: 'transcribe', max_new_tokens, no_repeat_ngram_size: 6 }));
}

async function withMoonshine(audio, length) {
  const inputs = await moonshine.processor(audio);
  return decode(moonshine, await moonshine.model.generate({ ...inputs, max_new_tokens: Math.ceil(8 + length * 7), no_repeat_ngram_size: 6 }));
}

async function transcribe(audio) {
  const length = audio.length / 16000;
  const fastEnglish = settings.model === 'base' && moonshine;
  let language = knownLanguage(length);
  const quick = (code) => code === 'en' && fastEnglish;
  const heard = quick(language) ? null : await listen(audio);
  language ??= await findLanguage(heard, length);
  const text = quick(language) ? await withMoonshine(audio, length) : await withWhisper(heard, length, language);
  return { language, text: clean(text) };
}

async function hear({ frame, at }) {
  const { output, stateN } = await vad({ input: new Tensor('float32', frame, [1, 512]), sr: RATE, state: vadState });
  vadState = stateN;
  const done = segmenter.push(frame, output.data[0]);
  if (done) phrases.push({ ...done, at });
}

async function writeDown(phrase, final) {
  const began = performance.now();
  const { text, language } = await transcribe(join(phrase.frames));
  cost = performance.now() - began;
  // ms: time to write it down. late: time since the phrase ended, waiting included.
  if (text) postMessage({ type: 'caption', id: phrase.id, text, language, sure: settings.spoken !== 'auto' || !!detected?.sure, final, ms: Math.round(cost), late: final ? Math.round(performance.now() - phrase.at) : undefined });
}

// One loop does everything in turn, because the engine runs one job at a time.
let lagging = false;
async function run() {
  for (;;) {
    await prepare();
    if (incoming.length) { await hear(incoming.shift()); continue; }

    let waiting = phrases.reduce((sum, p) => sum + seconds(p), 0);
    if (waiting > MAX_WAITING_SECONDS) {
      while (waiting > MAX_WAITING_SECONDS / 2) waiting -= seconds(phrases.shift());
      if (!lagging) status(settings.model === 'base' ? 'This computer cannot keep up, so some lines are skipped.' : 'This computer cannot keep up. Choose the Faster model.');
      lagging = true;
    }
    if (phrases.length) { await writeDown(phrases.shift(), true); continue; }

    // Show an early guess while someone is still talking, if this computer is quick enough.
    const now = segmenter.current;
    if (now && cost < 900) {
      const already = guess.id === now.id ? guess.length : 0;
      if (now.frames.length - already > 38) {
        guess = { id: now.id, length: now.frames.length };
        await writeDown({ id: now.id, frames: [...now.frames] }, false);
        continue;
      }
    }
    await new Promise((resolve) => { wake = resolve; });
  }
}

let wake = () => {};
self.onmessage = ({ data }) => {
  if (data.type === 'audio') { incoming.push({ frame: data.frame, at: performance.now() }); wake(); }
  if (data.type === 'settings') {
    if (data.settings.spoken !== settings.spoken) detected = null;
    settings = data.settings;
  }
  if (data.type === 'start') {
    settings = data.settings;
    run().catch((e) => {
      console.error(e);
      const offline = /fetch|network|\(429\)/i.test(e.message);
      postMessage({ type: 'fatal', error: offline ? 'Could not download the speech model. Check your internet connection, or try again in a few minutes.' : `The speech engine stopped: ${e.message}` });
    });
  }
};
