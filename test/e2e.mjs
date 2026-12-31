// Real Chrome, real shortcut, real sound capture, real speech model. Usage: node test/e2e.mjs en.webm [seconds] [settings JSON]
import { chromium } from 'playwright-core';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
const [video = 'en.webm', secs = '45', extra = '{}'] = process.argv.slice(2);
const shots = process.env.SHOTS ?? '/tmp/shots';
const types = { html: 'text/html', webm: 'video/webm' };
const server = http.createServer(async (q, r) => {
  const name = new URL(q.url, 'http://x').pathname.slice(1);
  if (name === 'frame.html') { r.setHeader('content-type', 'text/html'); return r.end(`<body style="margin:0"><iframe allow="autoplay; fullscreen" allowfullscreen style="width:100vw;height:95vh;border:0" src="http://127.0.0.1:${server.address().port}/${process.env.PAGE ?? "page"}.html?v=${video}"></iframe>`); }
  try { const b = await readFile(new URL(name, import.meta.url)); r.setHeader('content-type', types[name.split('.').pop()] ?? 'text/plain'); r.end(b); } catch { r.statusCode = 404; r.end(); }
}).listen(0);
await new Promise((r) => server.once('listening', r));
const dist = process.env.DIST ?? new URL('../dist', import.meta.url).pathname;
const ctx = await chromium.launchPersistentContext(process.env.PROFILE ?? '/tmp/ls-profile', {
  executablePath: '/usr/bin/google-chrome', headless: false, viewport: null,
  proxy: process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined,
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--autoplay-policy=no-user-gesture-required', '--window-size=1100,750', '--window-position=0,0'],
  ignoreDefaultArgs: ['--disable-extensions', '--mute-audio', '--disable-component-update'],
});
try {
  const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  await sw.evaluate((s) => { self.log = []; chrome.runtime.onMessage.addListener((m) => { if (m.target === 'background') self.log.push([Date.now(), m]); }); return chrome.storage.local.set({ settings: s }); }, JSON.parse(extra));
  const page = ctx.pages()[0];
  await page.goto(`http://localhost:${server.address().port}/${process.env.FRAME ? 'frame.html' : `${process.env.PAGE ?? "page"}.html?v=${video}`}`);
  await page.bringToFront();
  // The hook is only added to pages opened after the option is on.
  if (JSON.parse(extra).sync) { await new Promise((r) => setTimeout(r, 800)); const reg = await sw.evaluate(async () => { chrome.permissions.onAdded.dispatch?.({}); return (await chrome.scripting.getRegisteredContentScripts()).length; }); console.log('hooks', reg); await page.reload(); }
  // The popup is not visible to Playwright, so it is driven with the mouse like a person would.
  execSync('xdotool mousemove 500 715 click 1; sleep 0.5; xdotool key alt+shift+s');
  await new Promise((r) => setTimeout(r, 3000)); // a blocking sleep would freeze the popup
  execSync(`import -window root ${shots}/popup.png`);
  for (let i = 0; i < 4 && !(await sw.evaluate(() => self.log.length)); i++) { execSync('xdotool mousemove 760 149 click 1'); await new Promise((r) => setTimeout(r, 1500)); }
  const t0 = Date.now();
  let seen = 0, captions = 0;
  while (Date.now() - t0 < secs * 1000) {
    await new Promise((r) => setTimeout(r, 500));
    const log = await sw.evaluate(() => self.log);
    const clock = await page.frames().at(-1).evaluate(() => { const x = document.querySelector('video'); return [Date.now(), x.currentTime, x.paused]; }).catch(() => [0, 0, true]);
    if (process.env.SEEK && Date.now() - t0 > 15000) { const to = Number(process.env.SEEK); delete process.env.SEEK; console.log('skip to', to); await page.frames().at(-1).evaluate((to) => { document.querySelector('video').currentTime = to; }, to); }
    if (clock[2] !== globalThis.wasPaused) { globalThis.wasPaused = clock[2]; console.log(((clock[0] - t0) / 1000).toFixed(1), clock[2] ? 'PAUSED' : 'PLAYING', 'at', clock[1].toFixed(1)); }
    for (const [t, m] of log.slice(seen)) {
      if (!/Loading/.test(m.patch?.status) && m.type !== 'ready' && !(m.type === 'caption' && process.env.LINES)) console.log(((t - t0) / 1000).toFixed(1), m.type === 'line' ? `SHOW at video ${(clock[2] ? clock[1] : clock[1] + (t - clock[0]) / 1000).toFixed(1)}: ${m.caption ? `${m.caption.start.toFixed(1)}-${m.caption.end.toFixed(1)} ${m.caption.text} | ${m.caption.translated}` : '-'}` : JSON.stringify(m.patch ?? m.caption ?? m).slice(0, 260));
      if (m.type === 'caption' && captions === 1 && process.env.RELOAD) { console.log('reloading'); await page.reload(); }
      if (m.type === 'caption' && ++captions === 3) {
        if (process.env.FULL) { const f = page.frames().at(-1); await f.evaluate(() => { document.onclick = () => { const v = document.querySelector('video'); v.requestFullscreen(); setTimeout(() => v.play(), 500); } }); execSync('xdotool mousemove 500 250 click 1'); await new Promise((r) => setTimeout(r, 6000)); console.log('fullscreen', await f.evaluate(() => !!document.fullscreenElement)); }
        execSync(`import -window root ${shots}/${process.env.NAME ?? 'overlay'}.png`);
      }
    }
    seen = log.length;
    if (process.env.RELOAD_AT && Date.now() - t0 > process.env.RELOAD_AT * 1000) { delete process.env.RELOAD_AT; console.log('reloading'); await page.reload(); }
    { const s = (await sw.evaluate(() => chrome.storage.session.get('state'))).state; if (s?.error && !s.running) break; }
    if (!seen && Date.now() - t0 > 8000) { execSync(`import -window root ${shots}/stuck.png`); throw new Error('Start was not pressed'); }
  }
  console.log('state', JSON.stringify(await sw.evaluate(() => chrome.storage.session.get('state'))));
  execSync('xdotool mousemove 500 715 click 1; sleep 0.5; xdotool key alt+shift+s');
  await new Promise((r) => setTimeout(r, 3000));
  execSync(`import -window root ${shots}/running.png; xdotool mousemove 760 149 click 1`);
  await new Promise((r) => setTimeout(r, 1500));
  console.log('after stop', JSON.stringify(await sw.evaluate(async () => [(await chrome.storage.session.get('state')).state.running, (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length])));
  execSync(`import -window root ${shots}/stopped.png`);
} finally { await ctx.close(); server.close(); }
