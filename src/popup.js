import { DEFAULTS, LANGUAGES, languageName } from './shared.js';

const $ = (id) => document.getElementById(id);
const send = (message) => chrome.runtime.sendMessage({ target: 'background', ...message });
const show = (el, text) => { el.textContent = text; el.hidden = !text; };

const settings = { ...DEFAULTS, ...(await chrome.storage.local.get('settings')).settings };
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

const names = Object.entries(LANGUAGES);
$('spoken').append(new Option('Detect automatically', 'auto'), ...names.map(([code, name]) => new Option(name, code)));
$('target').append(new Option('Do not translate', ''), new Option('Bulgarian', 'bg'),
  ...names.filter(([code]) => code !== 'bg').map(([code, name]) => new Option(name, code)));

for (const id of ['spoken', 'target', 'model', 'fontSize', 'showOriginal']) {
  const input = $(id);
  const key = input.type === 'checkbox' ? 'checked' : 'value';
  input[key] = settings[id];
  input.addEventListener('change', () => {
    settings[id] = input.type === 'range' ? Number(input.value) : input[key];
    send({ type: 'settings', settings });
  });
}

// Chrome only downloads a translation pack in answer to a click.
async function getPack({ from, to }) {
  if (!('Translator' in self)) return;
  const options = { sourceLanguage: from, targetLanguage: to };
  const availability = await Translator.availability(options);
  if (availability === 'available' || availability === 'unavailable') return;
  show($('status'), 'Downloading the translation pack…');
  const translator = await Translator.create({
    ...options,
    monitor: (m) => m.addEventListener('downloadprogress', (e) => show($('status'), `Downloading the translation pack… ${Math.round(e.loaded * 100)}%`)),
  });
  translator.destroy();
}

let state = {};
function render(next = {}) {
  state = next;
  $('toggle').textContent = state.running ? 'Stop subtitles' : 'Start subtitles';
  $('toggle').classList.toggle('stop', !!state.running);
  show($('status'), state.running ? (state.tabId === tab?.id ? state.status : 'Running in another tab.') : '');
  show($('error'), state.error ?? '');
  const pack = state.needsPack;
  show($('pack'), pack ? `Download ${languageName(pack.from)} to ${languageName(pack.to)} translation` : '');
}

$('toggle').onclick = async () => {
  $('toggle').disabled = true;
  try {
    if (state.running) await send({ type: 'stop' });
    else {
      const from = settings.spoken === 'auto' ? 'en' : settings.spoken;
      const pack = settings.target && settings.target !== from
        ? getPack({ from, to: settings.target }).then(() => send({ type: 'pack-ready' }))
        : null;
      const reply = await send({ type: 'start', tabId: tab.id });
      if (reply?.error) show($('error'), reply.error);
      await pack?.catch((e) => show($('error'), `The translation pack did not download: ${e.message}`));
    }
  } finally { $('toggle').disabled = false; }
};

$('pack').onclick = async () => {
  $('pack').disabled = true;
  try { await getPack(state.needsPack); await send({ type: 'pack-ready' }); }
  catch (e) { show($('error'), `The translation pack did not download: ${e.message}`); }
  finally { $('pack').disabled = false; }
};

chrome.storage.session.onChanged.addListener((changes) => { if (changes.state) render(changes.state.newValue); });
render((await chrome.storage.session.get('state')).state);
