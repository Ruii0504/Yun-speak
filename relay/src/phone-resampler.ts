// Keep this self-contained: the phone page prepends it to the inline worklet.
// The worklet supplies mono Float32Array blocks and owns PCM16 quantization.
export const PHONE_RESAMPLER_SOURCE = String.raw`
class PhoneResampler {
  // One instance per recording. Both methods call emit(sample) synchronously;
  // emit must not reenter the resampler. finish is idempotent and seals input.
  constructor(rate) {
    if (!Number.isFinite(rate) || rate < 16000 || rate > 384000) {
      throw new RangeError('PhoneResampler input rate must be 16000–384000 Hz');
    }
    this.rate = rate;
    this.finished = false;
    if (rate === 16000) return;

    // Blackman-Harris windowed sinc centered at each output timestamp. The
    // cutoff is midway from 6 to 7.5 kHz; keep ~3 ms of lookahead at any rate.
    const radius = this.radius = Math.ceil(rate * 0.003);
    const taps = this.taps = 2 * radius + 1;
    let capacity = 1;
    while (capacity < taps) capacity *= 2;
    this.mask = capacity - 1;
    // Mirror the ring so the FIR can read one contiguous span across a wrap.
    this.history = new Float32Array(2 * capacity);
    this.inputCount = 0;
    this.outputCount = 0;
    this.center = 0;
    this.phase = 0;
    this.firstSample = 0;
    this.lastSample = 0;

    // Integer-Hz rates use an exact rational clock. Common ratios get an exact
    // phase bank (one row at 48/96 kHz, 160 at 44.1 kHz). Unusual ratios blend
    // adjacent rows of a small bank to keep initialization and memory bounded.
    this.integerRate = Number.isInteger(rate);
    this.wholeStep = Math.floor(rate / 16000);
    this.phaseStep = rate % 16000;
    let divisor = 16000;
    if (this.integerRate) {
      let remainder = this.phaseStep;
      while (remainder !== 0) {
        const next = divisor % remainder;
        divisor = remainder;
        remainder = next;
      }
    }
    this.exactPhase = this.integerRate && 16000 / divisor <= 160;
    this.phaseDivisor = divisor;
    const phases = this.phaseCount = this.exactPhase ? 16000 / divisor : 64;
    const rows = this.exactPhase ? phases : phases + 1;
    const kernel = this.kernel = new Float32Array(rows * taps);
    const cutoff = 2 * 6750 / rate;
    const { abs, cos, sin, PI } = Math;
    const windowOmega = PI / radius;
    const cutoffOmega = PI * cutoff;
    for (let p = 0; p < rows; p++) {
      const fraction = p / phases;
      const base = p * taps;
      let sum = 0;
      for (let j = 0; j < taps; j++) {
        const x = j - radius - fraction;
        if (abs(x) >= radius) continue;
        const c = cos(windowOmega * x);
        const c2 = c * c;
        // cos(2a) and cos(3a) from cos(a), avoiding two trig calls per tap.
        const window = 0.35875 + 0.48829 * c
          + 0.14128 * (2 * c2 - 1) + 0.01168 * c * (4 * c2 - 3);
        const sincArg = cutoffOmega * x;
        const weight = cutoff * window * (x === 0 ? 1 : sin(sincArg) / sincArg);
        kernel[base + j] = weight;
        sum += weight;
      }
      // Normalize each fractional phase for unity DC, including across chunks.
      for (let j = 0; j < taps; j++) kernel[base + j] /= sum;
    }
  }

  push(monoFloat32, emit) {
    if (this.finished) throw new Error('PhoneResampler is already finished');
    if (this.rate === 16000) {
      for (let i = 0; i < monoFloat32.length; i++) emit(monoFloat32[i]);
      return;
    }
    const history = this.history;
    const mask = this.mask;
    for (let i = 0; i < monoFloat32.length; i++) {
      const sample = monoFloat32[i];
      if (this.inputCount === 0) this.firstSample = sample;
      this.lastSample = sample;
      const index = this.inputCount & mask;
      history[index] = history[index + mask + 1] = sample;
      this.inputCount++;
      // At most one new output is ready per input sample (downsampling only).
      if (this.center + this.radius < this.inputCount) this.emitNext(emit);
    }
  }

  finish(emit) {
    if (this.finished) return;
    this.finished = true;
    if (this.rate === 16000) return;
    // Lookahead is much longer than an output step, so push never emits past
    // this rounded length. Endpoint extension is only for FIR reads: it does
    // not push virtual input or prolong the recording to drain the filter.
    const target = Math.round(this.inputCount * 16000 / this.rate);
    while (this.outputCount < target) this.emitNext(emit);
  }

  emitNext(emit) {
    const start = this.center - this.radius;
    const firstTap = Math.max(0, -start);
    const endTap = Math.min(this.taps, this.inputCount - start);
    const ringOffset = ((start + firstTap) & this.mask) - firstTap;
    let value;
    if (this.exactPhase) {
      const row = this.phase / this.phaseDivisor;
      value = this.dot(row * this.taps, firstTap, endTap, ringOffset);
    } else {
      const position = this.phase * this.phaseCount / 16000;
      const row = Math.min(this.phaseCount - 1, Math.floor(position));
      const base = row * this.taps;
      const mix = position - row;
      value = this.dot(base, firstTap, endTap, ringOffset);
      if (mix !== 0) {
        const next = this.dot(base + this.taps, firstTap, endTap, ringOffset);
        value += mix * (next - value);
      }
    }
    this.outputCount++;
    if (this.integerRate) {
      this.center += this.wholeStep;
      this.phase += this.phaseStep;
      if (this.phase >= 16000) {
        this.center++;
        this.phase -= 16000;
      }
    } else {
      // Compute from the absolute index instead of accumulating a float step.
      const time = this.outputCount * this.rate / 16000;
      this.center = Math.floor(time);
      this.phase = (time - this.center) * 16000;
    }
    emit(Math.fround(value));
  }

  dot(base, firstTap, endTap, ringOffset) {
    const kernel = this.kernel;
    const history = this.history;
    let sum = 0;
    // Hold the actual first/last samples outside the recorded interval. That
    // preserves DC and avoids introducing a step to zero on very short clips.
    for (let j = 0; j < firstTap; j++) sum += kernel[base + j] * this.firstSample;
    for (let j = firstTap; j < endTap; j++) sum += kernel[base + j] * history[ringOffset + j];
    for (let j = endTap; j < this.taps; j++) sum += kernel[base + j] * this.lastSample;
    return sum;
  }
}
`;
