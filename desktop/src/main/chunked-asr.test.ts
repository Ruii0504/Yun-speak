import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";
import type { DoubaoSession } from "./doubao";
import { setImmediate } from "node:timers/promises";
vi.mock("./asr", () => ({ startOpenAiAsrSession: vi.fn() }));
import { startOpenAiAsrSession } from "./asr";
import { CHUNKED_ASR_DEFAULTS, createChunkedOpenAiSessionFactory, startChunkedOpenAiSession, type ChunkedAsrOptions } from "./chunked-asr";

const settings = { asrBaseUrl: "http://localhost:8080/v1", asrApiKey: "", asrModel: "audio", language: "auto" } as Settings;
const fast: ChunkedAsrOptions = { minSegmentMs: 200, silenceMs: 60, minSpeechMs: 40, requestTimeoutMs: 1000 };
function audio(ms: number, value = 1000): Int16Array { return new Int16Array(Math.round(ms * 16)).fill(value); }
function concat(...pieces: Int16Array[]): Int16Array {
  const out = new Int16Array(pieces.reduce((n, p) => n + p.length, 0));
  let offset = 0; for (const p of pieces) { out.set(p, offset); offset += p.length; } return out;
}
const closed = (): Int16Array => concat(audio(200), audio(60, 0));
async function flush(): Promise<void> { for (let i = 0; i < 24; i++) await Promise.resolve(); }

function harness(texts?: string[], options: ChunkedAsrOptions = fast) {
  const attempts: Array<{
    frames: Int16Array[];
    session: DoubaoSession;
    resolve: (text: string) => void;
    reject: (error: unknown) => void;
  }> = [];
  const createSession = vi.fn((_settings: Settings): DoubaoSession => {
    const frames: Int16Array[] = [];
    let resolve!: (text: string) => void;
    let reject!: (error: unknown) => void;
    const deferred = new Promise<string>((yes, no) => { resolve = yes; reject = no; });
    const index = attempts.length;
    const session = {
      pushPcm: vi.fn((frame: Int16Array) => { frames.push(new Int16Array(frame)); }),
      finish: vi.fn(() => texts ? Promise.resolve(texts[index] ?? "extra request") : deferred),
      cancel: vi.fn(), // Deliberately ignores abort: the wrapper must still settle promptly.
    } satisfies DoubaoSession;
    attempts.push({ frames, session, resolve, reject });
    return session;
  });
  const start = createChunkedOpenAiSessionFactory(createSession, options);
  return { attempts, createSession, start, pcm: (i: number): Int16Array => concat(...attempts[i]!.frames) };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.mocked(startOpenAiAsrSession).mockReset(); });

