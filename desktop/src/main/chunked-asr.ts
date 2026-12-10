import type { Settings } from "../shared/types";
import type { DoubaoSession } from "./doubao";
import { startOpenAiAsrSession } from "./asr";
import { withModelDeadline } from "./model-transport";

const SAMPLE_RATE = 16_000;
const ANALYSIS_SAMPLES = 320; // 20 ms, independent of incoming PCM frame boundaries.

export interface ChunkedAsrOptions {
  minSegmentMs?: number;
  silenceMs?: number;
  minSpeechMs?: number;
  speechPeak?: number;
  speechRms?: number;
  requestTimeoutMs?: number;
}

export const CHUNKED_ASR_DEFAULTS = Object.freeze({
  minSegmentMs: 6_000,
  silenceMs: 600,
  minSpeechMs: 80,
  // Conservative PCM16 energy gate, not a linguistic VAD. Low thresholds retain quiet speech.
  speechPeak: 64,
  speechRms: 24,
  requestTimeoutMs: 60_000,
});

export type OpenAiAsrSessionFactory = (settings: Settings) => DoubaoSession;
interface AudioFrame { start: number; pcm: Int16Array }
interface Segment { start: number; end: number }

/** Do not text-deduplicate: the speaker may intentionally repeat a word across a pause. */
function appendTranscript(previous: string, next: string): string {
  if (!previous) return next;
  if (!next) return previous;
  const cjkEnd = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff65]$/u;
  const cjkStart = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff65]/u;
  const closingPunctuation = /^[,.;:!?)}\]，。！？；：、]/u;
  const separator = cjkEnd.test(previous) || cjkStart.test(next) || closingPunctuation.test(next) ? "" : " ";
  return previous + separator + next;
}

