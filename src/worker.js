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

// Whisper sizes, from the quickest to the most accurate.
const WHISPER = {
  tiny: ['onnx-community/whisper-tiny', 'ff4177021cc41f7db950912b73ea4fdf7d01d8e7'],
  base: ['onnx-community/whisper-base', '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c'],
  small: ['onnx-community/whisper-small', '36050c46d777d46dc4b5f43f6d90574fc38f8732'],
};
// English only, and several times faster than Whisper without a graphics card.
const MOONSHINE = {
  tiny: ['onnx-community/moonshine-tiny-ONNX', 'a6da1241cd305dcd64eab1edbd615f2bb9aabb95'],
  base: ['onnx-community/moonshine-base-ONNX', 'b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad'],
};
// From the quickest setup to the most accurate. A computer that cannot keep up moves one step down.
const LEVELS = [
  { english: 'tiny', other: 'tiny' },
  { english: 'base', other: 'tiny' },
  { english: 'base', other: 'base' },
  { other: 'small' },
];
const startLevel = ({ device, model }) => (device === 'pi' ? { base: 1, small: 2 } : { base: 2, small: 3 })[model];
const VAD = ['onnx-community/silero-vad', 'e71cae966052b992a7eca6b17738916ce0eca4ec'];
const MAX_WAITING_SECONDS = 5;
const MAX_WAITING_AHEAD = 15; // when the sound comes ahead of the picture, there is time

let lastStatus;
const status = (text) => { if (text !== lastStatus) postMessage({ type: 'status', text: lastStatus = text }); };
const seconds = (phrase) => phrase.frames.length * 0.032;

let settings;
let vad;
const moonshines = {};     // loaded Moonshine models by size
const whispers = {};       // loaded Whisper models by size
let level;                 // index into LEVELS

const incoming = [];       // sound frames not looked at yet
const phrases = [];        // finished phrases waiting to be written down
let segmenter = new Segmenter();
let vadState = new Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
const RATE = new Tensor('int64', new BigInt64Array([16000n]), []);

let detected = null;       // { language, evidence, sure }
let sinceCheck = 0;
let guess = { id: 0, length: 0 };
let cost = 500;            // milliseconds the last phrase took

async function hasGpu() {
  try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; }
}

