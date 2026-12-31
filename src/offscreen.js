import { languageName } from './shared.js';

const send = (message) => chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => {});
const setState = (patch) => send({ type: 'state', patch });

let settings;
const translators = new Map();

async function getTranslator(from, to, sure) {
  const key = `${from}>${to}`;
  if (translators.has(key)) return translators.get(key);
  if (!('Translator' in self)) {
    setState({ error: 'This browser has no built-in translator. Use Google Chrome 138 or newer.' });
    translators.set(key, null);
    return null;
  }
  const options = { sourceLanguage: from, targetLanguage: to };
  let availability = 'unavailable';
  try { availability = await Translator.availability(options); } catch { /* unknown language code */ }
  if (availability !== 'available' && !sure) return null; // do not bother anyone over a guess
  let translator = null;
  if (availability === 'available') {
    translator = await Translator.create(options);
  } else if (availability === 'unavailable') {
    setState({ error: `Chrome cannot translate ${languageName(from)} to ${languageName(to)} on this computer.` });
  } else {
    // The download needs a click, so the popup offers a button for it.
    setState({ needsPack: { from, to } });
  }
  translators.set(key, translator);
  return translator;
}

// Translations run in order, so an early guess never overwrites the final text.
let chain = Promise.resolve();
function onCaption({ id, text, language, sure, final, ms, late }) {
  chain = chain.then(async () => {
    const to = settings.target;
    let translated = null;
    if (to && language !== to) {
      try { translated = await (await getTranslator(language, to, sure))?.translate(text) ?? null; } catch (e) { console.warn('Translation failed', e); }
    }
    send({ type: 'caption', caption: { id, text, translated, language, final, ms, late } });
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
    const reload = message.settings.model !== settings.model;
    settings = message.settings;
    toEngine({ type: reload ? 'start' : 'settings', settings });
  }
  if (message.type === 'pack-ready') translators.clear();
});
