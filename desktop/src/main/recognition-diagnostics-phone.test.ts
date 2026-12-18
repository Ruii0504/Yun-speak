import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createRecognitionDiagnostics } from "./recognition-diagnostics";
import { renderQuietAudio } from "./quiet-audio";
import { DIAGNOSIS_LIMITS as LIMITS, DIAGNOSIS_PHONE_STAGES as STAGES } from "../shared/recognition-diagnostics";
import type { DiagnosisCaptureInput } from "../shared/recognition-diagnostics";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename), open: vi.fn(fs.open) };
});

// 本文件走真实磁盘 IO（mkdtemp / 写多条 stage WAV / 递归删除），最重的用例在本机单独跑约 1.9s，
// 整套 50+ 个 worker 并发时会被挤到超过默认 5s。只放开时间上限，断言与业务代码不动。
vi.setConfig({ testTimeout: 30_000 });

let workspace: string;
let root: string;
let store: ReturnType<typeof createRecognitionDiagnostics>;
const temp = resolve(tmpdir());
const capture = (quietMode = false): DiagnosisCaptureInput => ({
  source: "phone",
  settings: { quietMode, echoCancellation: false, processing: "highpass-gain", provider: "seed-asr", model: "test-only" },
  frames: [Int16Array.of(-123, 0, 345, -234)],
});
const tone = (hz: number, rate = 16000, length = rate, amplitude = 12000) =>
  Int16Array.from({ length }, (_, i) => Math.round(amplitude * Math.sin(2 * Math.PI * hz * i / rate)));
const pcm = (wav: Buffer) => Int16Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2));
const metadataPath = (id: string) => join(root, id, "metadata.json");
const readJSON = async (file: string) => JSON.parse(await fs.readFile(file, "utf8"));
const sizeOf = async (folder: string) => (await Promise.all((await fs.readdir(folder)).map(async name =>
  (await fs.stat(join(folder, name))).size))).reduce((a, b) => a + b, 0);
const generationCount = async (id: string) => (await fs.readdir(join(root, id))).filter(name => name.startsWith("stage5-")).length;
const exportsIn = async (parent = workspace) => (await fs.readdir(parent)).filter(name => /^qingshuo-diagnosis-/.test(name));

beforeEach(async () => {
  workspace = await fs.mkdtemp(join(temp, "qingshuo-phone-store-"));
  root = join(workspace, "records");
  store = createRecognitionDiagnostics(root);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  const target = resolve(workspace);
  if (dirname(target) !== temp || !basename(target).startsWith("qingshuo-phone-store-")) throw new Error("Unexpected test path");
  await fs.rm(target, { recursive: true, force: true });
});

