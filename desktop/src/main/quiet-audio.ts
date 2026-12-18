import { ModelHttpError, withModelDeadline } from "./model-transport";
import type { AsrSessionDiagnostics, DoubaoSession } from "./doubao";
import { validFixedGainDb } from "../shared/phone-capture-settings";

export const DEFAULT_DESKTOP_QUIET_PROCESSING = "adaptive" as const;
export const DESKTOP_QUIET_FIXED_GAIN_DB = 16;

const SAMPLE_RATE = 16000;
const WINDOW = 320; // 20 ms; carry partial windows across recorder frames.
const MAX_GAIN = 10 ** (30 / 20);
const TARGET_RMS = 10 ** (-24 / 20);
const PEAK_CEILING = 10 ** (-1 / 20);
// Five measured phone whispers peaked at 0.2814-0.5003 before filtering. Leave headroom up to 0.60 FS.
const FIXED_GAIN_BYPASS_PEAK_PCM = 0.60 * 32768;

/** Measure original PCM: a noise classifier must not veto a deliberate quiet recording. */
export class AudioLevelMeter {
  peak = 0;
  private samples = 0;
  private squares = 0;
  private windowSamples = 0;
  private windowPeak = 0;
  private windowSquares = 0;
  private normalSamples = 0;
  private quietSamples = 0;

  push(frame: Int16Array): void {
    for (const value of frame) {
      const amplitude = Math.abs(value);
      this.peak = Math.max(this.peak, amplitude);
      this.samples++;
      this.squares += value * value;
      this.windowSamples++;
      this.windowPeak = Math.max(this.windowPeak, amplitude);
      this.windowSquares += value * value;
      if (this.windowSamples === WINDOW) {
        if (this.windowPeak >= 900) this.normalSamples += WINDOW;
        if (this.windowPeak >= 16 && Math.sqrt(this.windowSquares / WINDOW) >= 4) this.quietSamples += WINDOW;
        this.windowSamples = this.windowPeak = this.windowSquares = 0;
      }
    }
  }

  hasSignal(quiet: boolean): boolean {
    return quiet ? this.quietSamples >= 1280 : this.peak >= 250 && this.normalSamples >= 1600;
  }

  snapshot(): { maxPeak: number; rms: number; voicedMs: number; quietSignalMs: number; audioMs: number; samples: number } {
    return {
      samples: this.samples,
      maxPeak: this.peak,
      rms: this.samples ? Math.sqrt(this.squares / this.samples) : 0,
      voicedMs: this.normalSamples / 16,
      quietSignalMs: this.quietSamples / 16,
      audioMs: this.samples / 16,
    };
  }
}

/** Processing modes available to the buffered renderer. */
export type QuietProcessing = "raw" | "gain" | "highpass" | "highpass-gain" | "adaptive";
export type QuietProcessingMode = QuietProcessing | "highpass-fixed";

// Defaults equal the current production candidate and are intended only for experiment overrides.
export const ADAPTIVE_TARGET_DBFS = -26;
export const ADAPTIVE_NOISE_CEILING_DBFS = null;
export const ADAPTIVE_MAX_GAIN_DB = 30;
export const ADAPTIVE_PEAK_CEILING_DBFS = -1;

/** Optional adaptive-only experiment overrides. Undefined keeps the production candidate default. */
export interface AdaptiveProcessingOptions {
  targetDbfs?: number;
  /** null disables the noise constraint while retaining noise estimation for speech detection. */
  noiseCeilingDbfs?: number | null;
  maxGainDb?: number;
}

interface ResolvedAdaptiveProcessingOptions {
  targetDbfs: number;
  noiseCeilingDbfs: number | null;
  maxGainDb: number;
}

function resolveAdaptiveProcessingOptions(options?: AdaptiveProcessingOptions): ResolvedAdaptiveProcessingOptions {
  return {
    targetDbfs: options?.targetDbfs ?? ADAPTIVE_TARGET_DBFS,
    noiseCeilingDbfs: options?.noiseCeilingDbfs === undefined ? ADAPTIVE_NOISE_CEILING_DBFS : options.noiseCeilingDbfs,
    maxGainDb: options?.maxGainDb ?? ADAPTIVE_MAX_GAIN_DB,
  };
}
const SUBFRAME = 8; // 0.5 ms
const CALIBRATION_FRAMES = 15; // 300 ms
const HISTORY_FRAMES = SAMPLE_RATE / WINDOW; // 1 s
const SPEECH_MARGIN_DB = 8;
const LOOKAHEAD = 80; // 5 ms
const LIMITER_THRESHOLD = 10 ** (ADAPTIVE_PEAK_CEILING_DBFS / 20);
const LIMITER_RELEASE = Math.exp(-1 / (SAMPLE_RATE * 0.05));

// Keep digital silence finite for interpolation and the rising noise estimate.
const dbfs = (amplitude: number): number => 20 * Math.log10(Math.max(amplitude, 1e-6));

/** Linear interpolation on a private scratch buffer. */
function quantile(values: Float64Array, probability: number): number {
  values.sort();
  const position = (values.length - 1) * probability;
  const lower = Math.floor(position);
  const base = values[lower]!;
  return base + (values[Math.ceil(position)]! - base) * (position - lower);
}

function subframePeak(samples: Float64Array, offset: number): number {
  let peak = 0;
  const end = Math.min(offset + SUBFRAME, samples.length);
  for (let i = offset; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]!));
  return peak;
}

export interface AdaptiveFrameStats {
  rmsDb: number;
  subframePeakDb: Float64Array;
}

