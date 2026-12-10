import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DictationTiming } from "../../../shared/dictation-timing";
import { recentDictationTimings } from "../../../shared/dictation-timing";
import { Diagnosis, DictationTimings } from "../pages/Diagnosis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DictationTimingRefresh, formatDictationMs } from "./dictationTiming";
import { diagnosisHistory } from "./diagnosisApi";

afterEach(() => vi.unstubAllGlobals());

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("dictation timing display", () => {
  it("shows missing/bad stages as unrecorded and preserves actual zero", () => {
    for (const value of [undefined, -1, NaN, Infinity]) expect(formatDictationMs(value)).toBe("未记录");
    expect(formatDictationMs(0)).toBe("0 ms");
    expect(formatDictationMs(125.4)).toBe("125 ms");
  });
});

describe("history timing refresh does not own diagnosis/audio operations", () => {
  it("does not read while hidden, capturing, recording or playing", async () => {
    const refresh = new DictationTimingRefresh();
    const load = vi.fn(async () => []);
    expect(await refresh.read(load, () => false)).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });
  it("deduplicates reads and discards data when audio/capture starts even if finished again", async () => {
    const refresh = new DictationTimingRefresh();
    const disk = deferred<string[]>();
    const reading = refresh.read(() => disk.promise, () => true);
    const duplicate = vi.fn(async () => ["duplicate"]);
    expect(await refresh.read(duplicate, () => true)).toBeUndefined();
    expect(duplicate).not.toHaveBeenCalled();
    refresh.invalidate();
    disk.resolve(["stale"]);
    expect(await reading).toBeUndefined();
    expect(await refresh.read(async () => ["fresh"], () => true)).toEqual(["fresh"]);
  });
  it("discards responses after leaving the page or becoming busy", async () => {
    const refresh = new DictationTimingRefresh();
    const disk = deferred<string[]>();
    let available = true;
    const reading = refresh.read(() => disk.promise, () => available);
    available = false;
    disk.resolve(["stale"]);
    expect(await reading).toBeUndefined();
  });
  it("suppresses stale failures, reports current errors and allows retry", async () => {
    const refresh = new DictationTimingRefresh();
    const disk = deferred<string[]>();
    const reading = refresh.read(() => disk.promise, () => true);
    refresh.invalidate();
    disk.reject(new Error("stale read"));
    expect(await reading).toBeUndefined();
    await expect(refresh.read(async () => { throw new Error("read failed"); }, () => true)).rejects.toThrow("read failed");
    expect(await refresh.read(async () => [], () => true)).toEqual([]);
  });
});

describe("lazy diagnosis history bridge", () => {
  it("imports Diagnosis in Node without window or an api.ts mock", () => {
    expect(typeof window).toBe("undefined");
    expect(typeof Diagnosis).toBe("function");
  });
  it("resolves the current bridge on each read and preserves the method receiver", async () => {
    const first = { history: vi.fn(function (this: unknown) { expect(this).toBe(first); return Promise.resolve([]); }) };
    const fallback = { history: vi.fn(async () => []) };
    vi.stubGlobal("window", { api: first, qingshuo: fallback });
    expect(first.history).not.toHaveBeenCalled();
    await expect(diagnosisHistory()).resolves.toEqual([]);
    expect(first.history).toHaveBeenCalledExactlyOnceWith();
    expect(fallback.history).not.toHaveBeenCalled();
    vi.stubGlobal("window", { api: { history: "unavailable" }, qingshuo: fallback });
    await expect(diagnosisHistory()).resolves.toEqual([]);
    expect(fallback.history).toHaveBeenCalledExactlyOnceWith();
    vi.stubGlobal("window", {});
    expect(() => diagnosisHistory()).toThrow("历史接口尚未就绪");
  });
});

describe("diagnosis timing section", () => {
  const timing: DictationTiming = {
    source: "phone", provider: "seed-asr", quietMode: true, processing: "raw", mode: "streaming",
    recognitionMs: 400, totalAfterStopMs: 700, phoneStopToDesktopMs: 300,
    phoneDrainMs: 100, phoneDeliveryMs: 200, outcome: "success",
  };
  it("renders phone total and measured stages without inventing absent stages", () => {
    const records = recentDictationTimings([{ id: "one", at: 1, timing }]);
    const html = renderToStaticMarkup(createElement(DictationTimings, { records, loaded: true, error: "" }));
    expect(html).toContain("手机可观测合计");
    expect(html).toContain("1,000 ms");
    expect(html).toContain("手机排空</dt><dd>100 ms");
    expect(html).toContain("手机排空后至发送调用</dt><dd>200 ms");
    expect(html).toContain("电脑排空</dt><dd>未记录");
    expect(html).toContain("最终回复</dt><dd>未记录");
    expect(html).toContain("1 / 1");
    expect(html).toContain("少样本");
    expect(html).toContain("桌面收到停止请求 → 音频校验收齐</dt><dd>300 ms");
    expect(html).toContain("不含手机按钮点击到桌面收到停止请求的首段");
    expect(html).toContain("并非严格的点击到输出耗时");
    expect(html).toContain("仅计发送前等待，不代表音频送达耗时");
    expect(html).toContain("成功记录数 / 分位数样本数不是成功率");
    expect(html).toContain("失败、空结果和重试不计入分位数");
    expect(html).toContain("p95 等于该组最大值");
    expect(html).not.toContain("手机提交到电脑");
    expect(html).not.toContain("手机停录到电脑收齐");
    expect(html).not.toContain("总计完整");
  });
  it("renders old-history empty state and a missing phone total with retry excluded", () => {
    const empty = renderToStaticMarkup(createElement(DictationTimings, { records: recentDictationTimings([{ id: "old", at: 1 }]), loaded: true, error: "" }));
    expect(empty).toContain("暂无带计时的听写历史");
    const records = recentDictationTimings([
      { id: "partial", at: 1, timing: { ...timing, phoneStopToDesktopMs: undefined } },
      { id: "retry", at: 2, timing: { ...timing, source: "retry" } },
    ]);
    const html = renderToStaticMarkup(createElement(DictationTimings, { records, loaded: true, error: "" }));
    expect(html).toContain("1 / 0");
    expect(html).toContain("手机可观测合计</dt><dd>未记录");
    expect(html).toContain("重试（不计统计）");
    expect(html).toContain("p95 可观测合计</th>");
  });
});
