// Collects mono 16 kHz sound into 512-sample frames, the size the speech detector expects.
class Pcm extends AudioWorkletProcessor {
  buffer = new Float32Array(512);
  filled = 0;
  process([input]) {
    if (!input.length) return true;
    for (let i = 0; i < input[0].length; i++) {
      let sum = 0;
      for (const channel of input) sum += channel[i];
      this.buffer[this.filled++] = sum / input.length;
      if (this.filled === 512) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(512);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm', Pcm);
