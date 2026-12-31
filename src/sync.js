// Works next to hook.js: listens to the hidden copy of the sound that runs ahead of the video,
// and shows each subtitle when the video reaches the moment it is spoken.
// The last line gives the background page the size of the best video here, or -1 when hook.js is not running.
globalThis.__liveSubtitlesSync ??= (() => {
  const LEAD = 12;        // seconds to stay ahead of the picture
  const READY = 4;        // seconds of finished subtitles needed before the video goes on
  const LONGEST_HOLD = 45;
  const RUSH = 1.5;       // speed while catching up. Speech models still understand this well.

  const send = (message) => chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => {});
  const ask = (name) => document.dispatchEvent(new CustomEvent(`live-subtitles:${name}`));
  const mark = (kind) => document.querySelector(`[data-live-subtitles="${kind}"]`);

  let session = null;

  function look() {
    let size = -1;
    const found = (e) => { size = Number(e.detail); };
    document.addEventListener('live-subtitles:found', found, { once: true });
    ask('look');
    document.removeEventListener('live-subtitles:found', found);
    return size;
  }

  async function open(s) {
    s.context?.close();
    ask('open');
    s.video = mark('video');
    s.ahead = mark('ahead');
    if (!s.video || !s.ahead) throw new Error('no video');
    s.source = s.video.currentSrc;
    const { ahead, video } = s;
    await new Promise((resolve, reject) => {
      ahead.onloadedmetadata = resolve;
      ahead.onerror = () => reject(new Error('the sound is protected or not supported'));
      setTimeout(reject, 5000, new Error('the sound did not load'));
    });
    s.context = new AudioContext({ sampleRate: 16000 });
    await Promise.race([s.context.resume(), new Promise((r) => setTimeout(r, 800))]);
    if (s.context.state !== 'running') throw new Error('click the page once');
    // Through this route the copy makes no sound of its own.
    const node = s.context.createScriptProcessor(4096, 1, 1);
    s.context.createMediaElementSource(ahead).connect(node).connect(s.context.destination);
    node.onaudioprocess = ({ inputBuffer }) => {
      if (session !== s || ahead.paused || ahead.seeking || ahead.readyState < 3) return;
      const input = inputBuffer.getChannelData(0);
      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) pcm[i] = Math.max(-1, Math.min(1, input[i])) * 32767;
      const rate = ahead.playbackRate;
      let bytes = '';
      for (const b of new Uint8Array(pcm.buffer)) bytes += String.fromCharCode(b);
      chrome.runtime.sendMessage({ target: 'offscreen', type: 'sound', pcm: btoa(bytes), rate, time: ahead.currentTime - inputBuffer.duration * rate }).catch(() => {});
    };
    s.node = node; // keeps it alive
    ahead.currentTime = video.currentTime;
    await ahead.play();
  }

  function hold(s) {
    s.readyUntil = 0;
    if (s.video.paused) return; // also when already waiting
    s.holding = Date.now();
    s.video.pause();
    send({ type: 'state', patch: { note: 'Preparing subtitles. The video goes on in a few seconds…' } });
  }
  function release(s) {
    if (!s.holding) return;
    s.holding = 0;
    send({ type: 'state', patch: { note: '' } });
    s.video.play().catch(() => {});
  }

  function show(s) {
    const now = s.video.currentTime;
    let current = null;
    for (const c of s.captions) {
      const text = c.translated ?? c.text;
      if (c.start <= now && now < Math.max(c.end + 0.3, c.start + 1.2 + text.length * 0.05)) current = c;
    }
    if (current === s.shown) return;
    s.shown = current;
    send({ type: 'line', caption: current });
  }

  async function tick(s) {
    const { video, ahead } = s;
    if (s.opening) return;
    if (!video.isConnected || video.currentSrc !== s.source) { // the player went on to another video
      if (look() <= 0) return;
      s.opening = true;
      s.captions = [];
      send({ type: 'reset' });
      try { await open(s); listenTo(s); hold(s); } catch { /* try again on the next tick */ s.source = null; }
      s.opening = false;
      return;
    }
    const lead = ahead.currentTime - video.currentTime;
    if (lead < -1) ahead.currentTime = video.currentTime; // fell behind, so start again from here
    ahead.playbackRate = Math.min(4, video.playbackRate * (lead < LEAD ? RUSH : 1));
    if (lead > LEAD + 2) ahead.pause();
    else if (ahead.paused && lead < LEAD) ahead.play().catch(() => {});
    if (s.holding && (s.readyUntil >= Math.min(video.currentTime + READY, video.duration - 1) || Date.now() - s.holding > LONGEST_HOLD * 1000)) release(s);
    show(s);
  }

  function listenTo(s) {
    s.quit?.abort();
    s.quit = new AbortController();
    const { signal } = s.quit;
    s.video.addEventListener('seeking', () => {
      const lead = s.ahead.currentTime - s.video.currentTime;
      const known = s.captions.some((c) => c.start <= s.video.currentTime && s.video.currentTime <= c.end);
      if (known && lead > 0 && lead < LEAD + 5) return; // a small skip inside what is ready
      s.ahead.currentTime = s.video.currentTime;
      send({ type: 'reset' });
      hold(s);
    }, { signal });
    s.video.addEventListener('play', () => { s.holding = 0; }, { signal }); // the person did not want to wait
  }

  async function begin() {
    end();
    const s = { captions: [], shown: null, holding: 0, readyUntil: 0 };
    session = s;
    try { await open(s); } catch (e) { end(); return { error: e.message }; }
    listenTo(s);
    hold(s);
    s.timer = setInterval(tick, 100, s);
    return {};
  }

  function end() {
    if (!session) return;
    clearInterval(session.timer);
    if (session.video) release(session);
    session.quit?.abort();
    session.context?.close();
    session = null;
    ask('close');
  }

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message.target !== 'sync') return;
    if (message.type === 'begin') { begin().then(reply); return true; }
    if (message.type === 'end') end();
    if (!session) return;
    if (message.type === 'ready') session.readyUntil = message.time;
    if (message.type === 'caption') {
      const { caption } = message;
      // A second hearing of the same moment replaces the first.
      session.captions = session.captions.filter((c) => Math.min(c.end, caption.end) - Math.max(c.start, caption.start) < (c.end - c.start) / 2);
      session.captions.push(caption);
      session.captions.sort((a, b) => a.start - b.start);
    }
  });
  return { look };
})();
globalThis.__liveSubtitlesSync.look();
