// Splits a stream of 512-sample frames (16 kHz) into spoken phrases.
// Pure logic: the caller supplies a speech probability for each frame.
const FRAME_MS = 32;
const frames = (ms) => Math.round(ms / FRAME_MS);

const START = 0.5;
const CONTINUE = 0.35;
const LEAD_IN = frames(250);
const SILENCE = frames(500);
const SHORT = frames(1200);        // a very short phrase waits longer for the rest of its sentence,
const SHORT_SILENCE = frames(900); // because speech models do badly on single words
const MIN_SPEECH = frames(200);
const MAX = frames(6000);
const CUT_WINDOW = frames(2000);

export class Segmenter {
  /** How fast the sound plays. Pauses and phrases are this much shorter then. */
  speed = 1;
  #id = 0;
  #lead = [];
  #current = null;

  /** The phrase being spoken now, or null. */
  get current() { return this.#current && { id: this.#current.id, frames: this.#current.frames }; }

  /** Adds one frame. Returns a finished phrase, or null. */
  push(frame, probability) {
    const now = this.#current;
    if (!now) {
      this.#lead.push(frame);
      if (this.#lead.length > LEAD_IN) this.#lead.shift();
      if (probability >= START) {
        this.#current = { id: ++this.#id, frames: this.#lead, probabilities: this.#lead.map(() => 0), silent: 0, spoken: 1 };
        this.#lead = [];
      }
      return null;
    }
    now.frames.push(frame);
    now.probabilities.push(probability);
    if (probability >= CONTINUE) { now.silent = 0; now.spoken++; } else now.silent++;

    if (now.silent * this.speed >= (now.spoken * this.speed < SHORT ? SHORT_SILENCE : SILENCE)) {
      this.#current = null;
      return now.spoken >= MIN_SPEECH ? { id: now.id, frames: now.frames } : null;
    }
    if (now.frames.length * this.speed >= MAX) return this.#cut(now);
    return null;
  }

  // Nobody paused for a long time: cut at the quietest recent moment and carry the rest over.
  #cut(now) {
    let at = now.frames.length - 1;
    for (let i = now.frames.length - 1; i >= now.frames.length - CUT_WINDOW / this.speed; i--) {
      if (now.probabilities[i] < now.probabilities[at]) at = i;
    }
    this.#current = {
      id: ++this.#id,
      frames: now.frames.slice(at),
      probabilities: now.probabilities.slice(at),
      silent: now.silent,
      spoken: now.probabilities.slice(at).filter((p) => p >= CONTINUE).length,
    };
    return { id: now.id, frames: now.frames.slice(0, at) };
  }
}

export function join(list) {
  const out = new Float32Array(list.length * 512);
  list.forEach((frame, i) => out.set(frame, i * 512));
  return out;
}

/** Removes sound notes such as [Music] and text with no words in it. */
export function clean(text) {
  const words = text.replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/g, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(words) ? words : '';
}
