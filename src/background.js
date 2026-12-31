import { DEFAULTS, languageName } from './shared.js';

const IDLE = { running: false, tabId: null, status: '', error: '', needsPack: null };
const getState = async () => ({ ...IDLE, ...(await chrome.storage.session.get('state')).state });
// Status updates arrive in bursts; apply them one at a time so none is lost.
let writes = Promise.resolve();
const setState = (patch) => (writes = writes.then(async () => {
  await chrome.storage.session.set({ state: { ...(await getState()), ...patch } });
}));
const getSettings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get('settings')).settings });

async function toTab(tabId, message) {
  if (tabId == null) return;
  try { await chrome.tabs.sendMessage(tabId, { target: 'overlay', ...message }, { frameId: 0 }); } catch { /* page is loading */ }
}

async function injectOverlay(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['overlay.js'] });
  await toTab(tabId, { type: 'settings', settings: await getSettings() });
}

async function hasOffscreen() {
  return (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
}

async function stop(patch = {}) {
  const { tabId } = await getState();
  if (await hasOffscreen()) await chrome.offscreen.closeDocument();
  await toTab(tabId, { type: 'remove' });
  await setState({ ...IDLE, ...patch });
}

async function start(tabId) {
  await stop();
  try {
    await injectOverlay(tabId);
  } catch {
    throw new Error('Chrome does not allow extensions on this page. Open a video page and try again.');
  }
  await setState({ running: true, tabId, status: 'Starting…' });
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Listen to the sound of the tab to make subtitles.',
    });
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const reply = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId, settings: await getSettings() });
    if (reply?.error) throw new Error(reply.error);
  } catch (e) {
    await stop({ error: e.message });
    throw e;
  }
}

async function handle(message) {
  switch (message.type) {
    case 'start': return start(message.tabId);
    case 'stop': return stop();
    case 'settings': {
      await chrome.storage.local.set({ settings: message.settings });
      const { running, tabId } = await getState();
      if (!running) return;
      await toTab(tabId, { type: 'settings', settings: message.settings });
      return chrome.runtime.sendMessage({ target: 'offscreen', type: 'settings', settings: message.settings });
    }
    case 'pack-ready': {
      await setState({ needsPack: null });
      if ((await getState()).running) await chrome.runtime.sendMessage({ target: 'offscreen', type: 'pack-ready' });
      return;
    }
    // From the offscreen document:
    case 'state': {
      const { status, needsPack, error } = message.patch;
      await setState(message.patch);
      const note = needsPack ? `To translate from ${languageName(needsPack.from)}, click the Live Subtitles button and download the translation.` : error || status;
      if (note) await toTab((await getState()).tabId, { type: 'status', text: note });
      return;
    }
    case 'caption': return toTab((await getState()).tabId, message.caption && { type: 'caption', caption: message.caption });
    case 'ended': return stop({ error: message.error ?? '' });
  }
}

// Lets the speech engine use several processor threads. See engine.js.
self.addEventListener('fetch', (event) => {
  if (new URL(event.request.url).pathname !== '/engine.html') return;
  event.respondWith(fetch(event.request.url).then(async (page) => new Response(await page.text(), {
    headers: { 'content-type': 'text/html', 'document-isolation-policy': 'isolate-and-require-corp' },
  })));
});

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message.target !== 'background') return;
  handle(message).then(() => reply({}), (e) => reply({ error: e.message }));
  return true;
});

// Put the subtitles back after the page reloads. Chrome drops our access when the tab moves to another site.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'complete') return;
  const state = await getState();
  if (!state.running || state.tabId !== tabId) return;
  try { await injectOverlay(tabId); } catch { await stop({ error: 'The tab moved to another site. Press Start again.' }); }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getState()).tabId === tabId) await stop();
});