describe("S1 phone diagnosis storage", () => {
  it("loads schemaVersion 1 without phone stages, preserves original WAVs, and does not backfill legacy stages", async () => {
    const record = await store.saveCapture(capture());
    const metadata = await readJSON(metadataPath(record.id));
    delete metadata.phone;
    await fs.writeFile(metadataPath(record.id), JSON.stringify(metadata, null, 2));
    const reopened = createRecognitionDiagnostics(root);
    expect(await reopened.get(record.id)).toMatchObject({ schemaVersion: 1, totalBytes: await sizeOf(join(root, record.id)) });
    expect((await reopened.get(record.id)).phone).toBeUndefined();
    for (const stage of STAGES) await expect(reopened.readPhoneStage(record.id, stage)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(pcm(await reopened.readWav(record.id, "raw"))).toEqual(capture().frames[0]);
    await reopened.updateExpectedText(record.id, "sample");
    expect(await readJSON(metadataPath(record.id))).not.toHaveProperty("phone");
    await reopened.exportRecord(record.id, workspace);
    const [output] = await exportsIn();
    expect((await fs.readdir(join(workspace, output!))).sort()).toEqual(["gain.wav", "highpass-gain.wav", "metadata.json", "raw.wav"]);
    await reopened.savePhoneAsrInput(record.id, capture().frames, "raw");
    expect(Object.keys((await reopened.get(record.id)).phone!.stages)).toEqual(["stage5"]);
  });

  it("uses only received PCM for stage 2 and 3 and normal stage 4, and snapshots optional input", async () => {
    const request = capture();
    request.phone = { rawFrames: [Int16Array.of(-3, 0, 3, 7)], postQuietFrames: [Int16Array.of(77)], postQuietGainDb: 12 };
    const pending = store.saveCapture(request);
    request.phone.rawFrames![0]!.fill(0);
    const record = await pending;
    const dir = join(root, record.id);
    expect(Object.keys(record.phone!.stages).sort()).toEqual(["stage1", "stage2", "stage3", "stage4"]);
    expect(record.phone!.stages.stage2).toEqual(record.phone!.stages.stage3);
    expect(record.phone!.stages.stage4).toEqual(record.phone!.stages.stage3);
    expect(pcm(await store.readPhoneStage(record.id, "stage1"))).toEqual(Int16Array.of(-3, 0, 3, 7));
    const raw = await store.readWav(record.id, "raw");
    for (const stage of ["stage2", "stage3", "stage4"] as const) expect(await store.readPhoneStage(record.id, stage)).toEqual(raw);
    await expect(store.readPhoneStage(record.id, "stage5")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await fs.readdir(dir)).sort()).toEqual(["gain.wav", "highpass-gain.wav", "metadata.json", "raw.wav", "stage1_phone_raw.wav"]);
    expect(record.totalBytes).toBe(await sizeOf(dir));
  });

  it("reopens adaptive Stage 4 from raw Stage 3 and stores the exact explicit ASR input once", async () => {
    const input = capture(true);
    input.settings.processing = "adaptive"; input.settings.provider = "openai";
    input.frames = [new Int16Array(4800), tone(1000, 16000, 11237, 100)];
    const replica = renderQuietAudio(input.frames, "adaptive", true);
    input.phone = { postQuietFrames: replica.frames, postQuietGainDb: replica.gainDb };
    const { id } = await store.saveCapture(input);
    const reopened = createRecognitionDiagnostics(root);
    expect((await reopened.get(id)).settings).toEqual(input.settings);
    const raw = await reopened.readPhoneStage(id, "stage3");
    expect(await reopened.readPhoneStage(id, "stage2")).toEqual(raw);
    const stage4 = await reopened.readPhoneStage(id, "stage4");
    const expected = renderQuietAudio([pcm(raw)], "adaptive", true);
    expect(Array.from(pcm(stage4))).toEqual(expected.frames.flatMap(frame => Array.from(frame)));
    expect(stage4.equals(raw)).toBe(false);
    await reopened.savePhoneAsrInput(id, [pcm(stage4)], "post-quiet");
    expect(await reopened.readPhoneStage(id, "stage5")).toEqual(stage4);
    await reopened.exportRecord(id, workspace);
    const [output] = await exportsIn();
    expect((await readJSON(join(workspace, output!, "metadata.json"))).settings).toEqual(input.settings);
  });

  it.each(["legacy", "effects-off", "optimized"] as const)("preserves non-quiet %s in reopened and exported evidence", async comparisonPreset => {
    const input = capture();
    // Stale non-quiet metadata may describe the configured filter instead of the applied DSP.
    Object.assign(input.settings, { processing: "highpass-fixed", comparisonPreset, fixedGainDb: 12 });
    const record = await store.saveCapture(input);
    const reopened = createRecognitionDiagnostics(root);
    const checked = (await reopened.get(record.id)).settings;
    expect(checked).toMatchObject({ quietMode: false, processing: "raw", comparisonPreset });
    expect(checked).not.toHaveProperty("fixedGainDb");
    expect(await reopened.readPhoneStage(record.id, "stage4")).toEqual(await reopened.readPhoneStage(record.id, "stage3"));
    await reopened.exportRecord(record.id, workspace);
    const [output] = await exportsIn();
    expect((await readJSON(join(workspace, output!, "metadata.json"))).settings).toEqual(checked);
  });

  it("keeps phone gain validation unchanged and preserves an independent desktop gain", async () => {
    const input = capture(true);
    Object.assign(input.settings, { processing: "highpass-fixed", comparisonPreset: "optimized", fixedGainDb: 7.5 });
    const phone = await store.saveCapture(input);
    const desktop = await store.saveCapture({ ...input, source: "desktop" });
    const invalid = await store.saveCapture({ ...input, settings: { ...input.settings, fixedGainDb: Infinity } });
    const reopened = createRecognitionDiagnostics(root);
    expect((await reopened.get(phone.id)).settings).toMatchObject({ comparisonPreset: "optimized", fixedGainDb: 7.5 });
    expect((await reopened.get(desktop.id)).settings).not.toHaveProperty("comparisonPreset");
    expect((await reopened.get(desktop.id)).settings.processing).toBe("adaptive");
    expect((await reopened.get(desktop.id)).settings).not.toHaveProperty("fixedGainDb");
    expect((await reopened.get(invalid.id)).settings).not.toHaveProperty("fixedGainDb");
  });

  it("never regenerates missing quiet-mode production PCM and saves only the supplied quiet DSP output", async () => {
    const missing = await store.saveCapture(capture(true));
    expect(Object.keys(missing.phone!.stages)).toEqual(["stage2", "stage3"]);
    await expect(store.readPhoneStage(missing.id, "stage4")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const post = Int16Array.of(-32768, 32767, 0, 70, -400);
    const record = await store.saveCapture({ ...capture(true), phone: { postQuietFrames: [post], postQuietGainDb: 7.5 } });
    const actual = await store.readPhoneStage(record.id, "stage4");
    expect(pcm(actual)).toEqual(post);
    expect(actual).not.toEqual(await store.readWav(record.id, "highpass-gain"));
    expect(record.phone!.stages.stage4).toMatchObject({ sampleCount: 5, sampleRate: 16000, peak: 1, clippedSamples: 2, gainDb: 7.5 });
    expect(record.totalBytes).toBe(await sizeOf(join(root, record.id)));
  });

  it("measures level and spectral energy of synthetic low/high tones, silence and DC", async () => {
    const low = tone(1000, 16000, 4096), high = tone(6000, 16000, 4096);
    const record = await store.saveCapture({ ...capture(true), frames: [low.subarray(0, 777), low.subarray(777)],
      phone: { rawFrames: [high], postQuietFrames: [new Int16Array(4096)] } });
    const { stage1, stage3, stage4 } = record.phone!.stages;
    expect(stage3!.peak).toBeCloseTo(12000 / 32768, 5);
    expect(stage3!.rms).toBeCloseTo(12000 / (32768 * Math.SQRT2), 4);
    expect(stage3!.spectralCentroidHz).toBeCloseTo(1000, 0);
    expect(stage3!.energyAbove4kRatio).toBeLessThan(0.00001);
    expect(stage1!.spectralCentroidHz).toBeCloseTo(6000, 0);
    expect(stage1!.energyAbove4kRatio).toBeGreaterThan(0.99999);
    expect(stage4).toEqual({ sampleCount: 4096, sampleRate: 16000, peak: 0, rms: 0, gainDb: 0, clippedSamples: 0, spectralCentroidHz: 0, energyAbove4kRatio: 0 });
    const dc = await store.saveCapture({ ...capture(), frames: [new Int16Array(347).fill(1234)] });
    expect(dc.phone!.stages.stage3).toMatchObject({ spectralCentroidHz: 0, energyAbove4kRatio: 0 });
  });

  it("preserves a native-rate original and aligns the audition WAV at 16 kHz without downsampling alias energy", async () => {
    const raw = tone(12000, 48000, 9600);
    const record = await store.saveCapture({ ...capture(), phone: { rawFrames: [raw.subarray(0, 127), raw.subarray(127)], rawSampleRate: 48000 } });
    const aligned = await createRecognitionDiagnostics(root).readPhoneStage(record.id, "stage1");
    expect(aligned.readUInt32LE(24)).toBe(16000);
    expect(record.phone!.stages.stage1).toMatchObject({ sampleCount: 3200, sampleRate: 16000 });
    expect(pcm(aligned).subarray(48, -48).every(n => Math.abs(n) < 10)).toBe(true);
    await store.exportRecord(record.id, workspace);
    const [output] = await exportsIn();
    const native = await fs.readFile(join(workspace, output!, "stage1_phone_raw_native.wav"));
    expect(native.readUInt32LE(24)).toBe(48000);
    expect(pcm(native)).toEqual(raw);
    expect(record.totalBytes).toBe(await sizeOf(join(root, record.id)));
  });

  it("enforces the 60 second raw opt-in cap and native sample-rate bounds before disk writes", async () => {
    for (const rawSampleRate of [NaN, 0, 47999.5, 96001]) {
      await expect(store.saveCapture({ ...capture(), phone: { rawFrames: [Int16Array.of(1)], rawSampleRate } }))
        .rejects.toMatchObject({ code: "INVALID_CAPTURE" });
    }
    await expect(store.saveCapture({ ...capture(), phone: { rawFrames: [new Int16Array(LIMITS.maxPhoneRawSeconds * 16000 + 1)] } }))
      .rejects.toMatchObject({ code: "INVALID_CAPTURE" });
    expect(await fs.readdir(workspace)).toEqual([]);
    const record = await store.saveCapture({ ...capture(), phone: { rawFrames: [new Int16Array(LIMITS.maxPhoneRawSeconds * 16000)] } });
    expect(record.phone!.stages.stage1!.sampleCount).toBe(960000);
  });

  it("writes stage 5 only explicitly, preserves the exact PCM, and inherits gain only for a bit-exact variant", async () => {
    const record = await store.saveCapture({ ...capture(true), frames: [tone(1000, 16000, 4096, 120)] });
    await expect(store.readPhoneStage(record.id, "stage5")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const gainWav = await store.readWav(record.id, "gain");
    const submitted = pcm(gainWav);
    const pending = store.savePhoneAsrInput(record.id, [submitted.subarray(0, 337), submitted.subarray(337)], "gain");
    submitted.fill(0);
    await pending;
    expect(await store.readPhoneStage(record.id, "stage5")).toEqual(gainWav);
    expect(record.levels.gain.gainDb).toBeGreaterThan(0);
    expect((await store.get(record.id)).phone!.stages.stage5!.gainDb).toBe(record.levels.gain.gainDb);
    const changed = pcm(gainWav);
    changed[4] = 23;
    await store.savePhoneAsrInput(record.id, [changed], "gain");
    expect(pcm(await store.readPhoneStage(record.id, "stage5"))).toEqual(changed);
    const updated = await store.get(record.id);
    expect(updated.phone!.stages.stage5!.gainDb).toBe(0);
    expect(await generationCount(record.id)).toBe(1);
    expect(updated.totalBytes).toBe(await sizeOf(join(root, record.id)));
  });

  it("rolls back on a failed stage 5 metadata commit and is a no-op for desktop", async () => {
    const record = await store.saveCapture(capture());
    const previous = Int16Array.of(3, -2, 1);
    await store.savePhoneAsrInput(record.id, [previous], "raw");
    const oldMetadata = await fs.readFile(metadataPath(record.id), "utf8");
    vi.mocked(fs.rename).mockRejectedValueOnce(Object.assign(new Error("permission denied"), { code: "EACCES" }));
    await expect(store.savePhoneAsrInput(record.id, [Int16Array.of(-100)], "raw")).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    expect(pcm(await store.readPhoneStage(record.id, "stage5"))).toEqual(previous);
    expect(await fs.readFile(metadataPath(record.id), "utf8")).toBe(oldMetadata);
    expect(await generationCount(record.id)).toBe(1);
    expect((await fs.readdir(join(root, record.id))).some(name => name.endsWith(".tmp"))).toBe(false);
    const desktop = await store.saveCapture({ ...capture(), source: "desktop", phone: { rawFrames: [previous] } });
    await store.savePhoneAsrInput(desktop.id, [previous], "raw");
    expect(await store.get(desktop.id)).toEqual(desktop);
    expect(desktop.phone).toBeUndefined();
    expect(await generationCount(desktop.id)).toBe(0);
  });

  it("exports unique self-contained folders and sanitizes telemetry and metadata on save and re-export", async () => {
    const request = capture();
    const telemetry = {
      frames: 5, droppedFrames: 1, outOfOrderFrames: 2, gapCount: 3, totalGapMs: 42.25, maxGapMs: 20,
      jitterP50Ms: 0.5, jitterP95Ms: 2.5, jitterMaxMs: 4, bufferedAmountPeak: 1234, disconnectCount: 0,
      device: { userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/130.0.0.0", model: "Honor 90 Pro", androidVersion: "15", webViewVersion: "130.0.0.0" },
      trackSettings: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, sampleRate: 48000, channelCount: 1 },
    };
    const untrustedTelemetry = { ...telemetry,
      endpoint: "https://secret", device: { ...telemetry.device, deviceId: "sensitive" },
      trackSettings: { ...telemetry.trackSettings, groupId: "sensitive", label: "sensitive", latency: Infinity },
    };
    request.phone = { rawFrames: [Int16Array.of(1, 2)], telemetry: untrustedTelemetry };
    const record = await store.saveCapture(request);
    expect(record.phone!.telemetry).toEqual(telemetry);
    expect(await fs.readFile(metadataPath(record.id), "utf8")).not.toMatch(/sensitive|https:\/\/secret/);
    await store.savePhoneAsrInput(record.id, request.frames, "raw");
    const tampered = await readJSON(metadataPath(record.id));
    tampered.token = "injected-secret";
    tampered.phone.telemetry.frames = -1;
    tampered.phone.telemetry.device.model = "https://injected-secret";
    tampered.phone.telemetry.trackSettings.deviceId = "injected-secret";
    tampered.phone.stages.stage3.extra = "injected-secret";
    await fs.writeFile(metadataPath(record.id), JSON.stringify(tampered));
    await store.exportRecord(record.id, workspace);
    const [first] = await exportsIn();
    const output = join(workspace, first!);
    const exportedMetadata = join(output, "metadata.json");
    const manifest = await readJSON(exportedMetadata);
    expect(await fs.readFile(exportedMetadata, "utf8")).not.toMatch(/injected-secret|phoneFiles/);
    expect(manifest.phone.telemetry).not.toHaveProperty("frames");
    expect(manifest.phone.telemetry.device).not.toHaveProperty("model");
    expect(manifest.totalBytes).toBe(await sizeOf(output));
    const names = ["stage1_phone_raw.wav", "stage2_phone_presend.wav", "stage3_pc_received.wav", "stage4_post_quiet.wav", "stage5_to_asr.wav"];
    const raw = await store.readWav(record.id, "raw");
    for (const name of names.slice(1)) expect(await fs.readFile(join(output, name))).toEqual(raw);
    expect(await fs.readFile(join(output, names[0]!))).toEqual(await store.readPhoneStage(record.id, "stage1"));
    await fs.writeFile(join(output, names[1]!), "do not replace");
    await store.exportRecord(record.id, workspace);
    expect(await exportsIn()).toHaveLength(2);
    expect(await fs.readFile(join(output, names[1]!), "utf8")).toBe("do not replace");
  });

  it("rejects invalid stages, forged WAVs and linked inputs or output parents before export", async () => {
    const record = await store.saveCapture({ ...capture(), phone: { rawFrames: [Int16Array.of(17, -17)] } });
    const path = join(root, record.id, "stage1_phone_raw.wav");
    const valid = await fs.readFile(path);
    await expect(store.readPhoneStage(record.id, "../" as "stage1")).rejects.toMatchObject({ code: "INVALID_RESULT" });
    for (const invalid of [valid.subarray(0, -1), Buffer.concat([valid, Buffer.of(0)]), Buffer.from(valid)]) {
      if (invalid.length === valid.length) invalid[0] = invalid[0]! | 0x80;
      await fs.writeFile(path, invalid);
      await expect(store.readPhoneStage(record.id, "stage1")).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
      await expect(store.exportRecord(record.id, workspace)).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
      expect(await exportsIn()).toEqual([]);
    }
    await fs.unlink(path);
    const external = join(workspace, "external.wav");
    await fs.writeFile(external, valid);
    await fs.link(external, path);
    await expect(store.readPhoneStage(record.id, "stage1")).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await expect(store.exportRecord(record.id, workspace)).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await fs.unlink(path);
    await fs.writeFile(path, valid);
    const privateParent = join(workspace, "real-parent");
    const junction = join(workspace, "linked-parent");
    await fs.mkdir(join(privateParent, "child"), { recursive: true });
    await fs.symlink(privateParent, junction, "junction");
    await expect(store.exportRecord(record.id, join(junction, "child"))).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await expect(store.exportRecord(record.id, "relative")).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    await expect(store.exportRecord(record.id, join(workspace, "does-not-exist"))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(store.exportRecord(record.id, join(root, record.id))).rejects.toMatchObject({ code: "UNSAFE_PATH" });
    expect(await fs.readdir(join(privateParent, "child"))).toEqual([]);
    expect(await fs.readFile(external)).toEqual(valid);
  });

  it("cleans partial exports on write failure and leaves other folders untouched", async () => {
    const record = await store.saveCapture(capture());
    await store.exportRecord(record.id, workspace);
    const outputs = await exportsIn();
    const actual = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.open).mockImplementation((path, flags, mode) => {
      if (flags === "wx" && /qingshuo-diagnosis-[^\\/]+[\\/]gain\.wav$/.test(String(path))) {
        return Promise.reject(Object.assign(new Error("disk full"), { code: "ENOSPC" }));
      }
      return actual.open(path, flags, mode);
    });
    await expect(store.exportRecord(record.id, workspace)).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    expect(await exportsIn()).toEqual(outputs);
  });

  it("counts physical stage bytes at the 100 MiB retention cap and does not commit stage 5 if all victims are held", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const audio = new Int16Array(1_900_000);
    const ids: string[] = [];
    for (let i = 0; i < 9; i++) {
      vi.setSystemTime(new Date(2026, 10, 20, 12, i));
      const record = await store.saveCapture({ ...capture(false), frames: [audio] });
      ids.push(record.id);
    }
    expect(await store.list()).toHaveLength(9);
    const holds = await Promise.all(ids.map(id => store.holdRecord(id)));
    try {
      await expect(store.savePhoneAsrInput(ids[8]!, [audio], "raw")).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
      expect(await generationCount(ids[8]!)).toBe(0);
      expect((await store.get(ids[8]!)).phone!.stages.stage5).toBeUndefined();
      await holds[0]!();
      await store.savePhoneAsrInput(ids[8]!, [audio], "raw");
      const remaining = await store.list();
      expect(remaining.map(record => record.id)).toEqual(ids.slice(1).reverse());
      expect(remaining.reduce((sum, record) => sum + record.totalBytes, 0)).toBeLessThanOrEqual(LIMITS.maxTotalBytes);
      expect(remaining[0]!.totalBytes).toBe(await sizeOf(join(root, ids[8]!)));
    } finally { await Promise.all(holds.map(release => release())); }
  }, 30_000);
});
