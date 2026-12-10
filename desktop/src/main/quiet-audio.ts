import { ModelHttpError, withModelDeadline } from "./model-transport";
import type { AsrSessionDiagnostics, DoubaoSession } from "./doubao";
import { DEFAULT_PHONE_CAPTURE, parsePhoneCaptureSettings } from "../shared/phone-capture-settings";
import type { PhoneCapturePreset } from "../shared/types";

/** Desktop-only defaults; never use these to change a phone capture preset. */
export const DEFAULT_DESKTOP_QUIET_PROCESSING = "highpass-fixed" as const;
export const DESKTOP_QUIET_FIXED_GAIN_DB = 16;

const SAMPLE_RATE = 16000;
const WINDOW = 320; // 20 ms; carry partial windows across recorder frames.
const MAX_GAIN = 10 ** (30 / 20);
const TARGET_RMS = 10 ** (-24 / 20);
const PEAK_CEILING = 10 ** (-1 / 20);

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

/** One gain for the complete utterance: no frame-by-frame pumping, no trimming or denoising. */
export type QuietProcessing = "raw" | "gain" | "highpass" | "highpass-gain";
export type QuietProcessingMode = QuietProcessing | "highpass-fixed";
export interface PhoneQuietProfile {
  comparisonPreset: PhoneCapturePreset;
  processing: QuietProcessingMode;
  fixedGainDb?: number;
}

/** The first two comparison arms keep the old phone/PC quiet DSP unchanged. */
export function resolvePhoneQuietProfile(value: unknown, legacyProcessing: QuietProcessing): PhoneQuietProfile {
  const { comparisonPreset, processing, fixedGainDb } = { ...DEFAULT_PHONE_CAPTURE, ...parsePhoneCaptureSettings(value).patch };
  if (comparisonPreset !== "optimized") return { comparisonPreset, processing: legacyProcessing };
  return { comparisonPreset, processing, ...(processing === "highpass-fixed" ? { fixedGainDb } : {}) };
}

export const streamsQuietAudio = (provider: string): boolean => provider === "seed-asr" || provider === "doubao";

export function enhanceQuietAudio(frames: Int16Array[], mode: QuietProcessing = "highpass-gain"): { frames: Int16Array[]; gainDb: number; peak: number } {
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

  constructor(private readonly mode: QuietProcessingMode = "highpass-gain", fixedGainDb?: number) {
    this.fixedGainDb = mode === "highpass-fixed"
      ? parsePhoneCaptureSettings({ fixedGainDb }).patch.fixedGainDb ?? DEFAULT_PHONE_CAPTURE.fixedGainDb
      : 0;
    this.fixedGain = this.fixedGainDb === 0 ? 1 : 10 ** (this.fixedGainDb / 20);
  }

  /** Legacy profiles emit 20 ms windows; fixed gain needs no window or lookahead. */
  push(frame: Int16Array): Int16Array[] {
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
    if (this.ended) return [];
    this.ended = true;
    if (!this.used) return [];
    const output = this.render();
    this.used = 0;
    return [output];
  }

  snapshot(): { gainDb: number; peak: number } {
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
export function renderQuietAudio(frames: Int16Array[], mode: QuietProcessingMode, streaming: boolean, fixedGainDb?: number): { frames: Int16Array[]; gainDb: number; peak: number } {
  if (!streaming && mode !== "highpass-fixed") return enhanceQuietAudio(frames, mode);
  const processor = new QuietAudioProcessor(mode, fixedGainDb);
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
  deadlineAt?: () => number;
  audioPaced?: boolean;
  primary?: QuietProcessingMode;
  fixedGainDb?: number;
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
  onEnhanced?: (stats: { gainDb: number; peak: number }) => void,
  options: QuietSessionOptions = {},
): QuietSession {
  if (options.streaming) return startStreamingQuietSession(create, onEnhanced, options);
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
        const levels = new AudioLevelMeter();
        for (const frame of raw) levels.push(frame);
        if (!levels.hasSignal(true)) return "";
        const samples = raw.reduce((n, frame) => n + frame.length, 0);
        const deadline = options.deadlineAt?.() ?? Date.now() + quietWaitBudgetMs(options.audioPaced ? "seed-asr" : "", samples);
        const attempts = options.autoRetry === false ? 1 : 2;
        let fallback: QuietProcessingMode = options.fallback ?? "raw";
        for (let index = 0; index < attempts; index++) {
          if (cancelled) return "";
          let remaining = deadline - Date.now();
          if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
          const processing: QuietProcessingMode = index === 0 ? options.primary ?? "highpass-gain" : fallback;
          const enhanced = renderQuietAudio(raw, processing, false, options.fixedGainDb);
          remaining = deadline - Date.now();
          if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
          onEnhanced?.({ gainDb: enhanced.gainDb, peak: enhanced.peak });
          const started = Date.now();
          let attemptSession: DoubaoSession | null = null;
          diagnosticsSession = null;
          try {
            const text = await withModelDeadline(Math.min(options.audioPaced ? quietWaitBudgetMs("seed-asr", samples) : index === 0 && attempts > 1 ? 20_000 : 30_000, remaining), controller.signal, async signal => {
              const session = await create(text => { if (!cancelled && !signal.aborted) options.onPartial?.(text); });
              attemptSession = session;
              if (cancelled || signal.aborted) { cancelSession(session); signal.throwIfAborted(); return ""; }
              active = diagnosticsSession = session;
              for (const frame of enhanced.frames) session.pushPcm(frame);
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
  onEnhanced: ((stats: { gainDb: number; peak: number }) => void) | undefined,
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
      if (!opening) connect();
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
      pending = (async () => {
        if (!opening) return "";

        const deadline = options.deadlineAt?.() ?? Date.now() + quietWaitBudgetMs(options.audioPaced ? "seed-asr" : "", samples);
        const attempts = options.autoRetry === false ? 1 : 2;
        let fallback: QuietProcessingMode = options.fallback ?? "raw";
        try {
          for (let index = 0; index < attempts; index++) {
            if (cancelled) return "";
            const mode: QuietProcessingMode = index === 0 ? processing : fallback;
            const attemptStarted = index === 0 ? started : Date.now();
            let attemptSession: DoubaoSession | null = null;
            let attemptClosed = false;
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw new QuietRecognitionError("timeout", "Quiet recognition exceeded its processing budget");
            try {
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
                  const enhanced = renderQuietAudio(raw, mode, false, options.fixedGainDb);
                  onEnhanced?.({ gainDb: enhanced.gainDb, peak: enhanced.peak });
                  signal.throwIfAborted();
                  for (const frame of enhanced.frames) session.pushPcm(frame);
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