import { describe, expect, it } from "vitest";
import { dictationPercentile, dictationTotalMs, isDictationTiming, isRecordedDuration, recentDictationTimings, summarizeDictationTimings, type DictationTiming, type DictationTimingHistoryEntry } from "./dictation-timing";

const timing = (patch: Partial<DictationTiming> = {}): DictationTiming => ({
  source: "desktop", provider: "seed-asr", quietMode: false, processing: "raw", mode: "streaming",
  recognitionMs: 100, totalAfterStopMs: 140, outcome: "success", ...patch,
});
const entry = (id: number, patch: Partial<DictationTiming> = {}): DictationTimingHistoryEntry => ({ id: String(id), at: id, timing: timing(patch) });
const summarize = (entries: DictationTimingHistoryEntry[]) => summarizeDictationTimings(recentDictationTimings(entries));

describe("dictation timing contract and persisted values", () => {
  it("preserves an actual zero but never coerces malformed durations", () => {
    expect(isRecordedDuration(0)).toBe(true);
    for (const value of [undefined, null, "0", -1, NaN, Infinity, -Infinity, Number.MAX_VALUE]) expect(isRecordedDuration(value)).toBe(false);
    expect(isDictationTiming(timing())).toBe(true);
    expect(isDictationTiming(timing({ source: "retry", mode: "buffered", outcome: "empty" }))).toBe(true);
  });
  it("rejects invalid required fields and leaves absent optional stages absent", () => {
    for (const value of [null, [], {}, timing({ recognitionMs: NaN }), timing({ totalAfterStopMs: -1 }),
      { ...timing(), source: "file" }, { ...timing(), quietMode: "false" }, { ...timing(), processing: null },
      { ...timing(), mode: "unknown" }, { ...timing(), provider: " " }, { ...timing(), outcome: "unknown" }]) expect(isDictationTiming(value)).toBe(false);
    expect(timing().polishMs).toBeUndefined();
  });
  it("ignores legacy history, malformed timing, file imports and bad timestamps", () => {
    const history: DictationTimingHistoryEntry[] = [
      { id: "legacy", at: 10 }, { id: "import", at: 11, source: "file", timing: timing() },
      entry(3), { ...entry(4), timing: {} as DictationTiming }, entry(5, { recognitionMs: Infinity }),
      { ...entry(6), at: NaN }, { ...entry(7), at: -1 },
    ];
    expect(recentDictationTimings(history).map(item => item.id)).toEqual(["3"]);
    expect(recentDictationTimings([{ id: "legacy", at: 1 }])).toEqual([]);
  });
  it("takes the newest 30 measured entries without mutating input", () => {
    const history = Array.from({ length: 35 }, (_, index) => entry(index));
    const ids = history.map(item => item.id);
    const recent = recentDictationTimings(history);
    expect(recent).toHaveLength(30);
    expect(recent[0]?.id).toBe("34");
    expect(recent.at(-1)?.id).toBe("5");
    expect(history.map(item => item.id)).toEqual(ids);
    expect(recentDictationTimings(history, 2).map(item => item.id)).toEqual(["34", "33"]);
    for (const limit of [0, -1, NaN, Infinity]) expect(recentDictationTimings(history, limit)).toEqual([]);
    expect(recentDictationTimings(history, 100)).toHaveLength(30);
  });
});

describe("stop-to-completion totals", () => {
  it("adds the phone interval exactly once without adding its breakdowns", () => {
    expect(dictationTotalMs(timing({ source: "phone", phoneStopToDesktopMs: 300, phoneDrainMs: 100, phoneDeliveryMs: 200, captureDrainMs: 20, audioTailMs: 50, finalResponseMs: 50, totalAfterStopMs: 700 }))).toBe(1000);
    expect(dictationTotalMs(timing({ phoneStopToDesktopMs: 300, captureDrainMs: 20, totalAfterStopMs: 700 }))).toBe(700);
  });
  it("leaves mobile total unknown for a missing/bad interval", () => {
    for (const value of [undefined, -1, NaN, Infinity]) expect(dictationTotalMs(timing({ source: "phone", phoneStopToDesktopMs: value, phoneDrainMs: 100, phoneDeliveryMs: 200 }))).toBeUndefined();
    expect(dictationTotalMs(timing({ source: "phone", phoneStopToDesktopMs: 0, totalAfterStopMs: 0 }))).toBe(0);
    expect(dictationTotalMs(timing({ source: "phone", phoneStopToDesktopMs: Number.MAX_SAFE_INTEGER }))).toBeUndefined();
    expect(dictationTotalMs(timing({ totalAfterStopMs: -1 }))).toBeUndefined();
  });
});

describe("recent successful timing groups", () => {
  it("separates source, quiet/normal, provider and streaming/buffered", () => {
    const groups = summarize([entry(1), entry(2, { totalAfterStopMs: 240 }), entry(3, { quietMode: true }), entry(4, { source: "phone", phoneStopToDesktopMs: 200 }), entry(5, { provider: "doubao" }), entry(6, { mode: "buffered" })]);
    expect(groups).toHaveLength(5);
    expect(groups.find(group => group.source === "desktop" && !group.quietMode && group.provider === "seed-asr" && group.mode === "streaming")).toMatchObject({ count: 2, totalCount: 2, p50Ms: 140, p95Ms: 240 });
    expect(groups.find(group => group.source === "phone")).toMatchObject({ count: 1, totalCount: 1, p50Ms: 340, p95Ms: 340 });
  });
  it("excludes retry, empty/error and failed history even with success timing", () => {
    const records = recentDictationTimings([entry(1), entry(2, { source: "retry" }), entry(3, { outcome: "empty" }), entry(4, { outcome: "error" }), { ...entry(5), status: "failed" }, { ...entry(6), failed: "previous failure" }]);
    expect(records).toHaveLength(6);
    expect(summarizeDictationTimings(records)).toHaveLength(1);
    expect(summarizeDictationTimings(records)[0]?.count).toBe(1);
  });
  it("distinguishes success count from complete mobile total samples", () => {
    expect(summarize([entry(1, { source: "phone" }), entry(2, { source: "phone", phoneStopToDesktopMs: 20 })])[0]).toMatchObject({ count: 2, totalCount: 1, p50Ms: 160, p95Ms: 160 });
    expect(summarize([entry(1, { source: "phone" })])[0]).toMatchObject({ count: 1, totalCount: 0, p50Ms: undefined, p95Ms: undefined });
  });
  it("supports no samples, a single sample and true zero", () => {
    expect(summarize([])).toEqual([]);
    expect(summarize([entry(1, { totalAfterStopMs: 0 })])[0]).toMatchObject({ count: 1, totalCount: 1, p50Ms: 0, p95Ms: 0 });
    expect(summarize([entry(1)])[0]).toMatchObject({ count: 1, p50Ms: 140, p95Ms: 140 });
  });
  it("uses nearest-rank p50/p95 on finite values without mutating input", () => {
    const values = [20, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, NaN, -1, Infinity];
    expect(dictationPercentile(values, 0.5)).toBe(10);
    expect(dictationPercentile(values, 0.95)).toBe(19);
    expect(values[0]).toBe(20);
    expect(dictationPercentile([], 0.5)).toBeUndefined();
    for (const percentile of [-1, 2, NaN, Infinity]) expect(dictationPercentile(values, percentile)).toBeUndefined();
  });
});