describe("chunked multipart ASR segmentation", () => {
  it("defaults to >=6s and waits for the complete 600ms silence, independent of input frames", async () => {
    const h = harness(["done"], {}); const partial = vi.fn(); const session = h.start(settings, partial);
    session.pushPcm(audio(6000)); session.pushPcm(audio(599, 0));
    await flush(); expect(h.attempts).toHaveLength(0);
    session.pushPcm(audio(1, 0)); await flush();
    expect(h.attempts).toHaveLength(1); expect(h.pcm(0).length).toBe(6600 * 16);
    expect(partial).toHaveBeenLastCalledWith("done");
    expect(await session.finish()).toBe("done"); expect(h.attempts).toHaveLength(1);
  });
  it("never hard-cuts continuous speech even far beyond the minimum duration", async () => {
    const h = harness(["one utterance"], {}); const session = h.start(settings);
    session.pushPcm(audio(20_000)); await flush(); expect(h.attempts).toHaveLength(0);
    expect(await session.finish()).toBe("one utterance");
    expect(h.attempts).toHaveLength(1); expect(h.pcm(0).length).toBe(20_000 * 16);
  });
  it("keeps short recording as one upload even with a 600ms pause", async () => {
    const h = harness(["short"], {}); const session = h.start(settings);
    session.pushPcm(audio(200)); session.pushPcm(audio(1000, 0));
    await flush(); expect(h.attempts).toHaveLength(0);
    expect(await session.finish()).toBe("short"); expect(h.attempts).toHaveLength(1);
    expect(h.pcm(0).length).toBe(1200 * 16);
  });
  it("retains queued audio but permits just one active recognition, with ordered cumulative partials", async () => {
    const h = harness(); const partial = vi.fn(); const session = h.start(settings, partial);
    const original = concat(closed(), closed(), audio(100, 1300));
    session.pushPcm(original); await flush(); expect(h.attempts).toHaveLength(1);
    expect(partial).not.toHaveBeenCalled();
    const finished = session.finish(); expect(session.finish()).toBe(finished);
    h.attempts[0]!.resolve("first"); await flush(); expect(h.attempts).toHaveLength(2);
    expect(partial.mock.calls).toEqual([["first"]]);
    h.attempts[1]!.resolve("second"); await flush(); expect(h.attempts).toHaveLength(3);
    expect(partial.mock.calls).toEqual([["first"], ["first second"]]);
    h.attempts[2]!.resolve("third"); expect(await finished).toBe("first second third");
    expect(concat(h.pcm(0), h.pcm(1), h.pcm(2))).toEqual(original);
    for (const attempt of h.attempts) expect(attempt.session.finish).toHaveBeenCalledTimes(1);
  });
  it("finish uploads only the unsubmitted tail and never repeats already completed PCM", async () => {
    const h = harness(["甲", "乙", "丙"]); const session = h.start(settings);
    const first = closed(); const second = closed(); const tail = audio(90, 1400);
    session.pushPcm(first); await flush(); session.pushPcm(second); await flush();
    expect(h.attempts).toHaveLength(2); session.pushPcm(tail);
    expect(await session.finish()).toBe("甲乙丙"); expect(h.attempts).toHaveLength(3);
    expect(h.pcm(0)).toEqual(first); expect(h.pcm(1)).toEqual(second); expect(h.pcm(2)).toEqual(tail);
    expect(await session.finish()).toBe("甲乙丙"); expect(h.attempts).toHaveLength(3);
  });
  it("produces the same sample ranges for arbitrarily partitioned incoming PCM", async () => {
    const original = concat(closed(), closed(), audio(100, 1200));
    const whole = harness(["one", "two", "three"]); const split = harness(["one", "two", "three"]);
    const a = whole.start(settings); a.pushPcm(original);
    const b = split.start(settings); const sizes = [1, 317, 7, 1001, 53]; let offset = 0; let n = 0;
    while (offset < original.length) {
      const count = sizes[n++ % sizes.length]!; b.pushPcm(original.subarray(offset, offset + count)); offset += count;
    }
    expect(await a.finish()).toBe("one two three"); expect(await b.finish()).toBe("one two three");
    expect(whole.attempts).toHaveLength(3); expect(split.attempts).toHaveLength(3);
    for (let i = 0; i < 3; i++) expect(split.pcm(i)).toEqual(whole.pcm(i));
    expect(concat(split.pcm(0), split.pcm(1), split.pcm(2))).toEqual(original);
  });
  it("owns input snapshots and ignores empty frames and frames arriving after finish", async () => {
    const h = harness(["stable"]); const session = h.start(settings); const frame = audio(100, 1300);
    session.pushPcm(new Int16Array()); session.pushPcm(frame); frame.fill(0);
    const finished = session.finish(); session.pushPcm(audio(100));
    expect(await finished).toBe("stable"); expect(h.pcm(0)).toEqual(audio(100, 1300));
    expect(h.attempts).toHaveLength(1);
  });
  it("accounts for a voiced final analysis window shorter than 20ms", async () => {
    const h = harness(["short tail"], { ...fast, minSpeechMs: 30 }); const session = h.start(settings);
    session.pushPcm(audio(35)); expect(await session.finish()).toBe("short tail");
    expect(h.pcm(0)).toHaveLength(35 * 16);
  });
  it.each([
    ["你好。", "世界", "你好。世界"], ["こんにちは", "世界", "こんにちは世界"],
    ["안녕", "하세요", "안녕하세요"], ["Hello,", "world.", "Hello, world."],
    ["Hello", "世界", "Hello世界"], ["你好", "world", "你好world"],
    ["again", "again", "again again"],
  ])("joins completed text without inventing or deduplicating speech: %s + %s", async (first, second, expected) => {
    const h = harness([first, second]); const session = h.start(settings);
    session.pushPcm(closed()); session.pushPcm(audio(100));
    expect(await session.finish()).toBe(expected); expect(h.attempts).toHaveLength(2);
  });
  it("does not upload pure silence or low-level background as a short recording", async () => {
    const h = harness(["hallucination"], {}); const session = h.start(settings);
    session.pushPcm(audio(7000, 0)); session.pushPcm(audio(1000, 10));
    expect(await session.finish()).toBe(""); expect(h.attempts).toHaveLength(0);
  });
  it("drops a pure-silence tail without asking the model to invent another sentence", async () => {
    const h = harness(["spoken", "hallucination"]); const session = h.start(settings);
    session.pushPcm(closed()); await flush(); session.pushPcm(audio(10_000, 0));
    expect(await session.finish()).toBe("spoken"); expect(h.attempts).toHaveLength(1);
  });
  it("an isolated high-peak click in the tail is not sufficient speech evidence", async () => {
    const h = harness(["spoken", "hallucination"]); const session = h.start(settings);
    session.pushPcm(closed()); await flush();
    const tail = audio(500, 0); tail[100] = 4000; session.pushPcm(tail);
    expect(await session.finish()).toBe("spoken"); expect(h.attempts).toHaveLength(1);
  });
});