/** Both levels refer to the same high-passed, normalized samples before gain. */
export function measureAdaptiveFrame(samples: Float64Array): AdaptiveFrameStats {
  let squares = 0;
  for (const value of samples) squares += value * value;
  const subframePeakDb = new Float64Array(Math.ceil(samples.length / SUBFRAME));
  for (let i = 0; i < samples.length; i += SUBFRAME) subframePeakDb[i / SUBFRAME] = dbfs(subframePeak(samples, i));
  return { rmsDb: dbfs(Math.sqrt(squares / (samples.length || 1))), subframePeakDb };
}

export interface AdaptiveEstimate {
  speechDb: number | null;
  noiseDb: number | null;
  peakDb: number | null;
  gainDb: number;
}

function adaptiveGainDb(
  speechDb: number | null,
  noiseDb: number | null,
  peakDb: number | null,
  options: ResolvedAdaptiveProcessingOptions,
): number {
  if (speechDb === null || noiseDb === null || peakDb === null) return 0;
  const target = Math.max(0, Math.min(options.maxGainDb, options.targetDbfs - speechDb));
  const constraints = [target, Math.max(0, ADAPTIVE_PEAK_CEILING_DBFS - peakDb)];
  if (options.noiseCeilingDbfs !== null) constraints.push(Math.max(0, options.noiseCeilingDbfs - noiseDb));
  return Math.max(0, Math.min(...constraints));
}

function initialNoise(frames: readonly AdaptiveFrameStats[]): number | null {
  if (frames.length < CALIBRATION_FRAMES) return null;
  return quantile(Float64Array.from(frames.slice(0, CALIBRATION_FRAMES), f => f.rmsDb), 0.1);
}

function trackNoise(frames: readonly AdaptiveFrameStats[], previous: number): number {
  let minimum = Infinity;
  for (const frame of frames) minimum = Math.min(minimum, frame.rmsDb);
  return minimum <= previous ? minimum : previous + 0.5 * (minimum - previous);
}

function estimateLevels(
  frames: readonly AdaptiveFrameStats[],
  noiseDb: number | null,
  options: ResolvedAdaptiveProcessingOptions,
): AdaptiveEstimate {
  const speech = noiseDb === null ? [] : frames.filter(f => f.rmsDb > noiseDb + SPEECH_MARGIN_DB);
  // A single click or the high-pass transient of a DC offset is insufficient speech evidence.
  const speechDb = speech.length < 2 ? null : quantile(Float64Array.from(speech, f => f.rmsDb), 0.9);
  const peaks = new Float64Array(frames.reduce((n, f) => n + f.subframePeakDb.length, 0));
  let offset = 0;
  for (const frame of frames) {
    peaks.set(frame.subframePeakDb, offset);
    offset += frame.subframePeakDb.length;
  }
  const peakDb = peaks.length ? quantile(peaks, 0.999) : null;
  return { speechDb, noiseDb, peakDb, gainDb: adaptiveGainDb(speechDb, noiseDb, peakDb, options) };
}

export class AdaptiveEstimator {
  private readonly history: AdaptiveFrameStats[] = [];
  private readonly options: ResolvedAdaptiveProcessingOptions;
  private noiseDb: number | null = null;

  constructor(options?: AdaptiveProcessingOptions) {
    this.options = resolveAdaptiveProcessingOptions(options);
  }

  private observeNoise(stats: AdaptiveFrameStats): number | null {
    this.history.push(stats);
    if (this.history.length > HISTORY_FRAMES) this.history.shift();
    this.noiseDb = this.noiseDb === null ? initialNoise(this.history) : trackNoise(this.history, this.noiseDb);
    return this.noiseDb;
  }

  push(stats: AdaptiveFrameStats): AdaptiveEstimate {
    this.observeNoise(stats);
    return this.current();
  }

  current(): AdaptiveEstimate {
    return estimateLevels(this.history, this.noiseDb, this.options);
  }

  /** Summarize the same N(t) trajectory with P10 for one non-causal gain.
   *  A zero-filled startup packet or a voiced ending must not set the whole noise floor. */
  static offline(frames: readonly AdaptiveFrameStats[], options?: AdaptiveProcessingOptions): AdaptiveEstimate {
    const estimator = new AdaptiveEstimator(options);
    const floors = new Float64Array(frames.length);
    let count = 0;
    for (const frame of frames) {
      const noiseDb = estimator.observeNoise(frame);
      if (noiseDb !== null) floors[count++] = noiseDb;
    }
    return estimateLevels(frames, count ? quantile(floors.subarray(0, count), 0.1) : null, estimator.options);
  }
}

/** Replaceable 80 Hz first-order high-pass used only by the adaptive path. */
export class AdaptiveHighpassFilter {
  private previousIn = 0;
  private previousOut = 0;
  private readonly alpha = Math.exp(-2 * Math.PI * 80 / SAMPLE_RATE);

  process(samples: Int16Array): Float64Array {
    const output = new Float64Array(samples.length);
    for (let index = 0; index < samples.length; index++) {
      const input = samples[index]! / 32768;
      const value = this.alpha * (this.previousOut + input - this.previousIn);
      this.previousIn = input;
      this.previousOut = value;
      output[index] = value;
    }
    return output;
  }
}

// A peak arriving now can still shape the preceding 80 samples. Smoothstep
// reaches both endpoints with zero slope, including when the delay line is full.
const attack = Float64Array.from({ length: LOOKAHEAD + 1 }, (_, distance) => {
  const t = distance / LOOKAHEAD;
  return t * t * (3 - 2 * t);
});

