import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const out = process.env.OUT ?? 'dist';
await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const f of ['manifest.json', 'offscreen.html', 'engine.html', 'popup.html', 'pcm-worklet.js', 'overlay.js', 'hook.js', 'sync.js']) await cp(`src/${f}`, `${out}/${f}`);
await cp('icons', out, { recursive: true });
for (const f of ['mjs', 'wasm']) await cp(`node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.${f}`, `${out}/ort-wasm-simd-threaded.asyncify.${f}`);
for (const f of ['translator-worker.js', 'bergamot-translator-worker.js', 'bergamot-translator-worker.wasm']) await cp(`node_modules/@browsermt/bergamot-translator/worker/${f}`, `${out}/${f}`);
await build({
  entryPoints: ['background', 'offscreen', 'engine', 'popup', 'worker'].map((n) => `src/${n}.js`),
  outdir: out, bundle: true, format: 'esm', target: 'chrome138', minify: true, legalComments: 'linked',
  define: { MODEL_HOST: JSON.stringify(process.env.MODEL_HOST ?? '') },
  conditions: ['onnxruntime-web-use-extern-wasm'],
});
