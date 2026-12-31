import test from 'node:test';
import assert from 'node:assert/strict';
import { Segmenter, clean } from '../src/segmenter.js';
const feed = (s, n, p) => { const out = []; for (let i = 0; i < n; i++) { const d = s.push(new Float32Array(1).fill(i), typeof p === 'function' ? p(i) : p); if (d) out.push(d); } return out; };

test('a pause ends a phrase and keeps the lead-in', () => {
  const s = new Segmenter();
  assert.deepEqual(feed(s, 30, 0), []);
  assert.deepEqual(feed(s, 40, 0.9), []);
  const [p] = feed(s, 30, 0);
  assert.equal(p.id, 1);
  assert.ok(p.frames.length >= 40 + 8);
  assert.equal(s.current, null);
});
test('a short phrase waits for the rest of its sentence', () => {
  const s = new Segmenter();
  assert.deepEqual([...feed(s, 25, 0.9), ...feed(s, 20, 0), ...feed(s, 40, 0.9)], []);
  assert.equal(feed(s, 30, 0).length, 1);
});
test('faster sound needs shorter pauses', () => {
  const s = new Segmenter();
  s.speed = 2;
  feed(s, 40, 0.9);
  assert.equal(feed(s, 9, 0).length, 1);
});
test('a click is ignored', () => { const s = new Segmenter(); feed(s, 2, 0.9); assert.deepEqual(feed(s, 40, 0), []); });
test('long speech is cut at the quietest moment with nothing lost', () => {
  const s = new Segmenter();
  const out = feed(s, 1000, (i) => (i % 170 === 169 ? 0.4 : 0.95));
  out.push({ frames: s.current.frames });
  assert.ok(out.length >= 4);
  assert.ok(out.every((p) => p.frames.length <= 188));
  const all = out.flatMap((p) => p.frames.map((f) => f[0]));
  assert.deepEqual(all, Array.from({ length: 1000 }, (_, i) => i));
});
test('sound notes are removed', () => {
  assert.equal(clean(' [Music] '), ''); assert.equal(clean('♪ ...'), '');
  assert.equal(clean('(laughs) Здравей!'), 'Здравей!');
});