export class AdaptiveLookaheadLimiter {
  private readonly pending = new Float64Array(LOOKAHEAD + 1);
  private readonly envelope = new Float64Array(LOOKAHEAD + 1);
  private head = 0;
  private used = 0;
  private gain = 1;
  private triggeredSamples = 0;

  process(samples: Float64Array): Float64Array {
    const result = new Float64Array(Math.max(0, this.used + samples.length - LOOKAHEAD));
    let offset = 0;
    for (const value of samples) {
      const tail = (this.head + this.used) % this.pending.length;
      this.pending[tail] = value;
      this.envelope[tail] = 1;
      const peak = Math.abs(value);
      if (peak > LIMITER_THRESHOLD) {
        // Count input samples that would exceed -1 dBFS, excluding attack/release neighbours.
        this.triggeredSamples++;
        const target = LIMITER_THRESHOLD / peak;
        for (let d = 0; d <= this.used; d++) {
          const i = (tail - d + this.pending.length) % this.pending.length;
          this.envelope[i] = Math.min(this.envelope[i]!, target + (1 - target) * attack[d]!);
        }
      }
      if (++this.used > LOOKAHEAD) result[offset++] = this.emit();
    }
    return result;
  }

  finish(): Float64Array {
    return Float64Array.from({ length: this.used }, () => this.emit());
  }

  getTriggeredSamples(): number { return this.triggeredSamples; }

  private emit(): number {
    this.gain = Math.min(this.envelope[this.head]!, 1 - (1 - this.gain) * LIMITER_RELEASE);
    const sample = this.pending[this.head]! * this.gain;
    this.head = (this.head + 1) % this.pending.length;
    this.used--;
    return sample;
  }
}

export interface QuietAudioStats {
  gainDb: number;
  /** Largest output subframe peak for adaptive, before PCM16 rounding. */
  peak: number;
  limiterTriggeredSamples?: number;
  speechDb?: number | null;
  noiseDb?: number | null;
  /** P99.9 of input subframe peaks before gain. */
  peakDb?: number | null;
}
export type QuietRenderResult = QuietAudioStats & { frames: Int16Array[] };

/** Common output stage. Quantize once after the limiter and retain full-precision peak data. */
class AdaptiveOutput {
  private readonly limiter = new AdaptiveLookaheadLimiter();
  private peak = 0;

  process(filtered: Float64Array, gainDb: number): Int16Array {
    const gain = 10 ** (gainDb / 20);
    for (let i = 0; i < filtered.length; i++) filtered[i] = filtered[i]! * gain;
    return this.convert(this.limiter.process(filtered));
  }

  finish(): Int16Array { return this.convert(this.limiter.finish()); }

  snapshot() {
    return { peak: this.peak, limiterTriggeredSamples: this.limiter.getTriggeredSamples() };
  }

  private convert(samples: Float64Array): Int16Array {
    for (let i = 0; i < samples.length; i += SUBFRAME) this.peak = Math.max(this.peak, subframePeak(samples, i));
    return Int16Array.from(samples, value => Math.round(value * 32767));
  }
}

const SHORT_TAKE_SAMPLES = (CALIBRATION_FRAMES + 2) * WINDOW; // through 340 ms
const VOICED_START_FRAMES = 4; // 80 ms when there is no independent floor

/** Upload evidence is independent of DSP gain. Keep only startup levels and
 * scalar observations, not another copy of the recording. */
class AdaptiveUploadGate {
  private readonly calibration: number[] = [];
  private strongestDb = -Infinity;
  private samples = 0;
  private voicedWindows = 0;

  observe(filtered: Float64Array, stats: AdaptiveFrameStats): boolean {
    this.samples += filtered.length;
    if (this.calibration.length < CALIBRATION_FRAMES && filtered.length === WINDOW) this.calibration.push(stats.rmsDb);
    // Reject isolated keystrokes (including the high-pass decay in the next
    // window), DC steps and uncorrelated hiss before testing relative levels.
    if (filtered.length < 32) return false;
    let positive = 0, negative = 0, energy = 0, correlation = 0, previous = 0;
    for (const value of filtered) {
      if (value > 0) positive++; else if (value < 0) negative++;
      energy += value * value;
      correlation += previous * value;
      previous = value;
    }
    if (Math.min(positive, negative) < filtered.length / 8 || correlation <= 0.35 * energy) return false;
    let occupied = 0;
    for (const peak of stats.subframePeakDb) if (peak > stats.rmsDb - 6) occupied++;
    if (occupied < stats.subframePeakDb.length / 2) return false;
    this.strongestDb = Math.max(this.strongestDb, stats.rmsDb);
    // A short take may be voiced from its very first sample: there is no
    // independent background to compare against. Require sustained periodic
    // structure in that case, not just a level above quantization noise.
    if (this.samples <= SHORT_TAKE_SAMPLES && filtered.length === WINDOW && this.voicedWindows < VOICED_START_FRAMES
        && stats.rmsDb > dbfs(3 / 32768) && this.periodic(filtered)) this.voicedWindows++;
    return true;
  }

  private periodic(frame: Float64Array): boolean {
    // Require a negative lobe before accepting a repeated waveform. Adjacent
    // samples of mains hum are highly correlated without completing a cycle.
    let negativeLobe = false;
    for (let lag = 1; lag <= WINDOW / 2; lag++) {
      let product = 0, power = 0;
      for (let i = lag; i < frame.length; i++) {
        const x = frame[i]!, y = frame[i - lag]!;
        product += x * y; power += x * x + y * y;
      }
      if (product < 0) negativeLobe = true;
      if (negativeLobe && lag >= SAMPLE_RATE / 1000 && 2 * product > 0.7 * power) return true;
    }
    return false;
  }

