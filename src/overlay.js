(() => {
  // A new copy replaces one left behind by an earlier run or an extension update.
  window.__liveSubtitles?.();

  const host = document.createElement('div');
  host.popover = 'manual'; // the browser's top layer: stays above fullscreen video, even inside another site's frame
  host.style.cssText = 'all:initial;position:fixed;inset:auto auto 0 0;width:100vw;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    #box{display:flex;flex-direction:column;align-items:center;padding:0;gap:4px;font:500 var(--size,28px)/1.35 system-ui,sans-serif;color:#fff;text-align:center}
    .line{max-width:min(92%,1100px);box-sizing:border-box;padding:.15em .55em;border-radius:.25em;background:rgba(0,0,0,.78);pointer-events:auto;cursor:move;user-select:none;touch-action:none;overflow-wrap:anywhere}
    .original{display:block;font-size:.68em;color:#d0d0d0}
    .status{font-size:16px}
    [hidden]{display:none!important}
  </style><div id="box"><div class="line status" hidden></div></div>`;
  const box = root.getElementById('box');
  const status = root.querySelector('.status');

  let settings = { showOriginal: false, keepPrevious: false, target: 'bg', fontSize: 28 };
  const lines = new Map(); // caption id -> { el, timer }

  const show = () => {
    if (!host.isConnected) document.documentElement.append(host);
    if (host.matches(':popover-open')) host.hidePopover();
    host.showPopover();
    place();
  };

  // Stay inside the video: the largest player on the page, or the whole window when it fills the screen.
  let lift = 0.08; // distance from the bottom of the video, as a share of its height
  function videoArea() {
    const whole = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    if (document.fullscreenElement) return whole;
    let best = null, size = 200 * 110; // smaller ones are previews and ads
    for (const el of document.querySelectorAll('video, iframe')) {
      const r = el.getBoundingClientRect();
      const seen = { left: Math.max(0, r.left), top: Math.max(0, r.top), right: Math.min(innerWidth, r.right), bottom: Math.min(innerHeight, r.bottom) };
      const area = Math.max(0, seen.right - seen.left) * Math.max(0, seen.bottom - seen.top);
      // A real video wins over a frame of the same size.
      if (area > size && el.checkVisibility({ visibilityProperty: true })) { best = seen; size = area; }
    }
    return best ?? whole;
  }
  function place() {
    const area = videoArea();
    host.style.left = `${area.left}px`;
    host.style.width = `${area.right - area.left}px`;
    host.style.bottom = `${innerHeight - area.bottom + (area.bottom - area.top) * lift}px`;
  }

  function drop(id) {
    const line = lines.get(id);
    if (!line) return;
    clearTimeout(line.timer);
    line.el.remove();
    lines.delete(id);
  }

  // An early guess waits until the finished phrase before it has been readable for a moment.
  let readableUntil = 0;
  let held;
  function caption(next) {
    clearTimeout(held);
    const wait = readableUntil - Date.now();
    if (!settings.keepPrevious && !next.final && !lines.has(next.id) && wait > 0) held = setTimeout(draw, wait, next);
    else draw(next);
  }

  function draw({ id, text, translated, final }) {
    if (/…$|^Listening/.test(status.textContent)) status.hidden = true;
    let line = lines.get(id);
    if (!line) {
      line = { el: document.createElement('div') };
      line.el.className = 'line';
      line.el.dir = 'auto';
      lines.set(id, line);
      box.append(line.el);
      while (lines.size > (settings.keepPrevious ? 2 : 1)) drop(lines.keys().next().value);
    }
    const main = translated ?? text;
    line.el.textContent = main;
    if (settings.showOriginal && translated) {
      const original = document.createElement('span');
      original.className = 'original';
      original.textContent = text;
      line.el.append(original);
    }
    if (final) readableUntil = Date.now() + Math.min(2500, 800 + main.length * 25);
    place();
    clearTimeout(line.timer);
    line.timer = setTimeout(() => drop(id), final ? Math.min(9000, 2500 + main.length * 60) : 8000);
  }

  /** With matched subtitles, sync.js decides when each one appears and disappears. */
  function line(caption) {
    if (!caption) { for (const id of [...lines.keys()]) drop(id); return; }
    draw({ ...caption, id: caption.start, final: true });
    clearTimeout(lines.get(caption.start).timer);
  }

  function setStatus(text) {
    status.textContent = text;
    status.hidden = !text;
    clearTimeout(setStatus.timer);
    if (!/…/.test(text) || text === 'Listening…') setStatus.timer = setTimeout(() => { status.hidden = true; }, text === 'Listening…' ? 4000 : 12000);
  }

  // Drag up or down to move the subtitles.
  let drag = null;
  box.addEventListener('pointerdown', (e) => {
    drag = { y: e.clientY, lift };
    e.target.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const area = videoArea();
    lift = Math.max(0, Math.min(0.85, drag.lift + (drag.y - e.clientY) / (area.bottom - area.top)));
    place();
  });
  for (const type of ['pointerup', 'pointercancel']) box.addEventListener(type, () => { drag = null; });
  // Keep clicks on the subtitles from pausing the video.
  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup']) host.addEventListener(type, (e) => e.stopPropagation());

  function onMessage(message) {
    if (message.target !== 'overlay') return;
    if (message.type === 'caption') caption(message.caption);
    if (message.type === 'line') line(message.caption);
    if (message.type === 'status') setStatus(message.text);
    if (message.type === 'settings') { settings = message.settings; while (!settings.keepPrevious && lines.size > 1) drop(lines.keys().next().value); box.style.setProperty('--size', `${settings.fontSize}px`); }
    if (message.type === 'remove') remove();
  }
  function remove() {
    chrome.runtime?.onMessage?.removeListener(onMessage);
    document.removeEventListener('fullscreenchange', show);
    clearInterval(follow);
    clearTimeout(held);
    removeEventListener('scroll', place, true);
    removeEventListener('resize', place);
    host.remove();
    delete window.__liveSubtitles;
  }

  chrome.runtime.onMessage.addListener(onMessage);
  document.addEventListener('fullscreenchange', show);
  window.__liveSubtitles = remove;
  addEventListener('scroll', place, { capture: true, passive: true });
  addEventListener('resize', place);
  const follow = setInterval(place, 500); // players also move and resize without telling anyone
  show();
})();