const files = new Map();
let quiet = false;         // loading behind running subtitles
function progress_callback(p) {
  if (quiet || p.status !== 'progress' || !p.total) return;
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

const TOO_SLOW = 2500; // milliseconds for one second of sound

async function loadWhisper(name) {
  let engine = null;
  // The tiny one only checks the language and is quick everywhere, so it skips the slow graphics card start-up.
  if (name !== 'tiny' && settings.device !== 'pi' && await hasGpu()) {
    try {
      engine = await loadModel(WhisperForConditionalGeneration, WHISPER[name], 'webgpu', { encoder_model: 'fp32', decoder_model_merged: 'q4' });
      status('Preparing the graphics card…');
      let took;
      for (let i = 0; i < 2; i++) { // the first run compiles, the second shows the real speed
        const began = performance.now();
        await withWhisper(engine, await listen(engine, new Float32Array(16000)), 1, 'en');
        took = performance.now() - began;
      }
      if (took > TOO_SLOW) throw new Error(`it needs ${Math.round(took)} ms for one second of sound`);
    } catch (e) {
      console.warn('Graphics card not usable, using the processor instead.', e);
      await engine?.model.dispose().catch(() => {});
      engine = null;
    }
  }
  engine ??= await loadModel(WhisperForConditionalGeneration, WHISPER[name], 'wasm', SMALLEST);
  engine.languages = Object.entries(engine.model.generation_config.lang_to_id).map(([token, i]) => [token.slice(2, -2), i]);
  whispers[name] = engine;
}

/** Loads whatever the current settings need and is not loaded yet. */
async function prepare() {
  const { english, other } = LEVELS[level];
  const auto = settings.spoken === 'auto';
  const missing = [];
  if (!vad) missing.push(AutoModel.from_pretrained(VAD[0], { revision: VAD[1], config: { model_type: 'custom' }, dtype: 'fp32', device: 'wasm' }).then((model) => { vad = model; }));
  if (english && !moonshines[english] && (auto || settings.spoken === 'en')) missing.push(loadModel(MoonshineForConditionalGeneration, MOONSHINE[english], 'wasm', SMALLEST).then((engine) => { moonshines[english] = engine; }));
  // On a Raspberry Pi the language check waits until the first subtitle is out, to show that one sooner.
  quiet = !!written && !missing.length;
  if (english && auto && !whispers.tiny && !headStart()) missing.push(loadWhisper('tiny'));
  // With automatic detection, a larger model waits until a language other than English is certain.
  const language = auto ? detected?.sure && detected.language : settings.spoken;
  if (!whispers[other] && (!english || (language && language !== 'en'))) { quiet = false; missing.push(loadWhisper(other)); }
  if (!missing.length) return;
  const starting = !written;
  if (!quiet) status('Loading the speech model…');
  await Promise.all(missing);
  if (starting && !settings.synced) incoming.length = phrases.length = 0; // sound from while the model loaded is old news
  if (!quiet) status('Listening…');
}

/** Until the first subtitle, a Raspberry Pi assumes English unless it heard another language last time. */
let written = 0;
const headStart = () => settings.device === 'pi' && !written && (settings.lastLanguage ?? 'en') === 'en';

/** The slow half of Whisper. Its result serves both the language check and the text. */
async function listen({ model, processor }, audio) {
  const { input_features } = await processor(audio);
  if (!model.forward_params.includes('encoder_outputs')) model.forward_params = [...model.forward_params, 'encoder_outputs'];
  return model._prepare_encoder_decoder_kwargs_for_generation({
    inputs_tensor: input_features, model_inputs: { input_features }, model_input_name: 'input_features', generation_config: model.generation_config,
  });
}

/** The language to use without checking again, or null when it is time to check. */
function knownLanguage(length) {
  if (settings.spoken !== 'auto') return settings.spoken;
  if (headStart()) return 'en';
  if (!detected) return null;
  if (detected.sure && length < 1.5) return detected.language; // too short to tell
  return detected.sure && ++sinceCheck < 10 ? detected.language : null;
}

// Short phrases mislead, so evidence adds up over phrases and older evidence slowly fades.
async function findLanguage({ model, languages }, heard, length) {
  const { logits } = await model({
    ...heard, decoder_input_ids: full([1, 1], BigInt(model.generation_config.decoder_start_token_id)),
  });
  const scores = languages.map(([, i]) => logits.data[i]);
  const top = Math.max(...scores);
  const total = Math.log(scores.reduce((sum, x) => sum + Math.exp(x - top), 0)) + top;
  const weight = Math.min(1, length / 3);
  const evidence = scores.map((x, i) => (detected?.evidence[i] ?? 0) * 0.7 + (x - total) * weight);
  const order = evidence.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0]);
  detected = { language: languages[order[0][1]][0], evidence, sure: order[0][0] - order[1][0] > 1.5 };
  sinceCheck = 0;
  return detected.language;
}

const decode = ({ tokenizer }, output) => tokenizer.batch_decode(output, { skip_special_tokens: true })[0];

// The token limits and the repeat limit stop the models from looping on unclear sound.
async function withWhisper(engine, heard, length, language) {
  const max_new_tokens = Math.min(200, Math.ceil(16 + length * 14));
  return decode(engine, await engine.model.generate({ ...heard, language, task: 'transcribe', max_new_tokens, no_repeat_ngram_size: 6 }));
}

async function withMoonshine(engine, audio, length) {
  const inputs = await engine.processor(audio);
  return decode(engine, await engine.model.generate({ ...inputs, max_new_tokens: Math.ceil(8 + length * 7), no_repeat_ngram_size: 6 }));
}