  atEnd(noiseDb: number | null): boolean {
    if (!this.calibration.length) return false;
    const floor = noiseDb ?? quantile(Float64Array.from(this.calibration), 0.1);
    if (this.strongestDb > floor + SPEECH_MARGIN_DB) return true;
    // A large rejected startup transient followed by only steady device noise
    // is not a voiced start. A short quiet lead-in is fine.
    return this.samples <= SHORT_TAKE_SAMPLES && this.voicedWindows === VOICED_START_FRAMES
      && this.calibration[0]! <= this.strongestDb + SPEECH_MARGIN_DB;
  }
}

function renderAdaptiveOffline(frames: Int16Array[], options?: AdaptiveProcessingOptions, gate?: AdaptiveUploadGate): QuietRenderResult {
  const length = frames.reduce((n, frame) => n + frame.length, 0);
  const filtered = new Float64Array(length);
  const filter = new AdaptiveHighpassFilter();
  let offset = 0;
  for (const frame of frames) {
    filtered.set(filter.process(frame), offset);
    offset += frame.length;
  }
  const stats: AdaptiveFrameStats[] = [];
  for (let i = 0; i < length; i += WINDOW) {
    const window = filtered.subarray(i, i + WINDOW);
    const levels = measureAdaptiveFrame(window);
    gate?.observe(window, levels);
    stats.push(levels);
  }
  const estimate = AdaptiveEstimator.offline(stats, options);
  const output = new AdaptiveOutput();
  const pcm = new Int16Array(length);
  const body = output.process(filtered, estimate.gainDb);
  pcm.set(body);
  pcm.set(output.finish(), body.length);
  offset = 0;
  const result = frames.map(frame => {
    const start = offset;
    offset += frame.length;
    return pcm.subarray(start, offset);
  });
  return { frames: result, ...estimate, ...output.snapshot() };
}

export type AdaptiveState = "IDLE" | "CALIBRATE" | "TRACK" | "HOLD";

/** One state update per complete frame, irrespective of packet boundaries. */
export class AdaptiveAudioProcessor {
  private readonly filter = new AdaptiveHighpassFilter();
  private readonly estimator: AdaptiveEstimator;
  private readonly gate = new AdaptiveUploadGate();
  private readonly output = new AdaptiveOutput();

  constructor(options?: AdaptiveProcessingOptions) {
    this.estimator = new AdaptiveEstimator(options);
    this.estimate = this.estimator.current();
  }
  private readonly frame = new Int16Array(WINDOW);
  private used = 0;
  private gainDb = 0;
  private state: AdaptiveState = "IDLE";
  private ended = false;
  private detected = false;
  private estimate: AdaptiveEstimate;

  push(frame: Int16Array): Int16Array[] {
    if (this.ended) throw new Error("Adaptive audio processor already finished");
    const result: Int16Array[] = [];
    let offset = 0;
    while (offset < frame.length) {
      const count = Math.min(WINDOW - this.used, frame.length - offset);
      this.frame.set(frame.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used === WINDOW) result.push(this.render());
    }
    return result;
  }

  finish(): Int16Array[] {
    if (this.ended) return [];
    this.ended = true;
    const result = this.used ? [this.render()] : [];
    result.push(this.output.finish());
    this.detected ||= this.gate.atEnd(this.estimate.noiseDb);
    return result.filter(frame => frame.length);
  }

  snapshot() { return { ...this.estimate, gainDb: this.gainDb, ...this.output.snapshot() }; }
  getState(): AdaptiveState { return this.state; }
  hasSignal(): boolean { return this.detected; }

  private render(): Int16Array {
    const filtered = this.filter.process(this.frame.subarray(0, this.used));
    this.used = 0;
    const stats = measureAdaptiveFrame(filtered);
    const plausible = !this.detected && this.gate.observe(filtered, stats);
    const calibrating = this.estimate.noiseDb === null;
    this.estimate = this.estimator.push(stats);
    const { speechDb, noiseDb, gainDb } = this.estimate;
    if (calibrating) {
      this.state = "CALIBRATE";
    } else if (speechDb === null || noiseDb === null || stats.rmsDb <= noiseDb + SPEECH_MARGIN_DB) {
      this.state = "HOLD"; // Preserve gain even when the last voiced frame expires.
    } else {
      this.state = "TRACK";
      this.detected ||= plausible;
      const seconds = filtered.length / SAMPLE_RATE;
      this.gainDb += Math.max(-40 * seconds, Math.min(20 * seconds, gainDb - this.gainDb));
    }
    return this.output.process(filtered, this.gainDb);
  }
}

export const streamsQuietAudio = (provider: string): boolean => provider === "seed-asr" || provider === "doubao";

