import { describe, expect, it, vi } from "vitest";
import { AudioLevelMeter, QuietAudioProcessor, enhanceQuietAudio, quietWaitBudgetMs, renderQuietAudio, resolvePhoneQuietProfile, startQuietSession, type QuietAttempt, type QuietProcessing } from "./quiet-audio";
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

describe("phone quiet profiles", () => {
  it("defaults to 0 dB fixed high-pass and validates settings without coercion or clamping", () => {
    const defaultProfile = { comparisonPreset: "optimized", processing: "highpass-fixed", fixedGainDb: 0 };
    expect(resolvePhoneQuietProfile(undefined, "highpass-gain")).toEqual(defaultProfile);
    for (const fixedGainDb of [-0.1, 30.1, NaN, Infinity, "6", null]) {
      expect(resolvePhoneQuietProfile({ comparisonPreset: "unknown", processing: "gain", fixedGainDb }, "raw")).toEqual(defaultProfile);
    }
    for (const fixedGainDb of [0, 4.5, 30]) {
      expect(resolvePhoneQuietProfile({ fixedGainDb }, "raw")).toEqual({ ...defaultProfile, fixedGainDb });
    }
    for (const processing of ["raw", "highpass", "highpass-gain"]) {
      expect(resolvePhoneQuietProfile({ processing, fixedGainDb: 12 }, "gain")).toEqual({ comparisonPreset: "optimized", processing });
    }
    for (const comparisonPreset of ["legacy", "effects-off"]) {
      expect(resolvePhoneQuietProfile({ comparisonPreset, processing: "raw", fixedGainDb: 12 }, "gain")).toEqual({ comparisonPreset, processing: "gain" });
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
