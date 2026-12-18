import { exportToTimestampDirectory } from "./diagnosis-export";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";

import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { compareDiagnosisText, createRecognitionDiagnostics, DIAGNOSIS_RETENTION_HOLD_MS } from "./recognition-diagnostics";
import { DIAGNOSIS_LIMITS as LIMITS, DIAGNOSIS_LEGACY_PROCESSING as MODES } from "../shared/recognition-diagnostics";
import type { DiagnosisCaptureInput, DiagnosisRecord } from "../shared/recognition-diagnostics";
import { enhanceQuietAudio, renderQuietAudio, QuietAudioProcessor } from "./quiet-audio";

vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename), writeFile: vi.fn(actual.writeFile), open: vi.fn(actual.open) };
});

// 本文件走真实磁盘 IO（mkdtemp / 写 WAV / 递归删除），并发时可能超过默认 5 秒。
vi.setConfig({ testTimeout: 30_000 });

let workspace: string;
let root: string;
let diagnostics: ReturnType<typeof createRecognitionDiagnostics>;
const settings = { quietMode: true, echoCancellation: false, processing: "highpass-gain", provider: "openai", model: "whisper-1" };
const input = (frames = [Int16Array.of(0, 100, -100, 200, -200)]): DiagnosisCaptureInput => ({ frames, source: "phone", settings: { ...settings } });
const tone = (samples = 16000) => Int16Array.from({ length: samples }, (_, i) => Math.round(100 * Math.sin(2 * Math.PI * 1000 * i / 16000)));
const metadataPath = (id: string) => join(root, id, "metadata.json");
const success = (value = "你好") => ({ text: value, elapsedMs: 120, provider: "openai", model: "whisper-1" });

beforeEach(async () => {
  workspace = await fs.mkdtemp(join(tmpdir(), "recognition-diagnostics-"));
  root = join(workspace, "records");
  diagnostics = createRecognitionDiagnostics(root);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(workspace, { recursive: true, force: true });
});

function measure(wav: Buffer, gainDb: number) {
  let peak = 0, squares = 0, clippedSamples = 0;
  for (let i = 44; i < wav.length; i += 2) {
    const sample = wav.readInt16LE(i);
    peak = Math.max(peak, Math.abs(sample));
    squares += sample * sample;
    if (sample === -32768 || sample === 32767) clippedSamples++;
  }
  return { peak: peak / 32768, rms: Math.sqrt(squares / ((wav.length - 44) / 2)) / 32768, gainDb, clippedSamples };
}
async function diskBytes(record: DiagnosisRecord) {
  let bytes = 0;
  for (const name of await fs.readdir(join(root, record.id))) bytes += (await fs.stat(join(root, record.id, name))).size;
  return bytes;
}