export function enhanceQuietAudio(
  frames: Int16Array[],
  mode: QuietProcessing = "highpass-gain",
  adaptiveOptions?: AdaptiveProcessingOptions,
): QuietRenderResult {
  if (mode === "adaptive") return renderAdaptiveOffline(frames, adaptiveOptions);
  if (mode === "raw") {
    let peak = 0;
    for (const frame of frames) for (const value of frame) peak = Math.max(peak, Math.abs(value / 32768));
    return { frames: frames.map(frame => new Int16Array(frame)), gainDb: 0, peak };
  }
  const highpass = mode !== "gain";
  const amplify = mode !== "highpass";
  const length = frames.reduce((sum, frame) => sum + frame.length, 0);
  const filtered = new Float32Array(length);
  const rmsWindows: number[] = [];
  const alpha = Math.exp(-2 * Math.PI * 80 / SAMPLE_RATE);
  let previousIn = 0, previousOut = 0, peak = 0, squares = 0, windowSamples = 0, offset = 0;
  for (const frame of frames) {
    for (const sample of frame) {
      const input = sample / 32768;
      const output = highpass ? alpha * (previousOut + input - previousIn) : input;
      previousIn = input;
      previousOut = output;
      filtered[offset++] = output;
      peak = Math.max(peak, Math.abs(output));
      squares += output * output;
      if (++windowSamples === WINDOW) {
        rmsWindows.push(Math.sqrt(squares / windowSamples));
        squares = windowSamples = 0;
      }
    }
  }
  if (windowSamples) rmsWindows.push(Math.sqrt(squares / windowSamples));
  // Ignore near-digital silence when choosing the gain; do not amplify a silent recording.
  const active = rmsWindows.filter(rms => rms >= 4 / 32768).sort((a, b) => a - b);
  const reference = active[Math.floor((active.length - 1) * 0.9)] ?? 0;
  const gain = amplify && reference > 0 && peak > 0
    ? Math.max(0, Math.min(MAX_GAIN, TARGET_RMS / reference, PEAK_CEILING / peak))
    : 1;
  const result: Int16Array[] = [];
  offset = 0;
  for (const frame of frames) {
    const output = new Int16Array(frame.length);
    for (let i = 0; i < output.length; i++) {
      output[i] = Math.round(Math.max(-PEAK_CEILING, Math.min(PEAK_CEILING, filtered[offset++]! * gain)) * 32767);
    }
    result.push(output);
  }
  return { frames: result, gainDb: 20 * Math.log10(gain || 1), peak: peak * gain };
}

/** Incremental 16 kHz mono PCM16 processing; input chunk boundaries never affect DSP. */
export class QuietAudioProcessor {
  private readonly adaptive?: AdaptiveAudioProcessor;
  private readonly window = new Int16Array(WINDOW);
  private used = 0;
  private ended = false;
  private previousIn = 0;
  private previousOut = 0;
  private gain = 1;
  private peak = 0;
  private readonly alpha = Math.exp(-2 * Math.PI * 80 / SAMPLE_RATE);

  private readonly fixedGainDb: number;
  private readonly fixedGain: number;

  constructor(
    private readonly mode: QuietProcessingMode = "highpass-gain",
    fixedGainDbOrAdaptiveOptions?: number | AdaptiveProcessingOptions,
    adaptiveOptions?: AdaptiveProcessingOptions,
  ) {
    const fixedGainDb = typeof fixedGainDbOrAdaptiveOptions === "number" ? fixedGainDbOrAdaptiveOptions : undefined;
    const resolvedAdaptiveOptions = typeof fixedGainDbOrAdaptiveOptions === "number" ? adaptiveOptions : fixedGainDbOrAdaptiveOptions;
    if (mode === "adaptive") this.adaptive = new AdaptiveAudioProcessor(resolvedAdaptiveOptions);
    this.fixedGainDb = mode === "highpass-fixed" && validFixedGainDb(fixedGainDb) ? fixedGainDb : 0;
    this.fixedGain = this.fixedGainDb === 0 ? 1 : 10 ** (this.fixedGainDb / 20);
  }

  /** Legacy profiles emit 20 ms windows; fixed gain needs no window or lookahead. */
  push(frame: Int16Array): Int16Array[] {
    if (this.adaptive) return this.adaptive.push(frame);
    if (this.ended) throw new Error("Quiet audio processor already finished");
    if (this.mode === "highpass-fixed") return frame.length ? [this.renderFixed(frame)] : [];
    const output: Int16Array[] = [];
    let offset = 0;
    while (offset < frame.length) {
      const count = Math.min(WINDOW - this.used, frame.length - offset);
      this.window.set(frame.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used === WINDOW) { output.push(this.render()); this.used = 0; }
    }
    return output;
  }

  /** Flush the final short window once, without padding, gating or trimming. */
  finish(): Int16Array[] {
    if (this.adaptive) return this.adaptive.finish();
    if (this.ended) return [];
    this.ended = true;
    if (!this.used) return [];
    const output = this.render();
    this.used = 0;
    return [output];
  }

  /** Legacy streams connect on the first packet. Adaptive waits for speech. */
  readyToUpload(): boolean { return this.adaptive?.hasSignal() ?? true; }

  snapshot(): QuietAudioStats {
    if (this.adaptive) return this.adaptive.snapshot();
    return { gainDb: this.mode === "highpass-fixed" ? this.fixedGainDb : 20 * Math.log10(this.gain), peak: this.peak };
  }

  private renderFixed(frame: Int16Array): Int16Array {
    const output = new Int16Array(frame.length);
    for (let i = 0; i < frame.length; i++) {
      const input = frame[i]! / 32768;
      const filtered = this.alpha * (this.previousOut + input - this.previousIn);
      this.previousIn = input;
      this.previousOut = filtered;
      // Use the buffered high-pass quantization so 0 dB matches that baseline.
      const value = Math.max(-PEAK_CEILING, Math.min(PEAK_CEILING, Math.fround(filtered) * this.fixedGain));
      output[i] = Math.round(value * 32767);
      this.peak = Math.max(this.peak, Math.abs(output[i]! / 32768));
    }
    return output;
  }

