// Offline translation with the engine and models that Firefox uses.
// Every model translates to or from English, so other pairs go through English.
import { baseUrl, models } from './translation-models.json';
import { languageName } from './shared.js';

const route = (from, to) => (from === 'en' || to === 'en' ? [{ from, to }] : [{ from, to: 'en' }, { from: 'en', to }]);
const key = ({ from, to }) => `${from}-${to}`;

let worker;
let started;
let calls = 0;
const waiting = new Map();
const post = (name, ...args) => new Promise((resolve, reject) => {
  waiting.set(++calls, { resolve, reject });
  worker.postMessage({ id: calls, name, args });
});
function call(...request) {
  if (!worker) {
    worker = new Worker('translator-worker.js');
    worker.onmessage = ({ data: { id, result, error } }) => {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error.message)); else resolve(result);
    };
    worker.onerror = (e) => { for (const { reject } of waiting.values()) reject(new Error(e.message)); waiting.clear(); };
    started = post('initialize', { cacheSize: 0 });
  }
  return started.then(() => post(...request));
}

async function download(path) {
  const cache = await caches.open('translation-models');
  const url = baseUrl + path;
  let response = await cache.match(url);
  if (!response) {
    response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    await cache.put(url, response.clone());
  }
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

async function loadStep(step) {
  const files = models[key(step)];
  const [model, shortlist, ...vocabs] = await Promise.all([files.model, files.shortlist, ...files.vocabs].map(download));
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', model))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hash !== files.sha256) {
    await caches.delete('translation-models');
    throw new Error('the file was damaged');
  }
  await call('loadTranslationModel', step, { model, shortlist, vocabs });
}

const steps = new Map(); // "en-bg" -> { promise, ready }

export const canTranslate = (from, to) => route(from, to).every((step) => models[key(step)]);
export const isReady = (from, to) => route(from, to).every((step) => steps.get(key(step))?.ready);

/** Downloads and loads what is needed. Safe to call again: it does the work once, and retries after a failure. */
export function load(from, to) {
  if (!canTranslate(from, to)) return Promise.reject(new Error(`There is no ${languageName(from)} to ${languageName(to)} translation.`));
  return Promise.all(route(from, to).map((step) => {
    const name = key(step);
    if (!steps.has(name)) {
      const entry = { ready: false };
      steps.set(name, entry);
      entry.promise = loadStep(step).then(() => { entry.ready = true; }, (e) => {
        steps.delete(name);
        throw new Error(`The translation did not download: ${e.message}. Trying again soon.`);
      });
    }
    return steps.get(name).promise;
  }));
}

export async function translate(text, from, to) {
  const [{ target }] = await call('translate', { models: route(from, to), texts: [{ text, html: false, qualityScores: false }] });
  return target.text;
}