describe("chunked ASR failure and cancellation ownership", () => {
  it("parks failed/queued work and falls back once using every original sample, including later audio", async () => {
    const h = harness(); const partial = vi.fn(); const session = h.start(settings, partial);
    const initial = concat(closed(), closed(), closed()); session.pushPcm(initial);
    await flush(); h.attempts[0]!.resolve("prefix"); await flush();
    h.attempts[1]!.reject(new Error("segment service failed")); await flush(); await setImmediate();
    expect(h.attempts).toHaveLength(2); expect(h.attempts[1]!.session.cancel).toHaveBeenCalledTimes(1);
    const later = audio(100, 1700); session.pushPcm(later); await flush(); expect(h.attempts).toHaveLength(2);
    const finished = session.finish(); await flush(); expect(h.attempts).toHaveLength(3);
    expect(h.pcm(2)).toEqual(concat(initial, later));
    h.attempts[2]!.resolve("complete replacement");
    expect(await finished).toBe("complete replacement"); expect(partial.mock.calls).toEqual([["prefix"]]);
    expect(session.finish()).toBe(finished); expect(h.attempts).toHaveLength(3);
  });
  it("treats an empty voiced response as a failure rather than silently dropping dictated words", async () => {
    const h = harness(["", "full speech"]); const session = h.start(settings);
    const original = concat(closed(), audio(100)); session.pushPcm(original);
    expect(await session.finish()).toBe("full speech"); expect(h.attempts).toHaveLength(2);
    expect(h.pcm(1)).toEqual(original);
  });
  it.each(["factory", "push", "finish"])("owns a synchronous %s exception and uses the original adapter for fallback", async (where) => {
    let calls = 0; const fullFrames: Int16Array[] = [];
    const factory = vi.fn((): DoubaoSession => {
      const first = calls++ === 0;
      if (first && where === "factory") throw new Error("factory failure");
      return {
        pushPcm: (pcm) => { if (first && where === "push") throw new Error("push failure"); if (!first) fullFrames.push(new Int16Array(pcm)); },
        finish: () => { if (first && where === "finish") throw new Error("finish failure"); return Promise.resolve("full"); },
        cancel: vi.fn(),
      };
    });
    const session = createChunkedOpenAiSessionFactory(factory, fast)(settings); const original = closed();
    session.pushPcm(original); await flush(); expect(await session.finish()).toBe("full");
    expect(factory).toHaveBeenCalledTimes(2); expect(concat(...fullFrames)).toEqual(original);
  });
  it("rejects a failed full fallback, preserves finish identity, and does not start a third attempt", async () => {
    const h = harness(); const session = h.start(settings); session.pushPcm(closed()); await flush();
    h.attempts[0]!.reject(new Error("segment failed")); await flush();
    const finished = session.finish(); const check = expect(finished).rejects.toThrow("full failed"); await flush();
    h.attempts[1]!.reject(new Error("full failed")); await check;
    expect(session.finish()).toBe(finished); expect(h.attempts).toHaveLength(2);
  });
  it("cancel before finish releases queued audio and never starts a model request", async () => {
    const h = harness(); const session = h.start(settings); session.pushPcm(audio(100));
    session.cancel(); session.cancel(); session.pushPcm(closed());
    const result = session.finish(); expect(session.finish()).toBe(result);
    expect(await result).toBe(""); expect(h.attempts).toHaveLength(0);
  });
  it("cancel aborts the active segment once, discards queued/tail audio, and owns late rejection", async () => {
    const h = harness(); const partial = vi.fn(); const session = h.start(settings, partial);
    session.pushPcm(concat(closed(), closed(), audio(100))); await flush();
    const finished = session.finish(); session.cancel(); session.cancel();
    expect(await finished).toBe(""); expect(h.attempts).toHaveLength(1);
    expect(h.attempts[0]!.session.cancel).toHaveBeenCalledTimes(1);
    h.attempts[0]!.reject(new Error("late cancelled rejection")); await flush(); await setImmediate();
    expect(partial).not.toHaveBeenCalled(); expect(h.attempts).toHaveLength(1);
    expect(session.finish()).toBe(finished);
  });
  it("cancel also aborts the full fallback and resolves finish with no text", async () => {
    const h = harness(); const session = h.start(settings); session.pushPcm(closed()); await flush();
    h.attempts[0]!.reject(new Error("segment failed")); await flush();
    const finished = session.finish(); await flush(); expect(h.attempts).toHaveLength(2);
    session.cancel(); expect(await finished).toBe("");
    expect(h.attempts[1]!.session.cancel).toHaveBeenCalledTimes(1);
    h.attempts[1]!.resolve("late full speech"); await flush(); expect(h.attempts).toHaveLength(2);
  });
  it.each([false, true])("subtitle observer failure cannot trigger duplicate recognition (async=%s)", async (asyncFailure) => {
    const h = harness(["done"]);
    const observer = vi.fn(() => { if (asyncFailure) return Promise.reject(new Error("observer")); throw new Error("observer"); });
    const session = h.start(settings, observer); session.pushPcm(closed());
    expect(await session.finish()).toBe("done"); await setImmediate();
    expect(observer).toHaveBeenCalledTimes(1); expect(h.attempts).toHaveLength(1);
  });
  it("bounds a stalled background request, cancels it, then performs the full fallback only at finish", async () => {
    vi.useFakeTimers(); const h = harness(undefined, { ...fast, requestTimeoutMs: 100 }); const session = h.start(settings);
    const original = closed(); session.pushPcm(original); await vi.advanceTimersByTimeAsync(100);
    expect(h.attempts).toHaveLength(1); expect(h.attempts[0]!.session.cancel).toHaveBeenCalledTimes(1);
    const finished = session.finish(); await flush(); expect(h.attempts).toHaveLength(2);
    expect(h.pcm(1)).toEqual(original); h.attempts[1]!.resolve("full");
    expect(await finished).toBe("full"); expect(vi.getTimerCount()).toBe(0);
  });
  it("bounds the fallback too and owns a late rejection even if the caller stops waiting", async () => {
    vi.useFakeTimers(); const h = harness(undefined, { ...fast, requestTimeoutMs: 100 }); const session = h.start(settings);
    session.pushPcm(closed()); await flush(); h.attempts[0]!.reject(new Error("first failed")); await flush();
    const finished = session.finish(); const check = expect(finished).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(100); await check;
    expect(h.attempts).toHaveLength(2); expect(h.attempts[1]!.session.cancel).toHaveBeenCalledTimes(1);
    h.attempts[1]!.reject(new Error("late full failure")); await flush();
    expect(vi.getTimerCount()).toBe(0); expect(session.finish()).toBe(finished);
  });
  it("cancel during recording owns a pending rejection even when finish has not been called", async () => {
    const h = harness(); const partial = vi.fn(); const session = h.start(settings, partial);
    session.pushPcm(concat(closed(), closed())); await flush();
    session.cancel(); h.attempts[0]!.reject(new Error("cancelled recording"));
    await flush(); await setImmediate();
    expect(h.attempts).toHaveLength(1); expect(h.attempts[0]!.session.cancel).toHaveBeenCalledTimes(1);
    expect(partial).not.toHaveBeenCalled(); expect(await session.finish()).toBe("");
  });
  it("owns a full fallback rejection before the caller eventually awaits finish", async () => {
    const h = harness(); const session = h.start(settings); session.pushPcm(closed()); await flush();
    h.attempts[0]!.reject(new Error("segment failed")); await flush();
    const finished = session.finish(); await flush();
    h.attempts[1]!.reject(new Error("fallback failed while caller detached"));
    await flush(); await setImmediate();
    await expect(finished).rejects.toThrow("fallback failed while caller detached");
    expect(h.attempts).toHaveLength(2); expect(session.finish()).toBe(finished);
  });
  it("uses stable settings for queued segments even if the caller edits its draft", async () => {
    const h = harness(["one", "two"]); const draft = { ...settings }; const session = h.start(draft);
    session.pushPcm(closed()); draft.asrModel = "changed"; session.pushPcm(audio(100));
    expect(await session.finish()).toBe("one two");
    expect(h.createSession.mock.calls.map(([s]) => s.asrModel)).toEqual(["audio", "audio"]);
  });
  it("the production entry point delegates to the existing full-WAV adapter", async () => {
    const h = harness(["native adapter"], {});
    vi.mocked(startOpenAiAsrSession).mockImplementation(h.createSession);
    const session = startChunkedOpenAiSession(settings); session.pushPcm(audio(100));
    expect(await session.finish()).toBe("native adapter");
    expect(startOpenAiAsrSession).toHaveBeenCalledTimes(1);
    expect(h.pcm(0)).toEqual(audio(100));
  });
  it("rejects invalid scheduling/energy bounds", () => {
    expect(CHUNKED_ASR_DEFAULTS.minSegmentMs).toBe(6000); expect(CHUNKED_ASR_DEFAULTS.silenceMs).toBe(600);
    for (const options of [{ silenceMs: 0 }, { requestTimeoutMs: Infinity }, { minSegmentMs: -1 }, { speechPeak: 40000 }]) {
      expect(() => createChunkedOpenAiSessionFactory(vi.fn(), options)).toThrow();
    }
  });
});