/** Dependency injection keeps scheduling/audio tests independent of Electron and real model services. */
export function createChunkedOpenAiSessionFactory(
  createSession: OpenAiAsrSessionFactory,
  options: ChunkedAsrOptions = {},
): (settings: Settings, onPartial?: (text: string) => void) => DoubaoSession {
  const config = { ...CHUNKED_ASR_DEFAULTS, ...options };
  for (const [name, value] of Object.entries(config)) {
    if (!Number.isFinite(value) || value <= 0) throw new Error("Invalid chunked ASR option: " + name);
  }
  if (config.speechPeak > 32768 || config.speechRms > 32768) throw new Error("PCM16 energy thresholds exceed sample range");
  const minSegmentSamples = Math.ceil(config.minSegmentMs * SAMPLE_RATE / 1000);
  const silenceLimit = Math.ceil(config.silenceMs * SAMPLE_RATE / 1000);
  const minSpeechSamples = Math.ceil(config.minSpeechMs * SAMPLE_RATE / 1000);

  return (settings, onPartial) => {
    const snapshot = { ...settings };
    const frames: AudioFrame[] = [];
    const queue: Segment[] = [];
    const lifetime = new AbortController();
    let partialSink = onPartial;
    let totalSamples = 0;
    let analysedSamples = 0;
    let segmentStart = 0;
    let speechSamples = 0;
    let silenceSamples = 0;
    let windowSamples = 0;
    let windowPeak = 0;
    let windowSquares = 0;
    let completedText = "";
    let failed = false;
    let cancelled = false;
    let finishing = false;
    let finishPromise: Promise<string> | null = null;
    let worker: Promise<void> | null = null;
    let activeCancel: (() => void) | null = null;

    const release = (): void => {
      frames.length = 0;
      queue.length = 0;
      completedText = "";
      partialSink = undefined;
      totalSamples = analysedSamples = segmentStart = 0;
      speechSamples = silenceSamples = windowSamples = windowPeak = windowSquares = 0;
    };

    /** Locate the first retained frame with binary search; segment views share our immutable PCM copy. */
    const feed = (session: DoubaoSession, range: Segment): void => {
      let low = 0;
      let high = frames.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        const frame = frames[middle]!;
        if (frame.start + frame.pcm.length <= range.start) low = middle + 1;
        else high = middle;
      }
      for (let i = low; i < frames.length; i++) {
        const frame = frames[i]!;
        if (frame.start >= range.end) break;
        const start = Math.max(0, range.start - frame.start);
        const end = Math.min(frame.pcm.length, range.end - frame.start);
        if (end > start) session.pushPcm(frame.pcm.subarray(start, end));
      }
    };

    const recognise = async (range: Segment): Promise<string> => {
      if (cancelled) return "";
      const session = createSession(snapshot);
      let wasCancelled = false;
      let succeeded = false;
      const cancelOnce = (): void => {
        if (wasCancelled) return;
        wasCancelled = true;
        try { session.cancel(); } catch { /* Cancellation must not break queue cleanup. */ }
      };
      activeCancel = cancelOnce;
      try {
        feed(session, range);
        const text = await withModelDeadline(config.requestTimeoutMs, lifetime.signal, async (signal) => {
          signal.addEventListener("abort", cancelOnce, { once: true });
          try {
            signal.throwIfAborted();
            return await session.finish();
          } finally {
            signal.removeEventListener("abort", cancelOnce);
          }
        });
        if (typeof text !== "string") throw new Error("Invalid chunked ASR result: expected text");
        succeeded = true;
        return text.trim();
      } finally {
        if (!succeeded) cancelOnce();
        if (activeCancel === cancelOnce) activeCancel = null;
      }
    };

    const publish = (): void => {
      if (!partialSink || cancelled) return;
      try {
        // A subtitle observer may throw or return a rejected promise; neither should re-upload audio.
        void Promise.resolve(partialSink(completedText)).catch(() => undefined);
      } catch { /* Observer errors do not invalidate recognised audio. */ }
    };

    /** Own every background rejection immediately. Failure parks further uploads until full fallback. */
    const drain = async (): Promise<void> => {
      try {
        while (queue.length && !failed && !cancelled) {
          const segment = queue.shift()!;
          const text = await recognise(segment);
          if (cancelled) return;
          if (!text) throw new Error("ASR returned no text for a voiced segment");
          completedText = appendTranscript(completedText, text);
          publish();
        }
      } catch {
        if (!cancelled) failed = true;
        queue.length = 0;
      }
    };

    const pump = (): void => {
      if (worker || failed || cancelled || !queue.length) return;
      const running = drain();
      worker = running;
      void running.then(() => {
        if (worker === running) worker = null;
        pump();
      }, () => {
        // Defensive ownership even if a future change introduces an exception outside drain's catch.
        failed = true;
        queue.length = 0;
        if (worker === running) worker = null;
      });
    };

    const enqueue = (end: number): void => {
      if (end <= segmentStart || failed || cancelled) return;
      queue.push({ start: segmentStart, end });
      segmentStart = end;
      speechSamples = silenceSamples = 0;
      pump();
    };

    const analyseWindow = (allowCut: boolean): void => {
      if (!windowSamples) return;
      const rms = Math.sqrt(windowSquares / windowSamples);
      const voiced = windowPeak >= config.speechPeak && rms >= config.speechRms;
      if (voiced) {
        speechSamples += windowSamples;
        silenceSamples = 0;
      } else {
        silenceSamples += windowSamples;
      }
      windowSamples = windowPeak = windowSquares = 0;
      if (allowCut && speechSamples >= minSpeechSamples &&
          analysedSamples - segmentStart >= minSegmentSamples && silenceSamples >= silenceLimit) {
        enqueue(analysedSamples);
      }
    };

    const runFinish = async (): Promise<string> => {
      if (cancelled) return "";
      if (!failed) {
        // Only the remaining, never-uploaded range is eligible. A silent tail is not sent to the model.
        analyseWindow(false);
        if (speechSamples >= minSpeechSamples && segmentStart < totalSamples) enqueue(totalSamples);
        pump();
      }
      while (worker) await worker;
      if (cancelled) return "";
      if (!failed) return completedText;
      // A failed segment invalidates the segmented result. Retry exactly once via the original
      // full-audio adapter, after recording is complete and the failed/queued work has stopped.
      try {
        const fullText = await recognise({ start: 0, end: totalSamples });
        return cancelled ? "" : fullText;
      } catch (error) {
        if (cancelled) return "";
        throw error;
      }
    };

    return {
      pushPcm(frame): void {
        if (cancelled || finishing || !frame.length) return;
        const pcm = new Int16Array(frame);
        frames.push({ start: totalSamples, pcm });
        totalSamples += pcm.length;
        if (failed) return; // Retain every sample for fallback; no more segmentation work is useful.
        let offset = 0;
        while (offset < pcm.length && !cancelled) {
          const count = Math.min(ANALYSIS_SAMPLES - windowSamples, pcm.length - offset);
          for (let i = offset; i < offset + count; i++) {
            const sample = pcm[i]!;
            windowPeak = Math.max(windowPeak, Math.abs(sample));
            windowSquares += sample * sample;
          }
          offset += count;
          analysedSamples += count;
          windowSamples += count;
          if (windowSamples === ANALYSIS_SAMPLES) analyseWindow(true);
        }
      },
      cancel(): void {
        if (cancelled) return;
        cancelled = true;
        lifetime.abort();
        activeCancel?.();
        release();
      },
      finish(): Promise<string> {
        if (finishPromise) return finishPromise;
        finishing = true;
        finishPromise = runFinish().finally(release);
        // Callers still observe rejection; the session also owns it if a cancelled caller stops waiting.
        void finishPromise.catch(() => undefined);
        return finishPromise;
      },
    };
  };
}

/** HTTP segment requests: OpenAI multipart or StepFun JSON/SSE, without WebSocket streaming.
 * Finished, disjoint WAV segments upload
 * during recording. A continuous utterance is never hard-cut; short dictation remains one request.
 * This can reduce the tail of long dictation, adds a request per segment, and promises no two-second SLA. */
export function startChunkedOpenAiSession(settings: Settings, onPartial?: (text: string) => void): DoubaoSession {
  return createChunkedOpenAiSessionFactory(startOpenAiAsrSession)(settings, onPartial);
}