  private render(): Int16Array {
    const output = new Int16Array(this.used);
    if (this.mode === "raw") {
      output.set(this.window.subarray(0, this.used));
      for (const sample of output) this.peak = Math.max(this.peak, Math.abs(sample / 32768));
      return output;
    }
    const filtered = new Float64Array(this.used);
    let squares = 0, windowPeak = 0;
    for (let i = 0; i < this.used; i++) {
      const input = this.window[i]! / 32768;
      const value = this.mode === "gain" ? input : this.alpha * (this.previousOut + input - this.previousIn);
      this.previousIn = input;
      this.previousOut = value;
      filtered[i] = value;
      squares += value * value;
      windowPeak = Math.max(windowPeak, Math.abs(value));
    }
    const rms = Math.sqrt(squares / this.used);
    // Silence changes the gain target, never the sample count. Cap amplification at +30 dB.
    const target = this.mode === "highpass" ? 1 : rms >= 4 / 32768 && windowPeak > 0
      ? Math.min(MAX_GAIN, TARGET_RMS / rms, PEAK_CEILING / windowPeak) : 1;
    // Fast attenuation (10 ms), slow amplification (200 ms); smooth every sample.
    const smoothing = Math.exp(-1 / (SAMPLE_RATE * (target < this.gain ? 0.01 : 0.2)));
    for (let i = 0; i < this.used; i++) {
      this.gain = target + smoothing * (this.gain - target);
      // Lookahead cannot anticipate the next window; the final limiter also catches transients.
      const value = Math.max(-PEAK_CEILING, Math.min(PEAK_CEILING, filtered[i]! * this.gain));
      output[i] = Math.round(value * 32767);
      this.peak = Math.max(this.peak, Math.abs(output[i]! / 32768));
    }
    return output;
  }
}
/** Render the same primary PCM as the selected production path, without opening ASR. */
export function renderQuietAudio(
  frames: Int16Array[],
  mode: QuietProcessingMode,
  streaming: boolean,
  fixedGainDbOrAdaptiveOptions?: number | AdaptiveProcessingOptions,
  fixedGainPeakGuard = false,
  adaptiveOptions?: AdaptiveProcessingOptions,
): QuietRenderResult {
  const fixedGainDb = typeof fixedGainDbOrAdaptiveOptions === "number" ? fixedGainDbOrAdaptiveOptions : undefined;
  const resolvedAdaptiveOptions = typeof fixedGainDbOrAdaptiveOptions === "number" ? adaptiveOptions : fixedGainDbOrAdaptiveOptions;
  if (!streaming && mode !== "highpass-fixed") return enhanceQuietAudio(frames, mode, resolvedAdaptiveOptions);
  const bypassGain = fixedGainPeakGuard && mode === "highpass-fixed" && (fixedGainDb ?? 0) > 0
    && frames.some(frame => frame.some(sample => Math.abs(sample) > FIXED_GAIN_BYPASS_PEAK_PCM));
  const processor = new QuietAudioProcessor(mode, bypassGain ? 0 : fixedGainDb, resolvedAdaptiveOptions);
  const output = frames.flatMap(frame => processor.push(frame));
  for (const frame of processor.finish()) output.push(frame);
  return { frames: output, ...processor.snapshot() };
}

