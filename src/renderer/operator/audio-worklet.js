// Runs on the audio thread. Converts mic samples (the AudioContext already
// resamples to 16 kHz) into 100 ms chunks of 16-bit PCM for the speech engine.
class PcmChunker extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 1600; // 100 ms at 16 kHz
    this.buf = new Int16Array(this.size);
    this.n = 0;
    this.peak = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      const a = Math.abs(s);
      if (a > this.peak) this.peak = a;
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.size) {
        this.port.postMessage({ pcm: this.buf.buffer, peak: this.peak }, [this.buf.buffer]);
        this.buf = new Int16Array(this.size);
        this.n = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}

registerProcessor('pcm-chunker', PcmChunker);
