// Runs in a frame of the offscreen page that background.js serves as "isolated", which allows several processor threads.
// Only this frame can be isolated: Chrome refuses to capture tab sound in an isolated page.
let worker;
addEventListener('message', ({ data, source, origin }) => {
  if (origin !== location.origin || source !== parent) return;
  if (data.type === 'start') {
    worker?.terminate();
    worker = new Worker('worker.js', { type: 'module' });
    worker.onmessage = (e) => parent.postMessage(e.data, origin);
    worker.onerror = (e) => parent.postMessage({ type: 'fatal', error: `The speech engine stopped: ${e.message}` }, origin);
  }
  worker?.postMessage(data, data.type === 'audio' ? [data.frame.buffer] : []);
});
parent.postMessage({ type: 'loaded' }, location.origin);