export type QuietFailure = "empty" | "network" | "protocol" | "timeout" | "integrity";
export class QuietRecognitionError extends Error {
  constructor(public readonly kind: QuietFailure, message: string) { super(message); this.name = "QuietRecognitionError"; }
}
export const hasTranscript = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);
export function retryableAsrError(error: unknown): boolean {
  if (error instanceof ModelHttpError) return error.status >= 500 && error.status <= 599;
  const e = error as { name?: string; message?: string; cause?: { code?: string } };
  if (e?.name === "TimeoutError") return true;
  return /fetch failed|ENOTFOUND|ETIMEDOUT|ECONN|EAI_AGAIN|EPIPE|socket hang up|network error|stream ended before transcript\.text\.done/i.test((e?.message ?? "") + " " + (e?.cause?.code ?? ""));
}
export function quietFailure(error: unknown): QuietFailure {
  if (error instanceof QuietRecognitionError) return error.kind;
  if ((error as Error)?.name === "TimeoutError") return "timeout";
  return retryableAsrError(error) ? "network" : "protocol";
}
export interface QuietAttempt {
  attempt: number; processing: QuietProcessingMode; samples: number; audioMs: number;
  elapsedMs: number; outcome: "text" | "empty" | "network" | "protocol" | "timeout";
}
/** Buffered Seed audio is sent at real-time pace; reserve connection/final-response time too. */
export function quietWaitBudgetMs(provider: string, samples: number): number {
  return provider === "seed-asr" ? Math.ceil(Math.max(0, samples) / 16) + 45_000 : 30_000;
}
export interface QuietSessionOptions {
  /** Opt in to processing/upload during capture; offline diagnostics remain the default. */
  streaming?: boolean;
  onPartial?: (text: string) => void;
  autoRetry?: boolean;
  /** The controller can account for an adaptive connection deferred past release. */
  deadlineAt?: (requestedAt?: number, samples?: number) => number;
  audioPaced?: boolean;
  primary?: QuietProcessingMode;
  fixedGainDb?: number;
  /** Buffer phone fixed amplification until the complete raw PCM can be checked. */
  fixedGainPeakGuard?: boolean;
  fallback?: QuietProcessingMode;
  onAttempt?: (stats: QuietAttempt) => void;
}
/** Diagnostics are read live from the current provider, including an offline fallback. */
export interface QuietSession extends DoubaoSession {
  getDiagnostics(): AsrSessionDiagnostics;
}
/** The factory receives the partial-text sink for the main controller to wire to its provider. */
export function startQuietSession(
  create: (onPartial?: (text: string) => void) => Promise<DoubaoSession>,
  onEnhanced?: (stats: QuietAudioStats) => void,
  options: QuietSessionOptions = {},
): QuietSession {
  if (options.streaming && !options.fixedGainPeakGuard) return startStreamingQuietSession(create, onEnhanced, options);
  let frames: Int16Array[] = [];
  let cancelled = false, finished = false;
  let pending: Promise<string> | null = null;
  let active: DoubaoSession | null = null;
  let diagnosticsSession: DoubaoSession | null = null;
  const controller = new AbortController();
  const cancelledSessions = new WeakSet<DoubaoSession>();
  const cancelSession = (session: DoubaoSession | null): void => { if (session && !cancelledSessions.has(session)) { cancelledSessions.add(session); session.cancel(); } };
  return {
    getDiagnostics: () => diagnosticsSession?.getDiagnostics?.() ?? {},
    pushPcm(frame): void { if (!cancelled && !finished && frame.length) frames.push(new Int16Array(frame)); },
    cancel(): void { cancelled = true; frames = []; diagnosticsSession = null; cancelSession(active); controller.abort(); },
    finish(): Promise<string> {
      if (cancelled) return Promise.resolve("");
      if (pending) return pending;
      finished = true;
      pending = (async () => {
        const raw = frames; frames = [];
        if (options.primary !== "adaptive") {
          const levels = new AudioLevelMeter();
          for (const frame of raw) levels.push(frame);
          if (!levels.hasSignal(true)) return "";
        }
        const samples = raw.reduce((n, frame) => n + frame.length, 0);
        const deadline = options.deadlineAt?.() ?? Date.now() + quietWaitBudgetMs(options.audioPaced ? "seed-asr" : "", samples);
        const attempts = options.autoRetry === false ? 1 : 2;
        let fallback: QuietProcessingMode = options.fallback ?? "raw";
        for (let index = 0; index < attempts; index++) {
          if (cancelled) return "";
          let remaining = deadline - Date.now();
          if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
          const processing: QuietProcessingMode = index === 0 ? options.primary ?? "highpass-gain" : fallback;
          const gate = processing === "adaptive" && index === 0 ? new AdaptiveUploadGate() : undefined;
          const { frames: processed, ...stats } = gate ? renderAdaptiveOffline(raw, undefined, gate)
            : renderQuietAudio(raw, processing, false, options.fixedGainDb, options.fixedGainPeakGuard);
          if (gate && !gate.atEnd(stats.noiseDb ?? null)) return "";
          remaining = deadline - Date.now();
          if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
          onEnhanced?.(stats);
          const started = Date.now();
          let attemptSession: DoubaoSession | null = null;
          diagnosticsSession = null;
          try {
            const text = await withModelDeadline(Math.min(options.audioPaced ? quietWaitBudgetMs("seed-asr", samples) : index === 0 && attempts > 1 ? 20_000 : 30_000, remaining), controller.signal, async signal => {
              const session = await create(text => { if (!cancelled && !signal.aborted) options.onPartial?.(text); });
              attemptSession = session;
              if (cancelled || signal.aborted) { cancelSession(session); signal.throwIfAborted(); return ""; }
              active = diagnosticsSession = session;
              for (const frame of processed) session.pushPcm(frame);
              return session.finish();
            });
            if (cancelled) return "";
            options.onAttempt?.({ attempt: index + 1, processing, samples, audioMs: samples / 16, elapsedMs: Date.now() - started, outcome: hasTranscript(text) ? "text" : "empty" });
            if (hasTranscript(text)) return text;
            if (index + 1 === attempts) throw new QuietRecognitionError("empty", "Audio received, but no usable transcript was returned");
          } catch (error) {
            cancelSession(attemptSession);
            if (cancelled) return "";
            if (error instanceof QuietRecognitionError && error.kind === "empty") throw error;
            const kind = quietFailure(error);
            options.onAttempt?.({ attempt: index + 1, processing, samples, audioMs: samples / 16, elapsedMs: Date.now() - started, outcome: kind === "integrity" ? "protocol" : kind });
            if (index + 1 === attempts || !retryableAsrError(error)) throw error;
            // Transport failure: repeat the same processing, not a different audio experiment.
            fallback = processing;
          } finally { active = null; }
        }
        return "";
      })();
      return pending;
    },
  };
}

