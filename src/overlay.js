(() => {
  // A new copy replaces one left behind by an earlier run or an extension update.
  window.__liveSubtitles?.();

  const host = document.createElement('div');
  host.popover = 'manual'; // the browser's top layer: stays above fullscreen video, even inside another site's frame
  host.style.cssText = 'all:initial;position:fixed;inset:auto 0 8% 0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    #box{display:flex;flex-direction:column;align-items:center;gap:4px;font:500 var(--size,28px)/1.35 system-ui,sans-serif;color:#fff;text-align:center}
    .line{max-width:min(84vw,1100px);box-sizing:border-box;padding:.15em .55em;border-radius:.25em;background:rgba(0,0,0,.78);pointer-events:auto;cursor:move;user-select:none;touch-action:none;overflow-wrap:anywhere}
    .original{display:block;font-size:.68em;color:#d0d0d0}
    .status{font-size:16px}
    [hidden]{display:none!important}
  </style><div id="box"><div class="line status" hidden></div></div>`;
  const box = root.getElementById('box');
  const status = root.querySelector('.status');

  let settings = { showOriginal: false, target: 'bg', fontSize: 28 };
  const lines = new Map(); // caption id -> { el, timer }

  const show = () => {
    if (!host.isConnected) document.documentElement.append(host);
    if (host.matches(':popover-open')) host.hidePopover();
    host.showPopover();
  };

  function drop(id) {
    const line = lines.get(id);
    if (!line) return;
    clearTimeout(line.timer);
    line.el.remove();
    lines.delete(id);
  }

  function caption({ id, text, translated, final }) {
    if (/…$|^Listening/.test(status.textContent)) status.hidden = true;
    let line = lines.get(id);
    if (!line) {
      line = { el: document.createElement('div') };
      line.el.className = 'line';
      line.el.dir = 'auto';
      lines.set(id, line);
      box.append(line.el);
      while (lines.size > 2) drop(lines.keys().next().value);
    }
    const main = translated ?? text;
    line.el.textContent = main;
    if (settings.showOriginal && translated) {
      const original = document.createElement('span');
      original.className = 'original';
      original.textContent = text;
      line.el.append(original);
    }
    clearTimeout(line.timer);
    line.timer = setTimeout(() => drop(id), final ? Math.min(9000, 2500 + main.length * 60) : 8000);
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
    drag = { y: e.clientY, bottom: innerHeight - host.getBoundingClientRect().bottom };
    e.target.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const bottom = Math.max(0, Math.min(innerHeight - 60, drag.bottom + drag.y - e.clientY));
    host.style.bottom = `${(bottom / innerHeight) * 100}%`;
  });
  for (const type of ['pointerup', 'pointercancel']) box.addEventListener(type, () => { drag = null; });
  // Keep clicks on the subtitles from pausing the video.
  for (const type of ['click', 'dblclick', 'mousedown', 'mouseup']) host.addEventListener(type, (e) => e.stopPropagation());

  function onMessage(message) {
    if (message.target !== 'overlay') return;
    if (message.type === 'caption') caption(message.caption);
    if (message.type === 'status') setStatus(message.text);
    if (message.type === 'settings') { settings = message.settings; box.style.setProperty('--size', `${settings.fontSize}px`); }
    if (message.type === 'remove') remove();
  }
  function remove() {
    chrome.runtime?.onMessage?.removeListener(onMessage);
    document.removeEventListener('fullscreenchange', show);
    host.remove();
    delete window.__liveSubtitles;
  }

  chrome.runtime.onMessage.addListener(onMessage);
  document.addEventListener('fullscreenchange', show);
  window.__liveSubtitles = remove;
  show();
})();
