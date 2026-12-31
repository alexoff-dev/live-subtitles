import { languageName } from './shared.js';
import { isReady, load, translate } from './translator.js';

const send = (message) => chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => {});
const setState = (patch) => send({ type: 'state', patch });

let settings;
let retryAt = 0;
/** Gets the translation in the background. Subtitles stay in the original language until it is ready. */
async function prepareTranslation(from, to) {
  if (Date.now() < retryAt) return;
  retryAt = Infinity; // one at a time
  try {
    setState({ error: '', note: `Downloading the ${languageName(to)} translation…` });
    await load(from, to);
    setState({ note: `${languageName(to)} translation is ready.` });
    retryAt = 0;
  } catch (e) {
    console.warn(e);
    setState({ error: e.message, note: '' });
    retryAt = Date.now() + 30000;
  }
}

// Translations run in order, so an early guess never overwrites the final text.
let chain = Promise.resolve();
let lastLanguage;
function onCaption({ id, text, language, sure, final, ms, late }) {
  if (sure && language !== lastLanguage) send({ type: 'language', language: lastLanguage = language });
  chain = chain.then(async () => {
    const to = settings.target;
    let translated = null;
    let translateMs;
    if (to && language !== to) {
      if (isReady(language, to)) {
        const began = performance.now();
        try { translated = await translate(text, language, to); } catch (e) { console.warn('Translation failed', e); }
        translateMs = Math.round(performance.now() - began);
      } else if (sure) prepareTranslation(language, to);
    }
    send({ type: 'caption', caption: { id, text, translated, language, final, ms, late, translateMs } });
  });
}

const frame = document.createElement('iframe');
const loaded = new Promise((resolve) => {
  addEventListener('message', ({ data, source, origin }) => {
    if (origin !== location.origin || source !== frame.contentWindow) return;
    if (data.type === 'loaded') resolve();
    else if (data.type === 'caption') onCaption(data);
    else if (data.type === 'status') setState({ status: data.text });
    else if (data.type === 'fatal') send({ type: 'ended', error: data.error });
  });
});
frame.src = 'engine.html';
document.documentElement.append(frame);
const toEngine = (message, transfer) => frame.contentWindow.postMessage(message, { targetOrigin: location.origin, transfer });

async function start(streamId) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
  });
  stream.getAudioTracks()[0].onended = () => send({ type: 'ended' });

  // Capturing a tab silences it, so play the sound back.
  const speakers = new AudioContext();
  speakers.createMediaStreamSource(stream).connect(speakers.destination);

  const listener = new AudioContext({ sampleRate: 16000 });
  await listener.audioWorklet.addModule('pcm-worklet.js');
  const node = new AudioWorkletNode(listener, 'pcm', { numberOfOutputs: 0 });
  await loaded;
  const from = settings.spoken === 'auto' ? 'en' : settings.spoken; // most likely, so have it ready
  if (settings.target && settings.target !== from && !isReady(from, settings.target)) prepareTranslation(from, settings.target);
  toEngine({ type: 'start', settings });
  node.port.onmessage = ({ data }) => toEngine({ type: 'audio', frame: data }, [data.buffer]);
  listener.createMediaStreamSource(stream).connect(node);
}

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message.target !== 'offscreen') return;
  if (message.type === 'start') {
    settings = message.settings;
    start(message.streamId).then(() => reply({}), (e) => reply({ error: `Could not listen to this tab: ${e.message}` }));
    return true;
  }
  if (message.type === 'settings') {
    const reload = message.settings.model !== settings.model || message.settings.device !== settings.device;
    settings = message.settings;
    toEngine({ type: reload ? 'start' : 'settings', settings });
  }
});