async function transcribe(audio) {
  const length = audio.length / 16000;
  const { english, other } = LEVELS[level];
  let language = knownLanguage(length);
  let engine, heard;
  if (!language) {
    engine = english ? whispers.tiny : whispers[other];
    heard = await listen(engine, audio);
    language = await findLanguage(engine, heard, length);
  }
  let text;
  if (english && language === 'en') {
    text = await withMoonshine(moonshines[english], audio, length);
  } else {
    const best = whispers[other] ?? whispers.tiny; // tiny stands in until the language is certain
    if (best !== engine) heard = await listen(best, audio);
    text = await withWhisper(best, heard, length, language);
  }
  return { language, text: clean(text) };
}

/** Tells how far into the video the subtitles are complete. Only used when the sound comes ahead of the picture. */
let reported = 0;
function report(time) {
  if (phrases.length || Math.abs(time - reported) < 0.5) return;
  postMessage({ type: 'ready', time: reported = time });
}

async function hear({ frame, at, time, rate = 1 }) {
  segmenter.speed = rate;
  frame.time = time;
  const { output, stateN } = await vad({ input: new Tensor('float32', frame, [1, 512]), sr: RATE, state: vadState });
  vadState = stateN;
  const done = segmenter.push(frame, output.data[0]);
  if (done) phrases.push({ ...done, at });
  if (time != null) report(segmenter.current?.frames[0].time ?? time);
}

async function writeDown(phrase, final) {
  const began = performance.now();
  const { text, language } = await transcribe(join(phrase.frames));
  cost = performance.now() - began;
  strain = cost > 6000 ? 2 : cost > 3500 ? strain + 1 : 0;
  stepDown();
  // ms: time to write it down. late: time since the phrase ended, waiting included.
  if (!text) return;
  written++;
  postMessage({ type: 'caption', id: phrase.id, text, language, sure: settings.spoken !== 'auto' || !!detected?.sure, final, ms: Math.round(cost), late: final ? Math.round(performance.now() - phrase.at) : undefined, start: phrase.frames[0].time + 0.15, end: phrase.frames.at(-1).time });
}

// Skip to the newest phrase when too many wait, so subtitles never fall far behind.
let strain = 0;
function catchUp() {
  let waiting = phrases.reduce((sum, p) => sum + seconds(p), 0);
  const most = settings.synced ? MAX_WAITING_AHEAD : MAX_WAITING_SECONDS;
  if (phrases.length < 2 || waiting <= most) return;
  while (phrases.length > 1 && waiting > most) waiting -= seconds(phrases.shift());
  strain++;
  stepDown();
}

// One slow moment can be a hiccup. A second one, or a very slow phrase, means the model is too heavy.
function stepDown() {
  if (strain < 2) return;
  strain = 0;
  const lower = level > 0;
  if (lower) level--;
  status(lower ? 'This computer is a bit slow, so a quicker but less accurate model is used now.' : 'This computer cannot keep up, so some lines are skipped.');
}

// One loop does everything in turn, because the engine runs one job at a time.
async function run() {
  level = startLevel(settings);
  for (;;) {
    await prepare();
    if (incoming.length) { await hear(incoming.shift()); continue; }
    catchUp();
    if (!phrases.length) {
      // Show an early guess while someone is still talking. Slower computers guess less often.
      const now = segmenter.current;
      const already = guess.id === now?.id ? guess.length : 0;
      if (now && !settings.synced && cost < 3000 && now.frames.length - already > Math.max(38, (cost * 2) / 32)) {
        guess = { id: now.id, length: now.frames.length };
        await writeDown({ id: now.id, frames: [...now.frames] }, false);
      } else await new Promise((resolve) => { wake = resolve; });
      continue;
    }
    await prepare(); // catchUp may have switched the model
    if (phrases.length) await writeDown(phrases.shift(), true);
  }
}

let wake = () => {};
self.onmessage = ({ data }) => {
  if (data.type === 'audio') { incoming.push({ frame: data.frame, at: performance.now(), time: data.time, rate: data.rate }); wake(); }
  if (data.type === 'reset') { incoming.length = phrases.length = 0; segmenter = new Segmenter(); guess = { id: 0, length: 0 }; }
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