/** The first attempt streams; recovery replays the original complete PCM through offline DSP. */
function startStreamingQuietSession(
  create: (onPartial?: (text: string) => void) => Promise<DoubaoSession>,
  onEnhanced: ((stats: QuietAudioStats) => void) | undefined,
  options: QuietSessionOptions,
): QuietSession {
  const processing = options.primary ?? "highpass-gain";
  const processor = new QuietAudioProcessor(processing, options.fixedGainDb);
  const controller = new AbortController();
  const cancelledSessions = new WeakSet<DoubaoSession>();
  let raw: Int16Array[] = [], queued: Int16Array[] = [];
  let samples = 0, started = 0;
  let cancelled = false, finished = false, primaryClosed = false, openingSettled = false;
  let active: DoubaoSession | null = null;
  let diagnosticsSession: DoubaoSession | null = null;
  let opening: Promise<void> | null = null;
  let failure: { error: unknown } | null = null;
  let pending: Promise<string> | null = null;
  const cancelSession = (session: DoubaoSession | null): void => {
    if (!session || cancelledSessions.has(session)) return;
    cancelledSessions.add(session);
    try { session.cancel(); } catch { /* Cleanup must still abort waiters and release PCM. */ }
  };
  const fail = (error: unknown): void => {
    failure ??= { error };
    queued = [];
    cancelSession(active);
  };
  const forward = (frames: Int16Array[]): void => {
    if (cancelled || primaryClosed || failure) return;
    if (!active) { queued.push(...frames); return; }
    try { for (const frame of frames) active.pushPcm(frame); } catch (error) { fail(error); }
  };
  const connect = (): void => {
    started = Date.now();
    // Observe rejection during capture immediately, but never retry before finish().
    let requested: Promise<DoubaoSession>;
    try {
      requested = create(text => {
        if (!cancelled && !primaryClosed && !failure) options.onPartial?.(text);
      });
    } catch (error) { fail(error); openingSettled = true; opening = Promise.resolve(); return; }
    opening = Promise.resolve(requested).then(session => {
      openingSettled = true;
      if (cancelled || primaryClosed) { cancelSession(session); return; }
      active = diagnosticsSession = session;
      const frames = queued; queued = [];
      forward(frames);
    }, error => { openingSettled = true; fail(error); });
  };
  return {
    getDiagnostics: () => diagnosticsSession?.getDiagnostics?.() ?? {},
    pushPcm(frame): void {
      if (cancelled || finished || !frame.length) return;
      const copy = new Int16Array(frame);
      if (options.autoRetry !== false) raw.push(copy);
      samples += copy.length;
      forward(processor.push(copy));
      // Keep the pre-roll intact until adaptive has relative speech evidence.
      if (!opening && processor.readyToUpload()) connect();
    },
    cancel(): void {
      if (cancelled) return;
      cancelled = true;
      raw = []; queued = []; diagnosticsSession = null;
      // Discard the processor's short tail and prevent any later PCM emission.
      processor.finish();
      cancelSession(active);
      active = null;
      controller.abort();
    },
    finish(): Promise<string> {
      if (pending) return pending;
      if (cancelled) return Promise.resolve("");
      finished = true;
      forward(processor.finish());
      if (!opening && processing === "adaptive" && processor.readyToUpload()) connect();
      pending = (async () => {
        if (!opening) { raw = []; queued = []; return ""; }

        const deadline = options.deadlineAt?.(processing === "adaptive" ? started : undefined, samples)
          ?? Date.now() + quietWaitBudgetMs(options.audioPaced ? "seed-asr" : "", samples);
        const attempts = options.autoRetry === false ? 1 : 2;
        let fallback: QuietProcessingMode = options.fallback ?? "raw";
        try {
          for (let index = 0; index < attempts; index++) {
            if (cancelled) return "";
            const mode: QuietProcessingMode = index === 0 ? processing : fallback;
            const attemptStarted = index === 0 ? started : Date.now();
            let attemptSession: DoubaoSession | null = null;
            let attemptClosed = false;
            let remaining = deadline - Date.now();
            if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
            try {
              // An unresolved connection cannot safely overlap a retry. Do not
              // spend its last 10 s reserving a retry that cannot be started.
              if (index === 0 && processing === "adaptive" && !openingSettled && attempts > 1 && !options.audioPaced) {
                await withModelDeadline(remaining, controller.signal, () => opening!);
                remaining = deadline - Date.now();
                if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
              }
              const text = await withModelDeadline(Math.min(options.audioPaced ? quietWaitBudgetMs("seed-asr", samples) : index === 0 && attempts > 1 ? 20_000 : 30_000, remaining), controller.signal, async signal => {
                if (index === 0) {
                  await opening;
                  signal.throwIfAborted();
                  if (failure) throw failure.error;
                  attemptSession = active;
                  onEnhanced?.(processor.snapshot());
                } else {
                  diagnosticsSession = null;
                  const session = await create(partial => {
                    if (!cancelled && !attemptClosed && !signal.aborted) options.onPartial?.(partial);
                  });
                  if (cancelled || attemptClosed || signal.aborted) { cancelSession(session); signal.throwIfAborted(); return ""; }
                  active = attemptSession = diagnosticsSession = session;
                  const { frames: processed, ...stats } = renderQuietAudio(raw, mode, false, options.fixedGainDb);
                  // The primary already admitted this exact recording. A short
                  // take may have no offline gain estimate; never veto replay.
                  onEnhanced?.(stats);
                  signal.throwIfAborted();
                  for (const frame of processed) session.pushPcm(frame);
                }
                signal.throwIfAborted();
                return attemptSession!.finish();
              });
              if (cancelled) return "";
              const usable = hasTranscript(text);
              options.onAttempt?.({ attempt: index + 1, processing: mode, samples, audioMs: samples / 16, elapsedMs: Date.now() - attemptStarted, outcome: usable ? "text" : "empty" });
              if (usable) return text;
              cancelSession(active);
              if (index + 1 === attempts) throw new QuietRecognitionError("empty", "Audio received, but no usable transcript was returned");
            } catch (error) {
              cancelSession(active);
              if (cancelled) return "";
              if (error instanceof QuietRecognitionError && error.kind === "empty") throw error;
              const kind = quietFailure(error);
              options.onAttempt?.({ attempt: index + 1, processing: mode, samples, audioMs: samples / 16, elapsedMs: Date.now() - attemptStarted, outcome: kind === "integrity" ? "protocol" : kind });
              // A timed-out connection has no cancellation handle yet: do not overlap it with recovery.
              if (index + 1 === attempts || !retryableAsrError(error) || !openingSettled) throw error;
              // Keep the existing policy: transport retries use the same processing in offline mode.
              fallback = mode;
            } finally {
              attemptClosed = true;
              if (index === 0) primaryClosed = true;
              active = null;
              queued = [];
            }
          }
          return "";
        } finally { primaryClosed = true; raw = []; queued = []; cancelSession(active); active = null; }
      })();
      return pending;
    },
  };
}