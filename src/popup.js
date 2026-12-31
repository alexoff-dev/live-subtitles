import { getSettings, LANGUAGES, SYNC_ACCESS } from './shared.js';

const $ = (id) => document.getElementById(id);
const send = (message) => chrome.runtime.sendMessage({ target: 'background', ...message });
const show = (el, text) => { el.textContent = text; el.hidden = !text; };

const settings = await getSettings();
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

const names = Object.entries(LANGUAGES);
$('spoken').append(new Option('Detect automatically', 'auto'), ...names.map(([code, name]) => new Option(name, code)));
$('target').append(new Option('Do not translate', ''), new Option('Bulgarian', 'bg'),
  ...names.filter(([code]) => code !== 'bg').map(([code, name]) => new Option(name, code)));

for (const id of ['spoken', 'target', 'device', 'model', 'fontSize', 'showOriginal', 'keepPrevious']) {
  const input = $(id);
  const key = input.type === 'checkbox' ? 'checked' : 'value';
  input[key] = settings[id];
  input.addEventListener('change', () => {
    settings[id] = input.type === 'range' ? Number(input.value) : input[key];
    send({ type: 'settings', settings });
  });
}

// Chrome asks for access to web pages here, and may close this popup while it asks. background.js does the rest.
$('sync').checked = settings.sync && await chrome.permissions.contains(SYNC_ACCESS);
$('sync').addEventListener('change', async () => {
  settings.sync = $('sync').checked;
  const allowed = settings.sync ? chrome.permissions.request(SYNC_ACCESS) : null;
  await send({ type: 'settings', settings });
  if (settings.sync && !(await allowed)) {
    $('sync').checked = settings.sync = false;
    await send({ type: 'settings', settings });
  }
  $('syncHint').hidden = !settings.sync;
});

let state = {};
function render(next = {}) {
  state = next;
  $('toggle').textContent = state.running ? 'Stop subtitles' : 'Start subtitles';
  $('toggle').classList.toggle('stop', !!state.running);
  show($('status'), state.running ? (state.tabId === tab?.id ? [state.status, state.note].filter(Boolean).join(' ') : 'Running in another tab.') : '');
  show($('error'), state.error ?? '');
}

$('toggle').onclick = async () => {
  $('toggle').disabled = true;
  try {
    if (state.running) await send({ type: 'stop' });
    else {
      const reply = await send({ type: 'start', tabId: tab.id });
      if (reply?.error) show($('error'), reply.error);
    }
  } finally { $('toggle').disabled = false; }
};

chrome.storage.session.onChanged.addListener((changes) => { if (changes.state) render(changes.state.newValue); });
render((await chrome.storage.session.get('state')).state);
