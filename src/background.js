import { getSettings, SYNC_ACCESS } from './shared.js';

const IDLE = { running: false, syncFrame: null, tabId: null, status: '', note: '', error: '' };
const getState = async () => ({ ...IDLE, ...(await chrome.storage.session.get('state')).state });
// Status updates arrive in bursts; apply them one at a time so none is lost.
let writes = Promise.resolve();
const setState = (patch) => (writes = writes.then(async () => {
  await chrome.storage.session.set({ state: { ...(await getState()), ...patch } });
}));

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

const toSync = (tabId, frameId, message) => chrome.tabs.sendMessage(tabId, { target: 'sync', ...message }, { frameId });

/** hook.js has to be in the page before the player starts, so Chrome adds it to every page while the option is on. */
async function updateHook() {
  const on = (await getSettings()).sync && await chrome.permissions.contains(SYNC_ACCESS);
  const [present] = await chrome.scripting.getRegisteredContentScripts({ ids: ['hook'] });
  if (on && !present) {
    await chrome.scripting.registerContentScripts([{
      id: 'hook', js: ['hook.js'], matches: ['<all_urls>'], allFrames: true, matchOriginAsFallback: true, runAt: 'document_start', world: 'MAIN',
    }]);
  } else if (!on && present) await chrome.scripting.unregisterContentScripts({ ids: ['hook'] });
  return on;
}
const refreshHook = () => updateHook().catch(console.warn);
chrome.permissions.onAdded.addListener(refreshHook);
chrome.permissions.onRemoved.addListener(refreshHook);
chrome.runtime.onInstalled.addListener(refreshHook);
chrome.runtime.onStartup.addListener(refreshHook);

/** Starts reading ahead in the frame with the largest video. Returns that frame, or the reason it cannot. */
async function startSync(tabId) {
  const results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['sync.js'] });
  const best = results.reduce((a, b) => ((b.result ?? -1) > (a.result ?? -1) ? b : a));
  if ((best.result ?? -1) < 0) return { reason: 'Reload this page once, then start again, to match subtitles to the speech.' };
  if (best.result === 0) return { reason: 'This player does not allow matching, so subtitles come a little late.' };
  const { error } = await toSync(tabId, best.frameId, { type: 'begin' });
  return error ? { reason: `Subtitles come a little late here, because they could not be matched: ${error}.` } : { frameId: best.frameId };
}

async function stop(patch = {}) {
  const { tabId, syncFrame } = await getState();
  if (syncFrame != null) await toSync(tabId, syncFrame, { type: 'end' }).catch(() => {});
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
    const settings = { ...await getSettings(), ...await chrome.storage.local.get('lastLanguage') };
    const sync = await updateHook() ? await startSync(tabId) : {};
    const synced = sync.frameId != null;
    if (synced) await setState({ syncFrame: sync.frameId });
    const streamId = synced ? null : await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const reply = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId, settings: { ...settings, synced } });
    if (sync.reason) await handle({ type: 'state', patch: { note: sync.reason } });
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
      await updateHook();
      const { running, tabId } = await getState();
      if (!running) return;
      await toTab(tabId, { type: 'settings', settings: message.settings });
      return chrome.runtime.sendMessage({ target: 'offscreen', type: 'settings', settings: message.settings });
    }
    // From the offscreen document:
    case 'state': {
      const { status, error } = message.patch;
      await setState(message.patch);
      const note = error || message.patch.note || status;
      if (note) await toTab((await getState()).tabId, { type: 'status', text: note });
      return;
    }
    case 'language': return chrome.storage.local.set({ lastLanguage: message.language });
    case 'ready':
    case 'reset': {
      const { tabId, syncFrame } = await getState();
      if (syncFrame == null) return;
      if (message.type === 'reset') return chrome.runtime.sendMessage({ target: 'offscreen', type: 'reset' });
      return toSync(tabId, syncFrame, { type: 'ready', time: message.time });
    }
    // From sync.js: the subtitle for this moment of the video, or null for none.
    case 'line': return toTab((await getState()).tabId, { type: 'line', caption: message.caption });
    case 'caption': {
      const { tabId, syncFrame } = await getState();
      if (syncFrame != null) return toSync(tabId, syncFrame, { type: 'caption', caption: message.caption });
      return toTab(tabId, { type: 'caption', caption: message.caption });
    }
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
  try { await injectOverlay(tabId); } catch { return stop({ error: 'The tab moved to another site. Press Start again.' }); }
  if (state.syncFrame == null) return;
  // A new page has a new player, which takes a moment to load.
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'reset' });
  for (let i = 0; i < 15; i++) {
    const { running, tabId: current } = await getState();
    if (!running || current !== tabId) return;
    const { frameId } = await startSync(tabId).catch(() => ({}));
    if (frameId != null) return setState({ syncFrame: frameId });
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  await stop({ error: 'No video found on this page. Press Start again when it plays.' });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getState()).tabId === tabId) await stop();
});
