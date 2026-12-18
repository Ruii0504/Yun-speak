import { describe, expect, it, vi } from "vitest";
import {
  AdaptiveAudioProcessor, AdaptiveEstimator, AdaptiveHighpassFilter, AdaptiveLookaheadLimiter, measureAdaptiveFrame,
  AudioLevelMeter, QuietAudioProcessor, enhanceQuietAudio, quietWaitBudgetMs, renderQuietAudio,
  startQuietSession, type QuietAttempt, type QuietProcessing,
} from "./quiet-audio";
import type { DoubaoSession } from "./doubao";

function tone(amplitude: number, samples = 16000, hz = 1000): Int16Array {
  return Int16Array.from({ length: samples }, (_, i) => Math.round(amplitude * Math.sin(2 * Math.PI * hz * i / 16000)));
}
function measure(frame: Int16Array): AudioLevelMeter {
  const meter = new AudioLevelMeter(); meter.push(frame); return meter;
}
function provider() {
  const received: Int16Array[] = [];
  const session: DoubaoSession = { pushPcm: vi.fn(frame => received.push(frame)), finish: vi.fn(async () => "周五出门前还有几件事"), cancel: vi.fn() };
  return { session, received, open: vi.fn(async () => session) };
}

describe("legacy fixed gain rendering", () => {
  it("validates historical fixed gain without a phone profile, coercion or clamping", () => {
    for (const db of [-0.1, 30.1, NaN, Infinity, undefined]) {
      expect(new QuietAudioProcessor("highpass-fixed", db).snapshot().gainDb).toBe(0);
    }
    for (const db of [0, 4.5, 30]) {
      expect(new QuietAudioProcessor("highpass-fixed", db).snapshot().gainDb).toBe(db);
    }
  });

  it("emits fixed gain immediately, preserves state and matches one-shot PCM including a short tail", () => {
    const input = Int16Array.from(tone(900, 2107, 150), value => value + 1000);
    const chunks = [input.subarray(0, 57), input.subarray(57, 2098), input.subarray(2098)];
    const processor = new QuietAudioProcessor("highpass-fixed", 6);
    const first = processor.push(chunks[0]!);
    expect(first[0]).toHaveLength(57);
    const output = [...first, ...processor.push(chunks[1]!), ...processor.push(chunks[2]!)];
    expect(processor.finish()).toEqual([]);
    const flat = (frames: Int16Array[]) => frames.flatMap(frame => [...frame]);
    const oneShot = renderQuietAudio([input], "highpass-fixed", false, 6);
    expect(flat(output)).toEqual(flat(oneShot.frames));
    expect(renderQuietAudio(chunks, "highpass-fixed", true, 6)).toEqual({ ...oneShot, frames: output });
    expect(processor.snapshot().gainDb).toBe(6);
    const unity = renderQuietAudio(chunks, "highpass-fixed", false);
    expect(flat(unity.frames)).toEqual(flat(enhanceQuietAudio(chunks, "highpass").frames));
    expect(oneShot.peak / unity.peak).toBeCloseTo(10 ** (6 / 20), 2);
    expect(renderQuietAudio([Int16Array.of(32767, -32768)], "highpass-fixed", true, 30).frames[0])
      .toEqual(Int16Array.of(29204, -29204));
  });
});

describe("quiet audio", () => {
  it("accepts deliberate quiet speech that the normal voice gate rejects", () => {
    const meter = measure(tone(80));
    expect(meter.hasSignal(false)).toBe(false);
    expect(meter.hasSignal(true)).toBe(true);
  });
  it("carries 20ms windows across arbitrarily sized frames", () => {
    const audio = tone(120, 16000);
    const whole = measure(audio); const split = new AudioLevelMeter();
    for (let i = 0; i < audio.length; i += 127) split.push(audio.subarray(i, i + 127));
    expect(split.snapshot()).toEqual(whole.snapshot());
    expect(split.hasSignal(true)).toBe(true);
  });
  it("keeps the normal gate behavior for ordinary speech and brief clicks", () => {
    expect(measure(tone(2000)).hasSignal(false)).toBe(true);
    const click = new Int16Array(16000); click[700] = 30000;
    expect(measure(click).hasSignal(false)).toBe(false);
  });
  it("does not accept digital silence or a few sample counts of idle noise", () => {
    expect(measure(new Int16Array(16000)).hasSignal(true)).toBe(false);
    expect(measure(tone(3)).hasSignal(true)).toBe(false);
  });
  it("boosts a quiet utterance with one gain, retaining length and input samples", () => {
    const audio = tone(80); const original = audio.slice();
    const result = enhanceQuietAudio([audio.subarray(0, 100), audio.subarray(100)]);
    expect(result.frames.map(f => f.length)).toEqual([100, 15900]);
    expect(result.gainDb).toBeGreaterThan(20);
    expect(result.gainDb).toBeLessThanOrEqual(30);
    expect(measure(result.frames[1]!).peak).toBeGreaterThan(1000);
    expect(audio).toEqual(original);
  });
  it("caps peaks when a quiet sentence contains a loud transient", () => {
    const audio = tone(100); audio[8000] = 32000;
    const result = enhanceQuietAudio([audio]);
    expect(measure(result.frames[0]!).peak).toBeLessThanOrEqual(Math.ceil(32767 * 10 ** (-1 / 20)));
    expect(result.frames[0]!.length).toBe(audio.length);
  });
  it("removes DC and attenuates low rumble without removing speech frequencies", () => {
    const dc = enhanceQuietAudio([new Int16Array(16000).fill(1000)]).frames[0]!;
    expect(Math.abs(dc[15000]!)).toBeLessThan(2);
    const low = enhanceQuietAudio([tone(30000, 16000, 20)]);
    const high = enhanceQuietAudio([tone(30000, 16000, 1000)]);
    const rms = (a: Int16Array) => Math.sqrt(a.slice(1600).reduce((sum,v) => sum + v*v, 0) / (a.length - 1600));
    const filterRatio = (rms(low.frames[0]!) / 10 ** (low.gainDb / 20)) / (rms(high.frames[0]!) / 10 ** (high.gainDb / 20));
    expect(rms(dc)).toBeLessThan(2);
    expect(filterRatio).toBeLessThan(0.3);
  });
  it("leaves zeros as zeros", () => {
    const result = enhanceQuietAudio([new Int16Array(1000)]);
    expect(result.gainDb).toBe(0);
    expect(result.frames[0]).toEqual(new Int16Array(1000));
  });
});

describe("quiet recognition session", () => {
  it("uploads a complete enhanced utterance only after release, once", async () => {
    const p = provider(); const quiet = startQuietSession(p.open);
    quiet.pushPcm(tone(100, 8000)); quiet.pushPcm(new Int16Array(16000)); quiet.pushPcm(tone(100, 8000));
    expect(p.open).not.toHaveBeenCalled();
    const finish = quiet.finish();
    expect(quiet.finish()).toBe(finish);
    expect(await finish).toBe("周五出门前还有几件事");
    expect(p.open).toHaveBeenCalledTimes(1);
    expect(p.session.finish).toHaveBeenCalledTimes(1);
    expect(p.received.reduce((n,f) => n+f.length, 0)).toBe(32000);
  });
  it("does not open a provider for silence or after cancellation", async () => {
    const p = provider(); const silent = startQuietSession(p.open);
    silent.pushPcm(new Int16Array(16000)); expect(await silent.finish()).toBe("");
    const cancelled = startQuietSession(p.open); cancelled.pushPcm(tone(100)); cancelled.cancel();
    expect(await cancelled.finish()).toBe(""); expect(p.open).not.toHaveBeenCalled();
  });
  it("cancels a provider that opens after Esc without sending audio", async () => {
    const p = provider(); let resolve!: (s: DoubaoSession) => void;
    const quiet = startQuietSession(() => new Promise(r => { resolve = r; }));
    quiet.pushPcm(tone(100)); const pending = quiet.finish(); await Promise.resolve(); quiet.cancel(); resolve(p.session);
    expect(await pending).toBe(""); expect(p.session.cancel).toHaveBeenCalledOnce(); expect(p.received).toHaveLength(0);
  });
  it("propagates recognition failures so raw audio can be retried", async () => {
    const p = provider(); vi.mocked(p.session.finish).mockRejectedValue(new Error("temporary outage"));
    const audio = tone(100); const copy = audio.slice(); const quiet = startQuietSession(p.open);
    quiet.pushPcm(audio); await expect(quiet.finish()).rejects.toThrow("temporary outage"); expect(audio).toEqual(copy);
  });
  it("discards a late result after cancellation", async () => {
    const p = provider(); let resolve!: (s: string) => void;
    vi.mocked(p.session.finish).mockImplementation(() => new Promise(r => { resolve = r; }));
    const quiet = startQuietSession(p.open); quiet.pushPcm(tone(100)); const pending = quiet.finish();
    await vi.waitFor(() => expect(p.session.finish).toHaveBeenCalledOnce()); quiet.cancel(); resolve("不应输入的结果"); expect(await pending).toBe("");
    expect(p.session.cancel).toHaveBeenCalledOnce();
  });
});


