import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DiagnosisPhoneStageMetrics, DiagnosisRecord } from "../../../shared/recognition-diagnostics";
import { DiagnosisPhonePanel } from "./DiagnosisPhonePanel";

const levels = { peak: 0.75, rms: 0.4, gainDb: 0, clippedSamples: 0 };
const metrics: DiagnosisPhoneStageMetrics = { ...levels, sampleRate: 16000, sampleCount: 16000, spectralCentroidHz: 1234, energyAbove4kRatio: 0.13 };
const record: DiagnosisRecord = {
  id: "record", schemaVersion: 1, createdAt: "2026-11-20T01:00:00Z", source: "phone", durationMs: 1000,
  sampleRate: 16000, bitsPerSample: 16, channels: 1, sampleCount: 16000, totalBytes: 50000,
  settings: { quietMode: false, echoCancellation: false, processing: "raw", provider: "local", model: "test" },
  capture: { contextSampleRate: 16000, frameCount: 50, requested: { echoCancellation: false } },
  levels: { raw: levels, gain: levels, "highpass-gain": levels }, transcripts: {}, expectedText: "",
};
function show(value: DiagnosisRecord, canLoad = true) {
  return renderToStaticMarkup(<DiagnosisPhonePanel record={value} stageAudio={{}} reference={null} blocked={false}
    showPlayers canLoad={canLoad} busy="" onLoad={vi.fn()} onImport={vi.fn()} onClear={vi.fn()} onPlay={vi.fn()} onPlaybackError={vi.fn()} />);
}

describe("S1 phone diagnosis UI", () => {
  it("offers playback only for measured stages and explains the baseline capture limitations", () => {
    const html = show({ ...record, phone: { stages: { stage2: metrics, stage3: metrics } } });
    expect(html).toContain("AudioWorklet 的输入");
    expect(html).toContain("采样率为本次 AudioContext 采样率");
    expect(html).toContain("当前仅对完整校验通过的采集");
    expect(html).toContain("未加入重排和补洞");
    expect(html).not.toContain("加载 stage1 回听");
    expect(html).toContain("加载 stage2 回听");
    expect(html).toContain("加载 stage3 回听");
    expect(html).not.toContain("加载 stage5 回听");
    expect(html).toContain("尚无诊断识别输入");
    expect(html).toContain("<dd>1234 Hz</dd>");
    expect(html).toContain("<dd>13.00%</dd>");
  });

  it("loads the last explicit ASR test input only when present in stage metadata", () => {
    const html = show({ ...record, phone: { stages: { stage5: metrics } } });
    expect(html).toContain("加载 stage5 回听");
    expect(html).toContain("不是之前普通听写的 ASR 输入");
    expect(html).not.toContain("尚无诊断识别输入");
  });

  it("renders typed telemetry, preserving false and zero but not replacing missing values", () => {
    const html = show({ ...record, phone: { stages: {}, telemetry: {
      droppedFrames: 0, gapCount: 2, totalGapMs: 18, jitterP95Ms: 12.3,
      trackSettings: { echoCancellation: true, autoGainControl: false, sampleRate: 48000 },
      device: { model: "荣耀90 Pro", androidVersion: "15" },
    } } });
    expect(html).toContain("请求：关闭 · 实际报告：开启");
    expect(html).toContain("<dt>自动增益 AGC</dt><dd>请求：未记录 · 实际报告：关闭</dd>");
    expect(html).toContain("<dt>媒体轨道采样率</dt><dd>48000 Hz</dd>");
    expect(html).toContain("<dt>AudioContext 采样率</dt><dd>16000 Hz</dd>");
    expect(html).toContain("<dt>帧数</dt><dd>50</dd>");
    expect(html).toContain("<dt>丢帧数</dt><dd>0</dd>");
    expect(html).toContain("<dt>丢帧间隙总时长</dt><dd>18.0 ms</dd>");
    expect(html).toContain("<dt>到达抖动 p95</dt><dd>12.3 ms</dd>");
    expect(html).toContain("<dt>WebSocket 断开次数</dt><dd>未记录</dd>");
    expect(html).toContain("荣耀90 Pro");
  });

  it("keeps legacy records readable and makes reference privacy and bridge availability explicit", () => {
    const html = show(record, false);
    expect(html).toContain("旧记录仍可在下方回听和识别");
    expect(html).toContain("离开页面即清除，不上传、不写入记录，也不随导出");
    expect(html).toContain('type="file"');
    const unavailable = show({ ...record, phone: { stages: { stage3: metrics } } }, false);
    expect(unavailable).toContain("当前应用未提供分段 WAV 接口");
    expect(unavailable).toMatch(/<button[^>]*disabled[^>]*>加载 stage3 回听/);
  });
});

it("renders adaptive replay without preset controls or an empty historical label", () => {
  const html = show({ ...record, settings: { ...record.settings, quietMode: true, processing: "adaptive" }, phone: { stages: { stage4: metrics } } });
  expect(html).toContain("电脑自适应处理回放"); expect(html).toContain("在电脑本地复现听写处理结果");
  expect(html).not.toMatch(/历史采集预设|type="radio"|type="number"|<select|手动参数/);
});
it.each([["legacy", "A"], ["effects-off", "B"], ["optimized", "C"]] as const)("retains historical label %s", (comparisonPreset, label) => {
  expect(show({ ...record, settings: { ...record.settings, comparisonPreset } })).toContain(`历史采集预设</dt><dd>${label}</dd>`);
});