describe("local recognition diagnostics", () => {
  it("exports into the exact new destination without changing or deleting source bytes", async () => {
    const record = await diagnostics.saveCapture(input());
    const source = join(root, record.id);
    const before = new Map<string, Buffer>();
    for (const name of await fs.readdir(source)) before.set(name, await fs.readFile(join(source, name)));
    const parent = join(workspace, 'export');
    await fs.mkdir(parent);
    const dest = join(parent, '20261208-120000');
    expect(await diagnostics.exportRecord(record.id, parent, dest)).toBe(dest);
    await expect(diagnostics.exportRecord(record.id, parent, dest)).rejects.toMatchObject({ code: 'EXPORT_EXISTS' });
    expect((await fs.readdir(source)).sort()).toEqual([...before.keys()].sort());
    for (const [name, data] of before) expect(await fs.readFile(join(source, name))).toEqual(data);
    expect(await diagnostics.get(record.id)).toMatchObject({ id: record.id });
    expect(await fs.readFile(join(dest, 'raw.wav'))).toEqual(before.get('raw.wav'));
    const second = await exportToTimestampDirectory(parent, next => diagnostics.exportRecord(record.id, parent, next), new Date(2026, 11, 8, 12, 0, 0));
    expect(second).toBe(dest + '-2');
  });

  it("constructs lazily without Electron, network or filesystem work", async () => {
    const fetcher = vi.fn(() => { throw new Error("must stay offline"); });
    vi.stubGlobal("fetch", fetcher);
    expect(await fs.readdir(workspace)).toEqual([]);
    expect(await diagnostics.list()).toEqual([]);
    await diagnostics.saveCapture(input());
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["phone", "desktop"] as const)("preserves %s raw PCM in standard little-endian WAVs and reports measured levels", async source => {
    const frames = [Int16Array.of(0, -32768, 32767), Int16Array.of(-1234, 1234, 16)];
    const originals = frames.map(frame => frame.slice());
    const record = await diagnostics.saveCapture({ ...input(frames), source });
    expect(record).toMatchObject({ schemaVersion: 1, source, sampleCount: 6, durationMs: 6 / 16,
      sampleRate: 16000, bitsPerSample: 16, channels: 1, settings: source === "desktop" ? { ...settings, processing: "adaptive" } : settings, transcripts: {}, expectedText: "" });
    expect(record.createdAt).toBe(new Date(record.createdAt).toISOString());
    for (const mode of MODES) {
      const audio = await diagnostics.readWav(record.id, mode);
      expect(audio.length).toBe(44 + 12);
      expect(audio.toString("ascii", 0, 4)).toBe("RIFF");
      expect(audio.readUInt32LE(4)).toBe(audio.length - 8);
      expect(audio.toString("ascii", 8, 16)).toBe("WAVEfmt ");
      expect(audio.readUInt32LE(16)).toBe(16);
      expect(audio.readUInt16LE(20)).toBe(1);
      expect(audio.readUInt16LE(22)).toBe(1);
      expect(audio.readUInt32LE(24)).toBe(16000);
      expect(audio.readUInt32LE(28)).toBe(32000);
      expect(audio.readUInt16LE(32)).toBe(2);
      expect(audio.readUInt16LE(34)).toBe(16);
      expect(audio.toString("ascii", 36, 40)).toBe("data");
      expect(audio.readUInt32LE(40)).toBe(12);
      const processed = enhanceQuietAudio(originals, mode);
      const samples = Array.from({ length: 6 }, (_, i) => audio.readInt16LE(44 + 2 * i));
      expect(samples).toEqual(processed.frames.flatMap(frame => Array.from(frame)));
      expect(record.levels[mode]).toEqual(measure(audio, processed.gainDb));
    }
    expect(record.levels.raw.clippedSamples).toBe(2);
    expect(record.levels.raw.peak).toBe(1);
    expect(frames).toEqual(originals);
    expect(record.totalBytes).toBe(await diskBytes(record));
    expect(await createRecognitionDiagnostics(root).get(record.id)).toEqual(record);
    expect((await diagnostics.list())[0]).toMatchObject({ id: record.id, levels: record.levels });
  });

  it("snapshots caller-owned frames/settings before asynchronous persistence", async () => {
    const request = input([Int16Array.of(123, -123)]);
    const pending = diagnostics.saveCapture(request);
    request.frames[0]!.fill(0);
    request.settings.model = "changed";
    const record = await pending;
    expect(record.settings.model).toBe("whisper-1");
    const audio = await diagnostics.readWav(record.id, "raw");
    expect(audio.readInt16LE(44)).toBe(123);
  });

  it("enhances quiet speech while retaining silence, lengths and original audio", async () => {
    const record = await diagnostics.saveCapture(input([tone(), new Int16Array(1600)]));
    expect(record.durationMs).toBe(1100);
    expect(record.levels.gain.rms).toBeGreaterThan(record.levels.raw.rms);
    expect(record.levels.gain.gainDb).toBeGreaterThan(0);
    for (const mode of MODES) expect((await diagnostics.readWav(record.id, mode)).length).toBe(44 + 17600 * 2);
    const silent = await diagnostics.saveCapture(input([new Int16Array(320)]));
    for (const mode of MODES) expect(silent.levels[mode]).toEqual({ peak: 0, rms: 0, gainDb: 0, clippedSamples: 0 });
  });

  it("stores only allowlisted recorder facts/settings/results and never provider exception secrets", async () => {
    const secrets = ["sk-test-secret", "endpoint-password", "nested-secret", "result-secret"];
    const request = { ...input(), settings: { ...settings, apiKey: secrets[0], baseUrl: `https://u:${secrets[1]}@example.com`,
      fullSettings: { token: secrets[2] } }, capture: { sampleRate: 16000, channels: 1, frameCount: 1,
      apiKey: secrets[0], endpoint: `https://u:${secrets[1]}@example.com`, nested: { token: secrets[2] } } };
    const record = await diagnostics.saveCapture(request);
    expect(record.settings).toEqual(settings);
    expect(record.capture).toEqual({ sampleRate: 16000, channels: 1, frameCount: 1 });
    const result = await diagnostics.updateTranscript(record.id, "raw", { error: `Authorization: Bearer ${secrets[0]} https://u:${secrets[1]}@example.com`,
      elapsedMs: 100, provider: "openai", model: "whisper-1", apiKey: secrets[3] } as Parameters<typeof diagnostics.updateTranscript>[2]);
    expect(result.transcripts.raw?.error).toBe("识别失败，请检查当前服务配置后重试。");
    await diagnostics.updateTranscript(record.id, "gain", { ...success(), apiKey: secrets[3] } as Parameters<typeof diagnostics.updateTranscript>[2]);
    const saved = await fs.readFile(metadataPath(record.id), "utf8");
    for (const secret of secrets) expect(saved).not.toContain(secret);
    expect(saved).not.toContain("baseUrl");
    expect(saved).not.toContain("apiKey");
    expect(saved).not.toContain("example.com");
  });

  it("preserves requested/actual AEC facts and timing while excluding nested identifiers and unknown issues", async () => {
    const record = await diagnostics.saveCapture({ ...input(), capture: {
      requested: { echoCancellation: true, noiseSuppression: false, autoGainControl: false, deviceId: "secret-device", apiKey: "nested-secret" },
      actual: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, sampleRate: 48000, channelCount: 2,
        deviceId: "actual-secret", groupId: "group-secret" },
      contextSampleRate: 16000, streamReadyMs: 42.25, firstPacketMs: 92.5, firstSampleEstimateMs: 72.5,
      drained: true, issue: "packet-sequence", captureToken: 1234, frames: 1, samples: 5,
      sampleRate: 16000, channels: 1, bitsPerSample: 16, frameCount: 1, sampleCount: 5,
    } });
    expect(record.capture).toEqual({
      requested: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
      actual: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, sampleRate: 48000, channelCount: 2 },
      contextSampleRate: 16000, streamReadyMs: 42.25, firstPacketMs: 92.5, firstSampleEstimateMs: 72.5,
      drained: true, issue: "packet-sequence", sampleRate: 16000, channels: 1, bitsPerSample: 16, frameCount: 1, sampleCount: 5,
    });
    expect((await createRecognitionDiagnostics(root).get(record.id)).capture).toEqual(record.capture);
    const saved = await fs.readFile(metadataPath(record.id), "utf8");
    for (const forbidden of ["deviceId", "captureToken", "secret", "groupId"]) expect(saved).not.toContain(forbidden);
    const unknown = await diagnostics.saveCapture({ ...input(), capture: { issue: "error containing sk-secret and https://u:password@host",
      actual: { echoCancellation: "Bearer secret" } } });
    expect(unknown.capture).toEqual({ actual: {}, issue: "unknown" });
    expect(await fs.readFile(metadataPath(unknown.id), "utf8")).not.toContain("secret");
    await expect(diagnostics.saveCapture({ ...input(), capture: { streamReadyMs: Infinity } })).rejects.toMatchObject({ code: "INVALID_CAPTURE" });
  });

  it("updates all three comparisons on expected text edits, preserves exact text and replaces failed runs", async () => {
    const record = await diagnostics.saveCapture(input());
    await diagnostics.updateTranscript(record.id, "raw", success("20元"));
    await diagnostics.updateTranscript(record.id, "gain", success("二十元"));
    await diagnostics.updateTranscript(record.id, "highpass-gain", { error: "network failure", elapsedMs: 200, provider: "local", model: "test" });
    let updated = await diagnostics.updateExpectedText(record.id, "20元");
    expect(updated.transcripts.raw?.comparison).toMatchObject({ distance: 0, cer: 0, exactMatch: true });
    expect(updated.transcripts.gain?.comparison).toMatchObject({ distance: 2, cer: 2 / 3, exactMatch: false });
    expect(updated.transcripts["highpass-gain"]?.comparison).toBeUndefined();
    updated = await diagnostics.updateTranscript(record.id, "highpass-gain", success("20元 "));
    expect(updated.transcripts["highpass-gain"]?.error).toBeUndefined();
    expect(updated.transcripts["highpass-gain"]?.comparison).toMatchObject({ distance: 1, cer: 1 / 3 });
    updated = await diagnostics.updateExpectedText(record.id, "20元 ");
    expect(updated.expectedText).toBe("20元 ");
    expect(updated.transcripts.raw?.text).toBe("20元");
    expect(updated.transcripts.raw?.comparison?.distance).toBe(1);
    expect(updated.transcripts["highpass-gain"]?.comparison?.exactMatch).toBe(true);
    expect(await createRecognitionDiagnostics(root).get(record.id)).toEqual(updated);
    expect(updated.totalBytes).toBe(await diskBytes(updated));
  });

  it("serializes updates across factory instances without losing transcripts/expected text", async () => {
    const record = await diagnostics.saveCapture(input());
    const other = createRecognitionDiagnostics(root);
    await Promise.all([diagnostics.updateTranscript(record.id, "raw", success("一")),
      other.updateTranscript(record.id, "gain", success("二")), diagnostics.updateExpectedText(record.id, "一")]);
    const updated = await other.get(record.id);
    expect(Object.keys(updated.transcripts)).toHaveLength(2);
    expect(updated.transcripts.raw?.comparison?.exactMatch).toBe(true);
    expect(updated.expectedText).toBe("一");
  });

  it("replaces metadata atomically and preserves the previous result if rename fails", async () => {
    const record = await diagnostics.saveCapture(input());
    const before = await fs.readFile(metadataPath(record.id), "utf8");
    const rename = vi.mocked(fs.rename).mockRejectedValueOnce(Object.assign(new Error("secret disk path"), { code: "EACCES" }));
    await expect(diagnostics.updateExpectedText(record.id, "新内容")).rejects.toMatchObject({ code: "STORAGE_ERROR", message: expect.stringContaining("本地诊断") });
    rename.mockRestore();
    expect(await fs.readFile(metadataPath(record.id), "utf8")).toBe(before);
    expect((await fs.readdir(join(root, record.id))).sort()).toEqual(["gain.wav", "highpass-gain.wav", "metadata.json", "raw.wav"]);
    expect((await diagnostics.updateExpectedText(record.id, "重试")).expectedText).toBe("重试");
  });

  it("rolls back partial saves on disk failure", async () => {
    const write = vi.mocked(fs.writeFile).mockRejectedValueOnce(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
    await expect(diagnostics.saveCapture(input())).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    write.mockRestore();
    expect(await fs.readdir(root)).toEqual([]);
    expect(await diagnostics.list()).toEqual([]);
  });

  it.each([[], [new Int16Array()], [new Float32Array([0.1])], [Buffer.from([1, 2])], [Int16Array.of(1), null],
    [new Int16Array(new SharedArrayBuffer(4))]].map(frames => ({ frames })))("rejects empty or invalid PCM %#", async ({ frames }) => {
    await expect(diagnostics.saveCapture({ ...input(), frames } as unknown as DiagnosisCaptureInput)).rejects.toMatchObject({ code: "INVALID_CAPTURE" });
    expect(await fs.readdir(workspace)).toEqual([]);
  });

  it("rejects oversized recordings/frame lists and invalid recorder fields before disk writes", async () => {
    for (const request of [input([new Int16Array(LIMITS.maxSamples + 1)]), input(Array.from({ length: LIMITS.maxFrames + 1 }, () => new Int16Array())),
      { ...input(), source: "invalid" }, { ...input(), capture: { sampleRate: NaN } },
      { ...input(), settings: { ...settings, quietMode: "yes" } }, { ...input(), settings: { ...settings, provider: "https://u:password@host" } }]) {
      await expect(diagnostics.saveCapture(request as DiagnosisCaptureInput)).rejects.toBeInstanceOf(Error);
    }
    expect(await fs.readdir(workspace)).toEqual([]);
  });

  it.each(["../outside", "..\\outside", "C:\\Windows", "", "CON", "metadata.json", "a".repeat(36), "00000000-0000-4000-8000-000000000000/../x"])("rejects path traversal/invalid id %s on every API", async id => {
    for (const operation of [() => diagnostics.get(id), () => diagnostics.readWav(id, "raw"), () => diagnostics.remove(id),
      () => diagnostics.updateTranscript(id, "gain", success()), () => diagnostics.updateExpectedText(id, "a")]) {
      await expect(operation()).rejects.toMatchObject({ code: "INVALID_ID" });
    }
    expect(await fs.readdir(workspace)).toEqual([]);
  });

  it("rejects invalid modes/results/text without altering existing metadata", async () => {
    const record = await diagnostics.saveCapture(input());
    const before = await fs.readFile(metadataPath(record.id), "utf8");
    await expect(diagnostics.readWav(record.id, "../raw" as "raw")).rejects.toMatchObject({ code: "INVALID_RESULT" });
    await expect(diagnostics.updateTranscript(record.id, "highpass" as "raw", success())).rejects.toMatchObject({ code: "INVALID_RESULT" });
    for (const result of [{ ...success(), elapsedMs: NaN }, { ...success(), elapsedMs: -1 }, { ...success(), error: "failure" },
      { elapsedMs: 2, provider: "openai", model: "test" }, { ...success(), text: "a".repeat(4097) },
      { ...success(), provider: "Bearer secret" }, { ...success(), error: 123, text: undefined }]) {
      await expect(diagnostics.updateTranscript(record.id, "raw", result as Parameters<typeof diagnostics.updateTranscript>[2])).rejects.toBeInstanceOf(Error);
    }
    await expect(diagnostics.updateExpectedText(record.id, "a".repeat(4097))).rejects.toMatchObject({ code: "INVALID_TEXT" });
    expect(await fs.readFile(metadataPath(record.id), "utf8")).toBe(before);
  });

  it("reports missing/corrupt records and WAVs with typed Chinese errors; remove recovers corrupt metadata", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    await expect(diagnostics.get(missing)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const record = await diagnostics.saveCapture(input());
    await fs.writeFile(join(root, record.id, "raw.wav"), Buffer.from("broken"));
    await expect(diagnostics.readWav(record.id, "raw")).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
    await fs.writeFile(metadataPath(record.id), "{invalid json");
    await expect(diagnostics.get(record.id)).rejects.toMatchObject({ code: "CORRUPT_RECORD", message: expect.stringContaining("损坏") });
    await diagnostics.remove(record.id);
    await diagnostics.remove(record.id);
    expect(await diagnostics.list()).toEqual([]);
  });

  it("refuses oversized or forged metadata", async () => {
    const record = await diagnostics.saveCapture(input());
    await fs.writeFile(metadataPath(record.id), "x".repeat(LIMITS.maxMetadataBytes + 1));
    await expect(diagnostics.get(record.id)).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
    await fs.writeFile(metadataPath(record.id), JSON.stringify({ ...record, id: "../other" }));
    await expect(diagnostics.get(record.id)).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
    await diagnostics.remove(record.id);
  });

  it("does not follow root/record directory junctions or audio hardlinks outside storage", async () => {
    const outside = join(workspace, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(join(outside, "keep.txt"), "outside data");
    await fs.symlink(outside, root, "junction");
    await expect(diagnostics.list()).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await fs.unlink(root);
    const record = await diagnostics.saveCapture(input());
    await diagnostics.remove(record.id);
    await fs.symlink(outside, join(root, record.id), "junction");
    await expect(diagnostics.get(record.id)).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await expect(diagnostics.remove(record.id)).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await fs.unlink(join(root, record.id));
    const another = await diagnostics.saveCapture(input());
    const original = join(outside, "original.wav");
    await fs.copyFile(join(root, another.id, "raw.wav"), original);
    await fs.unlink(join(root, another.id, "raw.wav"));
    await fs.link(original, join(root, another.id, "raw.wav"));
    await expect(diagnostics.readWav(another.id, "raw")).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await diagnostics.remove(another.id);
    expect(await fs.readFile(join(outside, "keep.txt"), "utf8")).toBe("outside data");
    expect((await fs.stat(original)).size).toBeGreaterThan(44);
  });

  it("does not delete unknown files/directories or unrelated root content", async () => {
    const record = await diagnostics.saveCapture(input());
    await fs.mkdir(join(root, "unrelated"));
    await fs.writeFile(join(root, "keep.txt"), "keep");
    await fs.mkdir(join(root, record.id, "unknown"));
    await expect(diagnostics.remove(record.id)).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    expect(await fs.stat(metadataPath(record.id))).toBeDefined();
    await fs.rmdir(join(root, record.id, "unknown"));
    await diagnostics.remove(record.id);
    expect(await fs.readFile(join(root, "keep.txt"), "utf8")).toBe("keep");
    expect(await diagnostics.list()).toEqual([]);
  });

  // 连续落盘 41 份记录，每次都重查已有记录并执行保留策略；Windows 上即使只有两个 worker 也可能超过 30 秒。
  it("retains the newest forty records, sorted newest first, and deletes the forty-first oldest directory", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const records: DiagnosisRecord[] = [];
    for (let i = 0; i < 41; i++) {
      vi.setSystemTime(new Date(2026, 10, 9, 12, 0, i));
      records.push(await diagnostics.saveCapture(input()));
    }
    const listed = await diagnostics.list();
    expect(listed).toHaveLength(LIMITS.maxRecords);
    expect(listed.map(record => record.id)).toEqual(records.slice(1).reverse().map(record => record.id));
    await expect(fs.stat(join(root, records[0]!.id))).rejects.toMatchObject({ code: "ENOENT" });
    await diagnostics.remove(records[40]!.id);
    expect(await diagnostics.list()).toHaveLength(LIMITS.maxRecords - 1);
    await expect(fs.stat(join(root, records[40]!.id))).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);

  it("expires at exactly seven days during reads/list and survives factory restart", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
    const record = await diagnostics.saveCapture(input());
    vi.setSystemTime(Date.parse(record.createdAt) + LIMITS.maxAgeMs - 1);
    expect((await createRecognitionDiagnostics(root).get(record.id)).id).toBe(record.id);
    vi.setSystemTime(Date.parse(record.createdAt) + LIMITS.maxAgeMs);
    await expect(diagnostics.readWav(record.id, "raw")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await diagnostics.list()).toEqual([]);
    await expect(fs.stat(join(root, record.id))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("holds an active record across age retention and factory instances until its result is saved", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
    const record = await diagnostics.saveCapture(input());
    vi.setSystemTime(Date.parse(record.createdAt) + LIMITS.maxAgeMs - 100);
    const release = await diagnostics.holdRecord(record.id);
    const other = createRecognitionDiagnostics(root);
    try {
      vi.setSystemTime(Date.parse(record.createdAt) + LIMITS.maxAgeMs + 1000);
      expect((await other.list()).map(item => item.id)).toEqual([record.id]);
      expect(await other.readWav(record.id, "raw")).toHaveLength(54);
      expect((await diagnostics.updateTranscript(record.id, "raw", success())).transcripts.raw?.text).toBe("你好");
    } finally { await release(); }
    await release(); // Releasing twice must be harmless.
    expect(await other.list()).toEqual([]);
  });

  it("does not evict the active oldest record at the record-count budget", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
    const first = await diagnostics.saveCapture(input());
    const release = await diagnostics.holdRecord(first.id);
    const later: DiagnosisRecord[] = [];
    try {
      for (let i = 1; i <= LIMITS.maxRecords; i++) {
        vi.setSystemTime(Date.parse(first.createdAt) + i * 1000);
        later.push(await diagnostics.saveCapture(input()));
      }
      const ids = (await createRecognitionDiagnostics(root).list()).map(item => item.id);
      expect(ids).toHaveLength(LIMITS.maxRecords);
      expect(ids).toContain(first.id);
      expect(ids).not.toContain(later[0]!.id);
    } finally { await release(); }
    await diagnostics.saveCapture(input());
    await expect(diagnostics.get(first.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("automatically expires an abandoned hold using monotonic time even when the wall clock changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
    const monotonic = vi.spyOn(performance, "now").mockReturnValue(1000);
    const record = await diagnostics.saveCapture(input());
    const release = await diagnostics.holdRecord(record.id);
    vi.setSystemTime(Date.parse(record.createdAt) + LIMITS.maxAgeMs + 1);
    monotonic.mockReturnValue(1000 + DIAGNOSIS_RETENTION_HOLD_MS - 1);
    expect(await diagnostics.list()).toHaveLength(1);
    monotonic.mockReturnValue(1000 + DIAGNOSIS_RETENTION_HOLD_MS);
    expect(await createRecognitionDiagnostics(root).list()).toEqual([]);
    await release();
  });

  it("accepts exactly 120 seconds and evicts oldest complete records at the 100 MiB disk budget", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const records: DiagnosisRecord[] = [];
    const audio = new Int16Array(LIMITS.maxSamples);
    for (let i = 0; i < 10; i++) {
      vi.setSystemTime(new Date(2026, 10, 9, 12, i));
      records.push(await diagnostics.saveCapture(input([audio])));
    }
    expect(records[0]!.durationMs).toBe(120_000);
    const listed = await diagnostics.list();
    expect(listed.map(record => record.id)).toEqual(records.slice(1).reverse().map(record => record.id));
    expect(listed.reduce((sum, record) => sum + record.totalBytes, 0)).toBeLessThanOrEqual(LIMITS.maxTotalBytes);
    expect((await diagnostics.readWav(records[4]!.id, "raw")).length).toBe(44 + LIMITS.maxSamples * 2);
    await expect(fs.stat(join(root, records[0]!.id))).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);
});

describe("strict character error rate", () => {
  it.each([
    ["二十元", "20元", 2], ["01", "1", 1], ["1.0", "1", 2], ["Ａ", "A", 1],
    ["你好。", "你好", 1], ["A b", "a b", 1], ["😀好", "😀号", 1], ["é", "é", 2],
    ["abc", "abxc", 1], ["abc", "ac", 1], ["", "abc", 3], ["", "", 0],
  ])("compares %s / %s without normalization", (expected, actual, distance) => {
    const result = compareDiagnosisText(expected, actual);
    expect(result.distance).toBe(distance);
    expect(result.referenceLength).toBe(Array.from(expected).length);
    expect(result.cer).toBe(expected.length ? distance / Array.from(expected).length : null);
    expect(result.exactMatch).toBe(distance === 0);
  });
  it("allows CER above one rather than capping insertion errors", () => {
    expect(compareDiagnosisText("a", "abcd").cer).toBe(3);
  });
});





describe("optional desktop production-replica WAV", () => {
  it("records adaptive as the desktop live processor and preserves legacy tracks", async () => {
    const pcm = tone(2137), original = pcm.slice();
    const frames = [pcm.subarray(0, 17), pcm.subarray(17, 999), pcm.subarray(999)];
    const record = await diagnostics.saveCapture({ ...input(frames), source: "desktop",
      settings: { ...settings, provider: "seed-asr", processing: "adaptive" } });
    const processor = new QuietAudioProcessor("adaptive");
    const live = [...frames.flatMap(frame => processor.push(frame)), ...processor.finish()];
    const wav = await diagnostics.readWav(record.id, "stream-replica");
    expect(Array.from({ length: pcm.length }, (_, i) => wav.readInt16LE(44 + i * 2))).toEqual(live.flatMap(frame => Array.from(frame)));
    expect(record.levels["stream-replica"]).toEqual(measure(wav, processor.snapshot().gainDb));
    expect(pcm).toEqual(original);
    for (const mode of MODES) expect(await diagnostics.readWav(record.id, mode)).toBeInstanceOf(Buffer);
    expect(await createRecognitionDiagnostics(root).get(record.id)).toEqual(record);
    expect(record.totalBytes).toBe(await diskBytes(record));
    expect(record.settings.processing).toBe("adaptive");
    expect(record.settings).not.toHaveProperty("fixedGainDb");
  });
  it("reproduces the buffered production path and quiet-off raw without fabricating adaptive audio", async () => {
    for (const quietMode of [false, true]) {
      const pcm = tone(2137);
      const record = await diagnostics.saveCapture({ ...input([pcm]), source: "desktop",
        settings: { ...settings, quietMode, provider: "openai" } });
      const wav = await diagnostics.readWav(record.id, "stream-replica");
      const expected = renderQuietAudio([pcm], "adaptive", true);
      expect(Array.from({ length: pcm.length }, (_, i) => wav.readInt16LE(44 + i * 2))).toEqual(expected.frames.flatMap(frame => Array.from(frame)));
    }
  });
  it("loads/lists/exports old desktop records with no fourth track and never invents one", async () => {
    const record = await diagnostics.saveCapture({ ...input(), source: "desktop" });
    const file = metadataPath(record.id), meta = JSON.parse(await fs.readFile(file, "utf8"));
    delete meta.levels["stream-replica"];
    delete meta.levels["highpass-gain-streaming"];
    await fs.unlink(join(root, record.id, "highpass-gain-streaming.wav"));
    await fs.unlink(join(root, record.id, "stream-replica.wav"));
    await fs.writeFile(file, JSON.stringify(meta));
    const reloaded = createRecognitionDiagnostics(root);
    expect((await reloaded.get(record.id)).levels["stream-replica"]).toBeUndefined();
    expect((await reloaded.list())[0]!.id).toBe(record.id);
    await expect(reloaded.readWav(record.id, "stream-replica")).rejects.toMatchObject({ code: "NOT_FOUND" });
    for (const mode of MODES) expect(await reloaded.readWav(record.id, mode)).toBeInstanceOf(Buffer);
    const exportParent = await fs.mkdtemp(join(workspace, "export-"));
    await reloaded.exportRecord(record.id, exportParent);
    const dirs = await fs.readdir(exportParent);
    expect((await fs.readdir(join(exportParent, dirs[0]!))).sort()).toEqual(["gain.wav", "highpass-gain.wav", "metadata.json", "raw.wav"]);
  });
});


describe("desktop adaptive streaming comparison", () => {
  it("preserves PCM and tail independently of the selected legacy comparison settings", async () => {
    const pcm = tone(2137), original = pcm.slice();
    const frames = [pcm.subarray(0, 17), pcm.subarray(17, 999), pcm.subarray(999)];
    const record = await diagnostics.saveCapture({ ...input(frames), source: "desktop",
      settings: { ...settings, provider: "seed-asr", processing: "highpass-fixed", fixedGainDb: 8 } });
    const processor = new QuietAudioProcessor("highpass-gain");
    const expected = [...frames.flatMap(frame => processor.push(frame)), ...processor.finish()].flatMap(frame => Array.from(frame));
    const buffer = await diagnostics.readWav(record.id, "highpass-gain-streaming");
    expect(buffer.length).toBe(44 + pcm.length * 2);
    expect(Array.from({ length: pcm.length }, (_, i) => buffer.readInt16LE(44 + i * 2))).toEqual(expected);
    const output = measure(buffer, 0), raw = record.levels.raw;
    expect(record.levels["highpass-gain-streaming"]).toEqual({ ...output, gainDb: 20 * Math.log10(output.rms / raw.rms) });
    expect(record.settings.processing).toBe("adaptive");
    expect(record.settings).not.toHaveProperty("fixedGainDb");
    expect(pcm).toEqual(original);
    for (const mode of MODES) {
      const expected = enhanceQuietAudio(frames, mode);
      const wav = await diagnostics.readWav(record.id, mode);
      expect(Array.from({ length: pcm.length }, (_, i) => wav.readInt16LE(44 + i * 2))).toEqual(expected.frames.flatMap(frame => Array.from(frame)));
    }
  });
});