describe("audio-paced quiet recognition", () => {
  it("keeps existing provider budgets and allows Seed audio plus network overhead", () => {
    expect(quietWaitBudgetMs("openai", 16000 * 120)).toBe(30_000);
    expect(quietWaitBudgetMs("seed-asr", 16000 * 40)).toBe(85_000);
  });
  it("recognizes a 40-second Seed recording without the old 30-second cutoff", async () => {
    vi.useFakeTimers();
    try {
      const p = provider();
      vi.mocked(p.session.finish).mockImplementation(async () => { await new Promise(resolve => setTimeout(resolve, 40_000)); return "长录音完整返回"; });
      const quiet = startQuietSession(p.open, undefined, { autoRetry: false, audioPaced: true, deadlineAt: () => Date.now() + quietWaitBudgetMs("seed-asr", 640000) });
      quiet.pushPcm(tone(100, 640000));
      const result = quiet.finish();
      await vi.advanceTimersByTimeAsync(30_001);
      expect(p.session.cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toBe("长录音完整返回");
    } finally { vi.useRealTimers(); }
  });
  it("cancels a paced upload immediately even when a provider does not settle", async () => {
    vi.useFakeTimers();
    try {
      const p = provider();
      vi.mocked(p.session.finish).mockImplementation(() => new Promise(() => {}));
      const quiet = startQuietSession(p.open, undefined, { autoRetry: false, audioPaced: true });
      quiet.pushPcm(tone(100));
      const result = quiet.finish(); await vi.advanceTimersByTimeAsync(0);
      quiet.cancel(); await expect(result).resolves.toBe("");
      expect(p.session.cancel).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function flatten(frames: Int16Array[]): Int16Array {
  const result = new Int16Array(frames.reduce((n, frame) => n + frame.length, 0));
  let offset = 0;
  for (const frame of frames) { result.set(frame, offset); offset += frame.length; }
  return result;
}

// All audio is synthetic; providers below only collect PCM in memory.
describe("incremental quiet audio", () => {
  it.each<QuietProcessing>(["raw", "gain", "highpass", "highpass-gain"])("keeps %s sample-exact across input partitions and drains an unpadded tail", mode => {
    const audio = tone(80, 4321, 71);
    audio.set(tone(32000, 800), 1600);
    audio.fill(0, 2800, 3500);
    audio[0] = -32768; audio[1] = 32767;
    const original = audio.slice();
    const whole = new QuietAudioProcessor(mode);
    const expected = [...whole.push(audio), ...whole.finish()];
    const split = new QuietAudioProcessor(mode);
    const actual: Int16Array[] = [];
    let offset = 0;
    for (const size of [1, 318, 1, 7, 640, 127, 1999, 1228]) {
      actual.push(...split.push(audio.subarray(offset, offset + size)));
      offset += size;
    }
    actual.push(...split.finish());
    expect(actual.map(frame => frame.length)).toEqual([...Array(13).fill(320), 161]);
    expect(actual).toEqual(expected);
    expect(flatten(actual)).toHaveLength(audio.length);
    expect(split.snapshot()).toEqual(whole.snapshot());
    expect(split.finish()).toEqual([]);
    expect(() => split.push(new Int16Array(1))).toThrow("already finished");
    expect(audio).toEqual(original);
    if (mode === "raw") expect(flatten(actual)).toEqual(audio);
  });
  it("owns partial input and emits a complete window immediately", () => {
    const processor = new QuietAudioProcessor("raw");
    const input = new Int16Array(319).fill(15);
    expect(processor.push(input)).toEqual([]);
    input.fill(99);
    expect(processor.push(Int16Array.of(17))).toEqual([Int16Array.from({ length: 320 }, (_, i) => i === 319 ? 17 : 15)]);
    expect(processor.finish()).toEqual([]);
  });
  it("smooths amplification sample by sample, caps gain and limits a later loud transient", () => {
    const processor = new QuietAudioProcessor("gain");
    const quiet = flatten(processor.push(new Int16Array(320 * 70).fill(40)));
    expect(quiet[0]).toBe(40);
    expect(quiet[quiet.length - 1]).toBeGreaterThan(1200);
    for (let i = 1; i < quiet.length; i++) expect(Math.abs(quiet[i]! - quiet[i - 1]!)).toBeLessThanOrEqual(1);
    expect(processor.snapshot().gainDb).toBeLessThanOrEqual(30);
    const transient = flatten(processor.push(new Int16Array(320).fill(32000)));
    expect(measure(transient).peak).toBeLessThanOrEqual(Math.ceil(32767 * 10 ** (-1 / 20)));
  });
  it("preserves DC filter state and all silence, including the last sample", () => {
    const processor = new QuietAudioProcessor("highpass");
    const dc: Int16Array[] = [];
    for (let i = 0; i < 100; i++) dc.push(...processor.push(new Int16Array(160).fill(1000)));
    expect(Math.abs(flatten(dc)[15999]!)).toBeLessThan(2);
    const zeros = new QuietAudioProcessor();
    expect(flatten([...zeros.push(new Int16Array(1281)), ...zeros.finish()])).toEqual(new Int16Array(1281));
    expect(zeros.snapshot()).toEqual({ gainDb: 0, peak: 0 });
  });
});

describe("streaming quiet recognition", () => {
  it("creates on the first push, sends before finish and forwards guarded partial text", async () => {
    const p = provider(); const onPartial = vi.fn();
    let partial!: (text: string) => void;
    const create = vi.fn(async (sink?: (text: string) => void) => { partial = sink!; return p.session; });
    const quiet = startQuietSession(create, undefined, { streaming: true, onPartial });
    quiet.pushPcm(tone(100, 320));
    expect(create).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(p.received).toHaveLength(1);
    expect(p.session.finish).not.toHaveBeenCalled();
    partial("正在说话"); expect(onPartial).toHaveBeenLastCalledWith("正在说话");
    quiet.pushPcm(tone(100, 9));
    expect(p.received).toHaveLength(1);
    const finish = quiet.finish(); expect(quiet.finish()).toBe(finish);
    quiet.pushPcm(tone(100));
    expect(await finish).toBe("周五出门前还有几件事");
    expect(p.received.map(frame => frame.length)).toEqual([320, 9]);
    expect(p.session.finish).toHaveBeenCalledOnce();
    partial("迟到字幕"); expect(onPartial).toHaveBeenCalledTimes(1);
  });
  it("buffers connection-time PCM in order, copies input and drains once when finish beats connect", async () => {
    const p = provider(); const connection = deferred<DoubaoSession>();
    const quiet = startQuietSession(() => connection.promise, undefined, { streaming: true, primary: "raw" });
    const input = tone(100, 647); const expected = input.slice();
    quiet.pushPcm(input.subarray(0, 319)); quiet.pushPcm(input.subarray(319)); input.fill(0);
    const finish = quiet.finish(); expect(quiet.finish()).toBe(finish);
    expect(p.received).toHaveLength(0);
    connection.resolve(p.session);
    expect(await finish).toBe("周五出门前还有几件事");
    expect(flatten(p.received)).toEqual(expected);
    expect(p.received.map(frame => frame.length)).toEqual([320, 320, 7]);
  });
  it("does not gate short or silent PCM in streaming mode, and keeps no-input finish lazy", async () => {
    const p = provider();
    expect(await startQuietSession(p.open, undefined, { streaming: true }).finish()).toBe("");
    expect(p.open).not.toHaveBeenCalled();
    const quiet = startQuietSession(p.open, undefined, { streaming: true });
    quiet.pushPcm(new Int16Array(1));
    expect(await quiet.finish()).toBe("周五出门前还有几件事");
    expect(flatten(p.received)).toEqual(new Int16Array(1));
  });
  it("cancels a late connection without sending queued PCM or waiting for it", async () => {
    const p = provider(); const connection = deferred<DoubaoSession>();
    const quiet = startQuietSession(() => connection.promise, undefined, { streaming: true });
    quiet.pushPcm(tone(100)); const finish = quiet.finish();
    quiet.cancel(); quiet.cancel();
    await expect(finish).resolves.toBe("");
    connection.resolve(p.session); await Promise.resolve();
    expect(p.session.cancel).toHaveBeenCalledOnce();
    expect(p.received).toHaveLength(0); expect(p.session.finish).not.toHaveBeenCalled();
  });
  it("cancels during capture and drops late partial text", async () => {
    const p = provider(); const onPartial = vi.fn(); let partial!: (text: string) => void;
    const quiet = startQuietSession(async sink => { partial = sink!; return p.session; }, undefined, { streaming: true, onPartial });
    quiet.pushPcm(tone(100, 320)); await Promise.resolve(); quiet.cancel();
    const received = p.received.length;
    partial("late"); quiet.pushPcm(tone(100));
    expect(await quiet.finish()).toBe(""); expect(onPartial).not.toHaveBeenCalled();
    expect(p.received).toHaveLength(received); expect(p.session.cancel).toHaveBeenCalledOnce();
    expect(p.session.finish).not.toHaveBeenCalled();
  });
  it("settles pending finish on cancel even if the provider never settles or cancel throws", async () => {
    const p = provider(); const result = deferred<string>();
    vi.mocked(p.session.finish).mockReturnValue(result.promise);
    vi.mocked(p.session.cancel).mockImplementation(() => { throw new Error("cleanup failed"); });
    const quiet = startQuietSession(p.open, undefined, { streaming: true });
    quiet.pushPcm(tone(100)); const finish = quiet.finish();
    await vi.waitFor(() => expect(p.session.finish).toHaveBeenCalledOnce());
    quiet.cancel(); await expect(finish).resolves.toBe("");
    result.resolve("迟到结果"); expect(await finish).toBe("");
    expect(p.open).toHaveBeenCalledOnce(); expect(p.session.cancel).toHaveBeenCalledOnce();
  });
  it("observes an early connection rejection and defers a single transport recovery until finish", async () => {
    const p = provider(); const connection = deferred<DoubaoSession>(); const attempts: QuietAttempt[] = [];
    const create = vi.fn().mockReturnValueOnce(connection.promise).mockResolvedValueOnce(p.session);
    const quiet = startQuietSession(create, undefined, { streaming: true, primary: "gain", onAttempt: stats => attempts.push(stats) });
    const input = tone(100, 1607); const original = input.slice();
    quiet.pushPcm(input.subarray(0, 321)); connection.reject(new Error("fetch failed"));
    await Promise.resolve(); await Promise.resolve();
    quiet.pushPcm(input.subarray(321)); input.fill(0);
    expect(create).toHaveBeenCalledOnce();
    expect(await quiet.finish()).toBe("周五出门前还有几件事");
    expect(create).toHaveBeenCalledTimes(2);
    expect(flatten(p.received)).toEqual(flatten(enhanceQuietAudio([original], "gain").frames));
    expect(attempts.map(stats => [stats.attempt, stats.processing, stats.outcome])).toEqual([[1, "gain", "network"], [2, "gain", "text"]]);
  });
  it("retries an empty final result offline from every original frame, after closing the first session", async () => {
    const first = provider(), second = provider(); const result = deferred<string>();
    vi.mocked(first.session.finish).mockReturnValue(result.promise);
    const create = vi.fn().mockResolvedValueOnce(first.session).mockImplementationOnce(async () => {
      expect(first.session.cancel).toHaveBeenCalledOnce(); return second.session;
    });
    const attempts: QuietAttempt[] = [];
    const quiet = startQuietSession(create, undefined, { streaming: true, onAttempt: stats => attempts.push(stats) });
    const input = tone(80, 1289); const original = input.slice();
    quiet.pushPcm(input.subarray(0, 123)); quiet.pushPcm(input.subarray(123)); input.fill(0);
    const finish = quiet.finish();
    await vi.waitFor(() => expect(first.session.finish).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledTimes(1); expect(flatten(first.received)).toHaveLength(original.length);
    result.resolve(" ... "); expect(await finish).toBe("周五出门前还有几件事");
    expect(create).toHaveBeenCalledTimes(2); expect(flatten(second.received)).toEqual(original);
    expect(attempts.map(stats => stats.outcome)).toEqual(["empty", "text"]);
    expect(attempts[1]?.processing).toBe("raw");
  });
  it("reports empty exhaustion once per attempt, and respects autoRetry false", async () => {
    const attempts: QuietAttempt[] = []; const first = provider(), second = provider();
    vi.mocked(first.session.finish).mockResolvedValue("。"); vi.mocked(second.session.finish).mockResolvedValue("");
    const create = vi.fn().mockResolvedValueOnce(first.session).mockResolvedValueOnce(second.session);
    const quiet = startQuietSession(create, undefined, { streaming: true, onAttempt: stats => attempts.push(stats) });
    quiet.pushPcm(tone(100)); await expect(quiet.finish()).rejects.toMatchObject({ kind: "empty" });
    expect(attempts.map(stats => stats.outcome)).toEqual(["empty", "empty"]);
    expect(second.session.cancel).toHaveBeenCalledOnce();
    const single = provider(); vi.mocked(single.session.finish).mockResolvedValue("");
    const noRetry = startQuietSession(single.open, undefined, { streaming: true, autoRetry: false });
    noRetry.pushPcm(tone(100)); await expect(noRetry.finish()).rejects.toMatchObject({ kind: "empty" });
    expect(single.open).toHaveBeenCalledOnce();
  });
  it.each([false, true])("classifies synchronous/create failures without retrying protocol errors (sync=%s)", async sync => {
    const create = vi.fn(() => { if (sync) throw new Error("bad protocol"); return Promise.reject(new Error("bad protocol")); });
    const attempts: QuietAttempt[] = [];
    const quiet = startQuietSession(create, undefined, { streaming: true, onAttempt: stats => attempts.push(stats) });
    quiet.pushPcm(tone(100)); await Promise.resolve();
    await expect(quiet.finish()).rejects.toThrow("bad protocol");
    expect(create).toHaveBeenCalledOnce(); expect(attempts.map(stats => stats.outcome)).toEqual(["protocol"]);
  });
  it("handles push failures with offline recovery and disables late primary callbacks", async () => {
    const first = provider(), second = provider(); const onPartial = vi.fn(); let partial!: (text: string) => void;
    vi.mocked(first.session.pushPcm).mockImplementation(() => { throw new Error("network error"); });
    const create = vi.fn().mockImplementationOnce(async sink => { partial = sink; return first.session; }).mockResolvedValueOnce(second.session);
    const quiet = startQuietSession(create, undefined, { streaming: true, onPartial });
    const input = tone(100, 1601); quiet.pushPcm(input);
    await Promise.resolve(); partial("broken"); expect(onPartial).not.toHaveBeenCalled();
    expect(await quiet.finish()).toBe("周五出门前还有几件事");
    expect(first.session.finish).not.toHaveBeenCalled(); expect(first.session.cancel).toHaveBeenCalledOnce();
    expect(flatten(second.received)).toEqual(flatten(enhanceQuietAudio([input]).frames));
  });
  it("cancels a fallback connection that resolves after cancellation", async () => {
    const first = provider(), second = provider(); const connection = deferred<DoubaoSession>();
    vi.mocked(first.session.finish).mockResolvedValue("");
    const create = vi.fn().mockResolvedValueOnce(first.session).mockReturnValueOnce(connection.promise);
    const quiet = startQuietSession(create, undefined, { streaming: true });
    quiet.pushPcm(tone(100)); const finish = quiet.finish();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    quiet.cancel(); await expect(finish).resolves.toBe("");
    connection.resolve(second.session); await Promise.resolve();
    expect(second.session.cancel).toHaveBeenCalledOnce(); expect(second.received).toHaveLength(0);
  });
  it("bounds an unresolved connection without starting concurrent fallback, and cancels its late session", async () => {
    vi.useFakeTimers();
    try {
      const p = provider(); const connection = deferred<DoubaoSession>(); const create = vi.fn(() => connection.promise);
      const quiet = startQuietSession(create, undefined, { streaming: true, deadlineAt: () => Date.now() + 100 });
      quiet.pushPcm(tone(100)); const checked = expect(quiet.finish()).rejects.toMatchObject({ name: "TimeoutError" });
      await vi.advanceTimersByTimeAsync(101); await checked;
      expect(create).toHaveBeenCalledOnce();
      connection.resolve(p.session); await Promise.resolve();
      expect(p.session.cancel).toHaveBeenCalledOnce(); expect(p.received).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });
  it("releases an established session when the finish deadline has already expired", async () => {
    const p = provider(); const quiet = startQuietSession(p.open, undefined, { streaming: true, deadlineAt: () => Date.now() - 1 });
    quiet.pushPcm(tone(100)); await Promise.resolve();
    await expect(quiet.finish()).rejects.toMatchObject({ kind: "timeout" });
    expect(p.session.cancel).toHaveBeenCalledOnce(); expect(p.session.finish).not.toHaveBeenCalled();
  });
});
// Recovery must remain serial even when the first final response hangs.
describe("streaming quiet recovery timing", () => {
  it("cancels a timed-out finish before a single offline fallback", async () => {
    vi.useFakeTimers();
    try {
      const first = provider(), second = provider(); const partials = vi.fn();
      let firstPartial!: (text: string) => void;
      vi.mocked(first.session.finish).mockReturnValue(new Promise(() => {}));
      const create = vi.fn().mockImplementationOnce(async sink => { firstPartial = sink; return first.session; }).mockImplementationOnce(async () => {
        expect(first.session.cancel).toHaveBeenCalledOnce(); return second.session;
      });
      const attempts: QuietAttempt[] = [];
      const quiet = startQuietSession(create, undefined, { streaming: true, onPartial: partials, onAttempt: stats => attempts.push(stats) });
      const audio = tone(80, 1281); quiet.pushPcm(audio);
      const finish = quiet.finish();
      await vi.advanceTimersByTimeAsync(19_999); expect(create).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(2); expect(await finish).toBe("周五出门前还有几件事");
      firstPartial("late primary"); expect(partials).not.toHaveBeenCalled();
      expect(flatten(second.received)).toEqual(flatten(enhanceQuietAudio([audio]).frames));
      expect(attempts.map(stats => [stats.attempt, stats.processing, stats.outcome])).toEqual([[1, "highpass-gain", "timeout"], [2, "highpass-gain", "text"]]);
      expect(create).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it("stops after a failing fallback, and suppresses fallback partials after cancellation", async () => {
    const first = provider(), second = provider(); const attempts: QuietAttempt[] = [];
    vi.mocked(first.session.finish).mockRejectedValue(new Error("fetch failed"));
    vi.mocked(second.session.finish).mockRejectedValue(new Error("network error"));
    const create = vi.fn().mockResolvedValueOnce(first.session).mockResolvedValueOnce(second.session);
    const quiet = startQuietSession(create, undefined, { streaming: true, onAttempt: stats => attempts.push(stats) });
    quiet.pushPcm(tone(100)); await expect(quiet.finish()).rejects.toThrow("network error");
    expect(create).toHaveBeenCalledTimes(2);
    expect(attempts.map(stats => stats.outcome)).toEqual(["network", "network"]);
    expect(first.session.cancel).toHaveBeenCalledOnce(); expect(second.session.cancel).toHaveBeenCalledOnce();

    const empty = provider(), fallback = provider(); const onPartial = vi.fn();
    let partial!: (text: string) => void;
    vi.mocked(empty.session.finish).mockResolvedValue("");
    vi.mocked(fallback.session.finish).mockReturnValue(new Promise(() => {}));
    const factory = vi.fn().mockResolvedValueOnce(empty.session).mockImplementationOnce(async sink => { partial = sink; return fallback.session; });
    const cancelled = startQuietSession(factory, undefined, { streaming: true, onPartial });
    cancelled.pushPcm(tone(100)); const finish = cancelled.finish();
    await vi.waitFor(() => expect(fallback.session.finish).toHaveBeenCalledOnce());
    partial("fallback partial"); expect(onPartial).toHaveBeenCalledOnce();
    cancelled.cancel(); await expect(finish).resolves.toBe("");
    partial("late fallback"); expect(onPartial).toHaveBeenCalledOnce();
    expect(fallback.session.cancel).toHaveBeenCalledOnce();
  });
});

describe("quiet provider diagnostics", () => {
  it.each([false, true])("returns empty diagnostics before connecting and for providers without the method (streaming=%s)", async streaming => {
    const p = provider();
    const quiet = startQuietSession(p.open, undefined, { streaming });
    expect(quiet.getDiagnostics()).toEqual({});
    quiet.pushPcm(tone(100));
    await expect(quiet.finish()).resolves.toBe("周五出门前还有几件事");
    expect(quiet.getDiagnostics()).toEqual({});
  });
  it.each([false, true])("reads live diagnostics with the provider receiver, retains final timing, and clears on cancel (streaming=%s)", async streaming => {
    const p = provider(); const result = deferred<string>();
    const stats = { queuedAudioMs: 20, audioTailMs: 0, finalResponseMs: 0 };
    const underlying = Object.assign(p.session, {
      getDiagnostics: vi.fn(function (this: DoubaoSession) {
        expect(this).toBe(underlying);
        return { ...stats };
      }),
    });
    vi.mocked(p.session.finish).mockReturnValue(result.promise);
    const quiet = startQuietSession(async () => underlying, undefined, { streaming });
    quiet.pushPcm(tone(100));
    if (streaming) {
      await vi.waitFor(() => expect(quiet.getDiagnostics()).toEqual(stats));
      expect(p.session.finish).not.toHaveBeenCalled();
    }
    const finish = quiet.finish();
    await vi.waitFor(() => expect(p.session.finish).toHaveBeenCalledOnce());
    expect(quiet.getDiagnostics()).toEqual(stats);
    stats.queuedAudioMs = 0; stats.audioTailMs = 17;
    expect(quiet.getDiagnostics()).toEqual(stats);
    stats.finalResponseMs = 84;
    result.resolve("识别完成");
    await expect(finish).resolves.toBe("识别完成");
    expect(quiet.getDiagnostics()).toEqual(stats);
    quiet.cancel();
    expect(quiet.getDiagnostics()).toEqual({});
  });
  it.each([false, true])("switches diagnostics to the current offline fallback without exposing stale primary values (streaming=%s)", async streaming => {
    const first = provider(), second = provider();
    const primaryResult = deferred<string>(), fallbackResult = deferred<string>();
    const connection = deferred<DoubaoSession>();
    Object.assign(first.session, { getDiagnostics: () => ({ queuedAudioMs: 120, finalResponseMs: 1 }) });
    const stats = { queuedAudioMs: 40, audioTailMs: 18, finalResponseMs: 2 };
    Object.assign(second.session, { getDiagnostics: () => ({ ...stats }) });
    vi.mocked(first.session.finish).mockReturnValue(primaryResult.promise);
    vi.mocked(second.session.finish).mockReturnValue(fallbackResult.promise);
    const create = vi.fn().mockResolvedValueOnce(first.session).mockReturnValueOnce(connection.promise);
    const quiet = startQuietSession(create, undefined, { streaming });
    quiet.pushPcm(tone(100));
    const finish = quiet.finish();
    await vi.waitFor(() => expect(first.session.finish).toHaveBeenCalledOnce());
    expect(quiet.getDiagnostics()).toEqual({ queuedAudioMs: 120, finalResponseMs: 1 });
    primaryResult.resolve("");
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(quiet.getDiagnostics()).toEqual({});
    connection.resolve(second.session);
    await vi.waitFor(() => expect(second.session.finish).toHaveBeenCalledOnce());
    expect(quiet.getDiagnostics()).toEqual(stats);
    stats.queuedAudioMs = 0; stats.finalResponseMs = 99;
    fallbackResult.resolve("重试完成");
    await expect(finish).resolves.toBe("重试完成");
    expect(quiet.getDiagnostics()).toEqual(stats);
  });
});


describe("desktop diagnostic production replica and fixed 16 dB", () => {
  it.each(["raw", "gain", "highpass", "highpass-gain", "highpass-fixed"] as const)("reuses the exact streaming %s PCM including arbitrary partitions and the tail", async mode => {
    const input = tone(80, 4321, 71);
    input.set(tone(32000, 800), 1600);
    input.fill(0, 2800, 3500);
    const original = input.slice();
    const chunks = [input.subarray(0, 7), input.subarray(7, 319), input.subarray(319, 3521), input.subarray(3521)];
    const processor = new QuietAudioProcessor(mode, 16);
    const live = [...chunks.flatMap(chunk => processor.push(chunk)), ...processor.finish()];
    const offline = renderQuietAudio([input], mode, true, 16);
    expect(flatten(offline.frames)).toEqual(flatten(live));
    expect({ gainDb: offline.gainDb, peak: offline.peak }).toEqual(processor.snapshot());
    const p = provider();
    const online = startQuietSession(async () => p.session, undefined, { streaming: true, primary: mode, fixedGainDb: 16, autoRetry: false });
    for (const chunk of chunks) online.pushPcm(chunk);
    await online.finish();
    expect(flatten(p.received)).toEqual(flatten(offline.frames));
    expect(input).toEqual(original);
  });
  it("preserves synthetic signal/noise power contrast at fixed 16 dB and stays under the existing limiter", () => {
    const signal = tone(400, 32000, 1000), noise = tone(80, 32000, 2100);
    const rms = (a: Int16Array) => Math.sqrt(a.reduce((sum, value) => sum + value * value, 0) / a.length);
    const snr = (s: Int16Array, n: Int16Array) => 20 * Math.log10(rms(s.subarray(3200)) / rms(n.subarray(3200)));
    const fixed = (a: Int16Array, gain = 16) => flatten(renderQuietAudio([a], "highpass-fixed", true, gain).frames);
    const before = snr(signal, noise), after = snr(fixed(signal), fixed(noise));
    expect(Math.abs(after - before)).toBeLessThan(0.05); // High-pass response and PCM16 rounding only.
    expect(Math.abs(after - snr(fixed(signal, 0), fixed(noise, 0)))).toBeLessThan(0.02);
    const mixed = Int16Array.from(signal, (value, i) => value + noise[i]!);
    const out = fixed(mixed);
    expect(20 * Math.log10(rms(out.subarray(3200)) / rms(fixed(mixed, 0).subarray(3200)))).toBeCloseTo(16, 2);
    expect(out.filter(value => Math.abs(value) >= 29204).length / out.length).toBeLessThanOrEqual(0.0005);
    const stress = fixed(Int16Array.from({ length: 3200 }, (_, i) => i % 2 ? -32768 : 32767));
    expect(Math.max(...stress.map(value => Math.abs(value)))).toBeLessThanOrEqual(29204);
    expect(stress.filter(value => value === -32768 || value === 32767)).toHaveLength(0);
  });
});

describe("phone fixed gain raw-peak bypass", () => {
  const limiterPcm = 29204; // round(10 ** (-1 / 20) * 32767)
  const limited = (pcm: Int16Array) => pcm.filter(sample => Math.abs(sample) === limiterPcm).length;
  const fixed = (frames: Int16Array[], gainDb: number, guard = true) =>
    renderQuietAudio(frames, "highpass-fixed", false, gainDb, guard);

  it.each([
    ["B01", 0.2814], ["B02", 0.2943], ["B03", 0.3596], ["B04", 0.3720], ["B05", 0.5003],
    ["recorded silence floor", 0.0345],
  ] as const)("preserves fixed-gain PCM for a synthetic %s peak of %s FS", (_sample, peak) => {
    const input = tone(Math.round(peak * 32768), 3200);
    const frames = [input.subarray(0, 57), input.subarray(57)];
    for (const gainDb of [8, 10, 12, 16]) {
      const before = fixed(frames, gainDb, false);
      const after = fixed(frames, gainDb);
      expect(after.gainDb).toBe(gainDb);
      expect(after.frames).toEqual(before.frames);
      expect(limited(flatten(after.frames))).toBe(limited(flatten(before.frames)));
    }
  });

  it("bypasses 10 dB for near-normal input and preserves the unity high-pass PCM", () => {
    const frames = [tone(Math.round(0.85 * 32768))];
    const before = flatten(fixed(frames, 10, false).frames);
    const after = fixed(frames, 10);
    expect(limited(before) / before.length).toBeGreaterThan(0.5);
    expect(limited(flatten(after.frames))).toBe(0);
    expect(after).toEqual(fixed(frames, 0, false));
  });

  it("keeps fixed gain at or below the threshold and considers absolute peaks in one-sample tails", () => {
    // 0.60 * 32768 = 19660.8, so an exact 0.60 FS sample cannot be represented in PCM16.
    for (const sign of [-1, 1]) {
      const below = [Int16Array.of(sign * 19660)];
      const above = [Int16Array.of(sign * 19661)];
      expect(fixed(below, 10)).toEqual(fixed(below, 10, false));
      expect(fixed(above, 10)).toEqual(fixed(above, 0, false));
    }
  });

  it("preserves digital silence at the requested gain", () => {
    const frames = [new Int16Array(1600)];
    expect(fixed(frames, 10)).toEqual({ frames, gainDb: 10, peak: 0 });
  });

  it.each([false, true])("uses a late peak to choose one gain before opening ASR (streaming=%s)", async streaming => {
    const p = provider();
    const enhanced = vi.fn();
    const early = tone(8192, 3200), tail = Int16Array.of(-27853);
    const session = startQuietSession(p.open, enhanced, {
      primary: "highpass-fixed", fixedGainDb: 10, fixedGainPeakGuard: true, autoRetry: false, streaming,
    });
    session.pushPcm(early);
    await Promise.resolve();
    expect(p.open).not.toHaveBeenCalled();
    session.pushPcm(tail);
    await session.finish();
    const unity = fixed([early, tail], 0, false);
    expect(p.received).toEqual(unity.frames);
    expect(enhanced).toHaveBeenCalledWith({ gainDb: 0, peak: unity.peak });
  });
});


describe("adaptive quiet audio candidate-v1", () => {
  const frameStats = (rmsDb: number, peakDb = rmsDb) => ({ rmsDb, subframePeakDb: new Float64Array(40).fill(peakDb) });

  it.each([false, true])("keeps 3 seconds of silence at 0 dB with zero output (streaming=%s)", streaming => {
    const result = renderQuietAudio([new Int16Array(16000 * 3)], "adaptive", streaming);
    expect(result.gainDb).toBe(0);
    expect(result.limiterTriggeredSamples).toBe(0);
    const pcm = flatten(result.frames);
    expect(pcm).toHaveLength(48000);
    expect(pcm.every(value => value === 0)).toBe(true);
    expect(result.speechDb).toBeNull();
  });

  it("ignores one 0.5 FS subframe outlier in the offline peak reference", () => {
    const input = new Int16Array(48000);
    input.set(tone(50, input.length - 4800, 180), 4800);
    input[24000] = 16384;
    const candidate = renderQuietAudio([input], "adaptive", false);
    const legacy = enhanceQuietAudio([input], "highpass-gain");
    expect(candidate.gainDb).toBe(30);
    expect(candidate.limiterTriggeredSamples).toBeGreaterThan(0);
    expect(candidate.peak).toBeLessThanOrEqual(10 ** (-1 / 20) + 1e-12);
    expect(flatten(candidate.frames).every(x => Math.abs(x) <= 29204)).toBe(true);
    expect(Math.abs(legacy.gainDb - 5)).toBeLessThan(0.5);
    expect(candidate.gainDb - legacy.gainDb).toBeGreaterThan(20);
  });

  it("holds +30 dB through two seconds of silence and resumes within 40 ms", () => {
    const processor = new AdaptiveAudioProcessor();
    const voice = tone(50, 320);
    expect(processor.getState()).toBe("IDLE");
    processor.push(new Int16Array(320));
    expect(processor.getState()).toBe("CALIBRATE");
    processor.push(new Int16Array(320 * 14));
    expect(processor.snapshot().gainDb).toBe(0);
    // Two quiet phrases with a noise-floor observation between them allow the
    // 20 dB/s ramp to reach the actual target before the long pause.
    for (let i = 0; i < 2; i++) {
      processor.push(new Int16Array(640));
      for (let j = 0; j < 42; j++) processor.push(voice);
    }
    expect(processor.getState()).toBe("TRACK");
    const established = processor.snapshot().gainDb;
    expect(established).toBe(30);
    for (let i = 0; i < 100; i++) {
      processor.push(new Int16Array(320));
      expect(processor.snapshot().gainDb).toBe(established);
    }
    expect(processor.getState()).toBe("HOLD");
    expect(processor.snapshot().speechDb).toBeNull();
    const resumed = flatten([...processor.push(voice), ...processor.push(voice), ...processor.finish()]);
    expect(processor.getState()).toBe("TRACK");
    const target = 10 ** (30 / 20);
    expect(10 ** (processor.snapshot().gainDb / 20)).toBeGreaterThanOrEqual(target * 0.8);
    const rms = (a: Int16Array) => Math.sqrt(a.reduce((sum, x) => sum + x*x, 0) / a.length);
    // The first 80 samples still belong to the pause.
    expect(rms(resumed.subarray(80)) / rms(voice)).toBeGreaterThanOrEqual(target * 0.8);
  });

  it("respects cold-start and per-frame slew limits after 2 s of initial silence", () => {
    const processor = new AdaptiveAudioProcessor();
    processor.push(new Int16Array(32000));
    for (let i = 0; i < 10; i++) {
      processor.push(tone(50, 320));
      expect(processor.snapshot().gainDb).toBeCloseTo(i * 0.4, 12);
    }
    processor.push(tone(30000, 320));
    expect(processor.snapshot().gainDb).toBeCloseTo(3.6 - 0.8, 12);
  });

  it("calibrates with P10, then follows a rising one-second minimum at 0.5", () => {
    const estimator = new AdaptiveEstimator();
    for (let i = 0; i < 14; i++) expect(estimator.push(frameStats(-80 + i)).noiseDb).toBeNull();
    expect(estimator.push(frameStats(-66)).noiseDb).toBeCloseTo(-78.6, 12);
    for (let i = 0; i < 35; i++) estimator.push(frameStats(-60));
    expect(estimator.current().noiseDb).toBe(-80);
    expect(estimator.push(frameStats(-60)).noiseDb).toBe(-79.5);
  });

  it("uses strict N+8 gating, P90 speech and P99.9 subframe peaks over the last second", () => {
    const estimator = new AdaptiveEstimator();
    for (let i = 0; i < 38; i++) estimator.push(frameStats(-80));
    estimator.push(frameStats(-72));
    for (let i = 0; i < 10; i++) estimator.push(frameStats(-61 + i));
    const transient = frameStats(-51, -26);
    transient.subframePeakDb[0] = -6;
    const result = estimator.push(transient);
    expect(result).toEqual({ speechDb: -52, noiseDb: -80, peakDb: -26, gainDb: 25 });
    for (let i = 0; i < 50; i++) estimator.push(frameStats(-80));
    expect(estimator.current()).toEqual({ speechDb: null, noiseDb: -80, peakDb: -80, gainDb: 0 });
    const noiseLimited = Array.from({ length: 15 }, () => frameStats(-60));
    const noisySpeech = [...noiseLimited, frameStats(-50), frameStats(-50)];
    // 默认改为无噪声上限，原 −50 已实测把 5/6 堵死
    expect(AdaptiveEstimator.offline(noisySpeech).gainDb).toBe(24);
    expect(AdaptiveEstimator.offline(noisySpeech, { noiseCeilingDbfs: -50 }).gainDb).toBe(10);
  });

  it("reaches the -26 dBFS output target with default options when SNR is sufficient", () => {
    const result = renderQuietAudio([new Int16Array(4800), tone(1600, 4800)], "adaptive", false);
    const speech = flatten(result.frames).subarray(4800);
    const rms = Math.sqrt(speech.reduce((sum, sample) => sum + sample * sample, 0) / speech.length);
    const rmsDb = 20 * Math.log10(rms / 32768);
    expect(result.gainDb).toBeGreaterThan(0);
    expect(rmsDb).toBeCloseTo(-26, 1);
  });

  it("uses the entire recording while letting startup zeros expire from the noise window", () => {
    const frames = Array.from({ length: 500 }, () => frameStats(-65));
    frames[0] = frameStats(-120);
    for (let i = 80; i < 110; i++) frames[i] = frameStats(-42, -35);
    // 35 minimum holds (frames 16..50); frame 15 is the P10 calibration, not a hold.
    // P10 of 486 estimates falls between the 14th and 15th rise steps.
    const floor = -65 - 55 * (2 ** -14 + 2 ** -15) / 2;
    // 默认改为无噪声上限，原 −50 已实测把 5/6 堵死
    expect(AdaptiveEstimator.offline(frames)).toEqual({ noiseDb: floor, speechDb: -42, peakDb: -35, gainDb: 16 });
  });

  it("ignores historical fixed gain and peak guard in the adaptive executor", () => {
    const frames = [new Int16Array(4800), tone(250, 6473)];
    expect(renderQuietAudio(frames, "adaptive", true, 30, true)).toEqual(renderQuietAudio(frames, "adaptive", true));
  });

  it("follows a 1 s white noise floor at -60 dBFS down to -80 dBFS for the next 2 s", () => {
    const estimator = new AdaptiveEstimator();
    let seed = 12345;
    const noise = (level: number) => {
      const samples = Float64Array.from({ length: 320 }, () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 2 ** 31 - 1;
      });
      const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
      return measureAdaptiveFrame(samples.map(value => value * 10 ** (level / 20) / rms));
    };
    for (let i = 0; i < 50; i++) estimator.push(noise(-60));
    expect(estimator.current().noiseDb).toBeCloseTo(-60, 10);
    for (let i = 0; i < 100; i++) expect(estimator.push(noise(-80)).noiseDb).toBeCloseTo(-80, 10);
  });

  it("limits a +30 dB transient with 80 samples of smooth attack and 50 ms release", () => {
    const limiter = new AdaptiveLookaheadLimiter();
    const gain = 10 ** (30 / 20);
    const input = new Float64Array(1040).fill(0.01 * gain);
    input[160] = -0.5 * gain;
    const ceiling = 10 ** (-1 / 20);
    expect(limiter.process(input.subarray(0, 80))).toHaveLength(0);
    const first = limiter.process(input.subarray(80));
    const tail = limiter.finish();
    expect(tail).toHaveLength(80);
    const output = [...first, ...tail];
    expect(output).toHaveLength(input.length);
    expect(Math.max(...output.map(Math.abs))).toBeLessThanOrEqual(ceiling + 1e-12);
    expect(output[160]).toBeCloseTo(-ceiling, 12);
    expect(output[80]).toBe(input[80]);
    for (let i = 81; i < 160; i++) expect(output[i]).toBeLessThan(output[i - 1]!);
    const minGain = ceiling / Math.abs(input[160]!);
    expect(output[960]! / input[960]!).toBeCloseTo(1 - (1 - minGain) / Math.E, 12);
    expect(limiter.getTriggeredSamples()).toBe(1);
  });

  it.each([1, 43, 85, 171, 256, 277, 319, 320, 321])("flushes exactly %i samples", length => {
    const processor = new AdaptiveAudioProcessor();
    const input = Int16Array.from({ length }, (_, index) => index % 17 - 8);
    const output = [...processor.push(input), ...processor.finish()];
    expect(flatten(output)).toHaveLength(length);
    expect(processor.finish()).toEqual([]);
  });

  it("carries partial packets, including 319 + 1, across calibration, limiting and finish", () => {
    const input = new Int16Array(19043);
    input.set(tone(50, input.length - 4800), 4800);
    input[15000] = -30000;
    const expected = renderQuietAudio([input], "adaptive", true);
    const processor = new QuietAudioProcessor("adaptive");
    const output: Int16Array[] = [];
    const sizes = [319, 1, 43, 85, 171, 256, 277, 320, 321];
    for (let i = 0, offset = 0; offset < input.length; i++) {
      const size = sizes[i % sizes.length]!;
      output.push(...processor.push(input.subarray(offset, offset + size)));
      if (i === 1) expect(flatten(output)).toHaveLength(240);
      offset += size;
    }
    output.push(...processor.finish());
    expect(flatten(output)).toHaveLength(input.length);
    expect(flatten(output)).toEqual(flatten(expected.frames));
    expect(processor.snapshot().limiterTriggeredSamples).toBeGreaterThan(0);
    expect(processor.finish()).toEqual([]);
    expect(() => processor.push(input)).toThrow(/finished/);
  });

  it.each([false, true])("gates uploads relative to the noise floor and preserves pre-roll (streaming=%s)", async streaming => {
    const p = provider();
    const options = { primary: "adaptive", streaming, autoRetry: false } as const;
    const idle = startQuietSession(p.open, undefined, options);
    idle.pushPcm(Int16Array.from(tone(80, 32000), x => x + 2000));
    await expect(idle.finish()).resolves.toBe("");
    expect(p.open).not.toHaveBeenCalled();
    const enhanced = vi.fn();
    const live = startQuietSession(p.open, enhanced, options);
    const input = [new Int16Array(4800), tone(10, 3200), new Int16Array(173)];
    live.pushPcm(input[0]!);
    expect(p.open).not.toHaveBeenCalled();
    live.pushPcm(input[1]!);
    expect(p.open).toHaveBeenCalledTimes(streaming ? 1 : 0);
    live.pushPcm(input[2]!);
    await live.finish();
    expect(flatten(p.received)).toEqual(flatten(renderQuietAudio(input, "adaptive", streaming).frames));
    expect(enhanced).toHaveBeenCalledWith(expect.objectContaining({ limiterTriggeredSamples: 0 }));
  });

  it("keeps adaptive filter intermediates in Float64 precision", () => {
    const pcm = Int16Array.of(4045, -7686, 11327);
    const input = Float64Array.from(pcm, x => x / 32768);
    const alpha = Math.exp(-2 * Math.PI * 80 / 16000);
    let previousIn = 0, previousOut = 0;
    const expected = input.map(value => {
      const output = alpha * (previousOut + value - previousIn);
      previousIn = value; previousOut = output;
      return output;
    });
    const actual = new AdaptiveHighpassFilter().process(pcm);
    expect(actual).toEqual(expected);
    expect(actual[0]).not.toBe(Math.fround(expected[0]!));
    const offline = renderQuietAudio([pcm.subarray(0, 1), pcm.subarray(1)], "adaptive", false);
    const peak = Math.max(...expected.map(Math.abs));
    expect(offline.peak).toBe(peak);
    expect(offline.peak).not.toBe(Math.fround(peak));
    expect(offline.peakDb).toBe(20 * Math.log10(peak));
    expect(measureAdaptiveFrame(actual).rmsDb).toBe(20 * Math.log10(Math.sqrt(Array.from(actual).reduce((sum, value) => sum + value * value, 0) / actual.length)));
  });
});


describe("adaptive upload gate", () => {
  const streamingOptions = { primary: "adaptive", streaming: true, autoRetry: false } as const;
  const text = "周五出门前还有几件事";
  const voiced = [new Int16Array(4800), tone(10, 640)];
  const tail = [new Int16Array(4800), tone(10, 320), tone(10, 137)];

  it.each([
    ["200 ms below the old quiet threshold", [tone(10, 3200, 180)]],
    ["speech ends before calibration and the take ends in silence", [tone(8, 1920), new Int16Array(2240)]],
    ["10 ms startup gap", [new Int16Array(160), tone(10, 3040, 180)]],
    ["20 ms startup gap", [new Int16Array(320), tone(10, 2880, 180)]],
    ["30 ms startup gap", [new Int16Array(480), tone(10, 2720, 180)]],
    ["weak ending before calibration", [new Int16Array(3200), tone(5, 1280)]],
    ["one sample before calibration", [tone(10, 4799, 180)]],
    ["exactly 300 ms", [tone(10, 4800, 180)]],
    ["one sample after calibration", [tone(10, 4801, 180)]],
    ["only the last calibration frame is voiced", [new Int16Array(4480), tone(10, 320)]],
    ["320 ms with one voiced frame", [new Int16Array(4800), tone(10, 320)]],
    ["320 ms without pre-roll", [tone(10, 5120, 180)]],
    ["340 ms without pre-roll", [tone(10, 5440, 180)]],
    ["one incomplete voiced frame after silence", [new Int16Array(16000), tone(10, 173)]],
    ["37 sample tail", [new Int16Array(4800), tone(10, 37)]],
    ["very weak voice with a relative floor", [new Int16Array(4800), tone(3, 640), tone(3, 320, 180)]],
    ["speech during calibration followed by a long pause", [new Int16Array(1280), tone(10, 2240), new Int16Array(19200)]],
  ] as const)("sends complete processed PCM once: %s", async (_, chunks) => {
    const input = [...chunks];
    for (const streaming of [true, false]) {
      const p = provider();
      const quiet = startQuietSession(p.open, undefined, { ...streamingOptions, streaming });
      for (const frame of input) quiet.pushPcm(frame);
      await expect(quiet.finish()).resolves.toBe(text);
      expect(p.open).toHaveBeenCalledOnce();
      expect(p.session.finish).toHaveBeenCalledOnce();
      const pcm = flatten(p.received);
      expect(pcm).toEqual(flatten(renderQuietAudio(input, "adaptive", streaming).frames));
      expect(pcm).not.toEqual(flatten(input));
    }
  });

  it.each([3200, 4800, 5120, 16000])("ignores idle noise and keyboard transients over %i samples", async length => {
    let seed = 241;
    const noise = Int16Array.from({ length }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.round(40 * (seed / 2 ** 31 - 1));
    });
    const clicks = new Int16Array(length);
    for (let i = 319; i < length; i += 1280) clicks[i] = 26000;
    const lastClick = new Int16Array(length); lastClick[length - 173] = 21000;
    const keys = new Int16Array(length);
    for (let i = 250; i < length; i += 1280) {
      for (let j = 0; j < 120 && i + j < length; j++) keys[i + j] = Math.round(noise[j]! * 450 * Math.exp(-j / 24));
    }
    const idleDevice = Int16Array.from(tone(80, length), x => x + 2000);
    for (const input of [new Int16Array(length), tone(3, length), noise, clicks, lastClick, keys,
      new Int16Array(length).fill(2000), idleDevice, tone(80, length, 50), tone(80, length, 60)]) {
      for (const streaming of [true, false]) {
        const p = provider();
        const quiet = startQuietSession(p.open, undefined, { ...streamingOptions, streaming });
        quiet.pushPcm(input);
        await expect(quiet.finish()).resolves.toBe("");
        expect(p.open).not.toHaveBeenCalled();
        expect(p.received).toHaveLength(0);
      }
    }
  });

  it("first becomes ready on flushing a partial second voice frame; finish beats connect", async () => {
    const processor = new QuietAudioProcessor("adaptive");
    const p = provider(), connection = deferred<DoubaoSession>();
    const create = vi.fn(() => connection.promise);
    const quiet = startQuietSession(create, undefined, streamingOptions);
    for (const frame of tail) { processor.push(frame); quiet.pushPcm(frame); }
    expect(processor.readyToUpload()).toBe(false);
    expect(create).not.toHaveBeenCalled();
    processor.finish(); expect(processor.readyToUpload()).toBe(true);
    const result = quiet.finish();
    expect(create).toHaveBeenCalledOnce(); expect(quiet.finish()).toBe(result);
    expect(p.received).toHaveLength(0);
    connection.resolve(p.session);
    await expect(result).resolves.toBe(text);
    expect(flatten(p.received)).toEqual(flatten(renderQuietAudio(tail, "adaptive", true).frames));
    expect(p.session.finish).toHaveBeenCalledOnce();
    expect(p.session.cancel).not.toHaveBeenCalled();
  });

  it.each([false, true])("drops queued speech and callbacks when cancelling before connect (finishing=%s)", async finishing => {
    const p = provider(), connection = deferred<DoubaoSession>();
    const onPartial = vi.fn(), onAttempt = vi.fn();
    const create = vi.fn((_sink?: (text: string) => void) => connection.promise);
    const quiet = startQuietSession(create, undefined, { ...streamingOptions, onPartial, onAttempt });
    for (const frame of voiced) quiet.pushPcm(frame);
    expect(create).toHaveBeenCalledOnce();
    const result = finishing ? quiet.finish() : undefined;
    quiet.cancel(); quiet.cancel(); quiet.pushPcm(tone(40));
    await expect(result ?? quiet.finish()).resolves.toBe("");
    connection.resolve(p.session); await Promise.resolve();
    create.mock.calls[0]![0]!("late");
    expect(p.session.cancel).toHaveBeenCalledOnce(); expect(p.session.finish).not.toHaveBeenCalled();
    expect(p.received).toHaveLength(0); expect(onPartial).not.toHaveBeenCalled(); expect(onAttempt).not.toHaveBeenCalled();
  });

  it.each(["during capture", "on release"])("retries a rejected adaptive connection %s with every original sample", async phase => {
    const p = provider(), connection = deferred<DoubaoSession>();
    const attempts: QuietAttempt[] = [];
    const create = vi.fn().mockReturnValueOnce(connection.promise).mockResolvedValueOnce(p.session);
    const quiet = startQuietSession(create, undefined, { primary: "adaptive", streaming: true, onAttempt: a => attempts.push(a) });
    const early = phase === "during capture";
    const input = early ? [...voiced, tone(10, 53)] : [new Int16Array(4800), tone(10, 320)];
    for (const frame of input.slice(0, 2)) quiet.pushPcm(frame.slice());
    expect(create).toHaveBeenCalledTimes(early ? 1 : 0);
    if (early) {
      connection.reject(new Error("fetch failed")); await Promise.resolve();
      quiet.pushPcm(input[2]!); expect(create).toHaveBeenCalledOnce();
    }
    const result = quiet.finish(); expect(quiet.finish()).toBe(result);
    expect(create).toHaveBeenCalledOnce();
    if (!early) connection.reject(new Error("fetch failed"));
    await expect(result).resolves.toBe(text);
    expect(create).toHaveBeenCalledTimes(2); expect(p.session.finish).toHaveBeenCalledOnce();
    expect(flatten(p.received)).toEqual(flatten(renderQuietAudio(input, "adaptive", false).frames));
    expect(attempts.map(a => [a.processing, a.outcome])).toEqual([["adaptive", "network"], ["adaptive", "text"]]);
  });

  it("keeps the pending result cancelled when a provider finishes late", async () => {
    const p = provider(), final = deferred<string>(), onAttempt = vi.fn();
    vi.mocked(p.session.finish).mockReturnValue(final.promise);
    const quiet = startQuietSession(p.open, undefined, { ...streamingOptions, onAttempt });
    for (const frame of voiced) quiet.pushPcm(frame);
    const result = quiet.finish();
    await vi.waitFor(() => expect(p.session.finish).toHaveBeenCalledOnce());
    quiet.cancel(); await expect(result).resolves.toBe("");
    final.resolve("late"); await Promise.resolve();
    expect(quiet.finish()).toBe(result); await expect(result).resolves.toBe("");
    expect(p.session.cancel).toHaveBeenCalledOnce(); expect(p.session.finish).toHaveBeenCalledOnce();
    expect(onAttempt).not.toHaveBeenCalled();
  });

  it("lets an unresolved adaptive connection use the remaining budget without a concurrent retry", async () => {
    vi.useFakeTimers();
    try {
      const p = provider(), connection = deferred<DoubaoSession>();
      const create = vi.fn(() => connection.promise);
      const quiet = startQuietSession(create, undefined, { primary: "adaptive", streaming: true });
      for (const frame of tail) quiet.pushPcm(frame);
      const result = quiet.finish();
      await vi.advanceTimersByTimeAsync(21000);
      connection.resolve(p.session); await expect(result).resolves.toBe(text);
      expect(create).toHaveBeenCalledOnce(); expect(p.session.finish).toHaveBeenCalledOnce();
      expect(flatten(p.received)).toEqual(flatten(renderQuietAudio(tail, "adaptive", true).frames));
    } finally { vi.useRealTimers(); }
  });

  it("respects a hard adaptive deadline and cancels the late provider without replay", async () => {
    vi.useFakeTimers();
    try {
      const p = provider(), connection = deferred<DoubaoSession>();
      const create = vi.fn(() => connection.promise);
      const quiet = startQuietSession(create, undefined, { primary: "adaptive", streaming: true, deadlineAt: () => Date.now() + 100 });
      for (const frame of tail) quiet.pushPcm(frame);
      const result = expect(quiet.finish()).rejects.toMatchObject({ name: "TimeoutError" });
      await vi.advanceTimersByTimeAsync(101); await result;
      connection.resolve(p.session); await Promise.resolve();
      expect(create).toHaveBeenCalledOnce(); expect(p.session.cancel).toHaveBeenCalledOnce();
      expect(p.session.finish).not.toHaveBeenCalled(); expect(p.received).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it("does not send PCM to a recovery connection that resolves after cancel", async () => {
    const p = provider(), connection = deferred<DoubaoSession>();
    const create = vi.fn().mockRejectedValueOnce(new Error("fetch failed")).mockReturnValueOnce(connection.promise);
    const quiet = startQuietSession(create, undefined, { primary: "adaptive", streaming: true });
    for (const frame of voiced) quiet.pushPcm(frame);
    const result = quiet.finish();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    quiet.cancel(); await expect(result).resolves.toBe("");
    connection.resolve(p.session); await Promise.resolve();
    expect(p.session.cancel).toHaveBeenCalledOnce(); expect(p.session.finish).not.toHaveBeenCalled();
    expect(p.received).toHaveLength(0);
  });
});
