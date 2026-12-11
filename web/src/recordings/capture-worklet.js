/**
 * The microphone's sound as Pagefellow takes it: 16 kHz, 16 bits, one channel, a quarter of a second at a
 * time. Runs on the browser's audio thread, so a busy page loses nothing.
 *
 * The context is at 16 kHz where the browser can do that. Firefox can't for a microphone (its bug
 * 1674892), so there it's at the microphone's own rate, and brought down here.
 */
const RATE = 16000;
const PART = 4000; // samples
const LOBES = 12; // how sharply what 16 kHz can't hold is filtered out, before it's brought down

class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.part = new Int16Array(PART);
    this.filled = 0;
    this.going = true;
    this.step = sampleRate / RATE; // samples that come in for each that goes out
    this.reach = LOBES * this.step; // how far around it each one listens
    this.recent = []; // what came in, as far back as that
    this.next = this.reach; // where in `recent` the next one is
    this.port.onmessage = () => {
      // The recording stops: what's left, and that it was the last.
      if (this.filled) this.port.postMessage(this.part.slice(0, this.filled));
      this.port.postMessage(null);
      this.going = false;
    };
  }

  process([input]) {
    const sound = input[0];
    if (!this.going || !sound) return this.going; // no microphone for the moment
    if (this.step === 1) for (const sample of sound) this.add(sample);
    else this.bringDown(sound);
    return true;
  }

  add(sample) {
    this.part[this.filled++] = Math.max(-1, Math.min(1, sample)) * 32767;
    if (this.filled === PART) {
      this.port.postMessage(this.part.slice());
      this.filled = 0;
    }
  }

  /** Each sample at 16 kHz is the sum of those around it, through a low-pass filter (a windowed sinc). */
  bringDown(sound) {
    const { recent, reach, step } = this;
    recent.push(...sound);
    for (; this.next + reach < recent.length; this.next += step) {
      let sum = 0;
      for (let i = Math.ceil(this.next - reach); i <= this.next + reach; i++) {
        const x = (i - this.next) / step;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        sum += (recent[i] ?? 0) * sinc * Math.cos((Math.PI * x) / (2 * LOBES)) ** 2;
      }
      this.add(sum / step);
    }
    const past = Math.floor(this.next - reach);
    recent.splice(0, past);
    this.next -= past;
  }
}

registerProcessor("capture", Capture);
