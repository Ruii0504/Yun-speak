import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DESKTOP_QUIET_FIXED_GAIN_DB, enhanceQuietAudio, renderQuietAudio, streamsQuietAudio, type QuietProcessingMode } from "./quiet-audio";
import { parsePhoneCaptureSettings } from "../shared/phone-capture-settings";
import { alignNativePcm, levels, matchesWav, MAX_NATIVE_RATE, MIN_NATIVE_RATE, PCM_RATE, stageMetrics, validWav, wav, WAV_HEADER_BYTES } from "./diagnosis-phone-audio";
import { DIAGNOSIS_LIMITS as LIMITS, DIAGNOSIS_PROCESSING as MODES, DIAGNOSIS_LEGACY_PROCESSING as LEGACY_MODES, DIAGNOSIS_CAPTURE_ISSUES as ISSUES, DIAGNOSIS_PHONE_STAGES as STAGES } from "../shared/recognition-diagnostics";
import type {
  DiagnosisCapture, DiagnosisCaptureInput, DiagnosisCaptureIssue, DiagnosisComparison,
  DiagnosisPhoneStage, DiagnosisPhoneStageMetrics, DiagnosisPhoneTelemetry, DiagnosisProcessing, DiagnosisRecognitionVariant, DiagnosisRecord, DiagnosisSettings, DiagnosisSummary,
  DiagnosisTranscript, DiagnosisTranscriptInput,
} from "../shared/recognition-diagnostics";

export type RecognitionDiagnosticsErrorCode = "INVALID_ID" | "INVALID_CAPTURE" | "INVALID_SETTINGS" |
  "INVALID_RESULT" | "INVALID_TEXT" | "NOT_FOUND" | "CORRUPT_RECORD" | "UNSAFE_PATH" | "EXPORT_EXISTS" | "STORAGE_ERROR";

export class RecognitionDiagnosticsError extends Error {
  constructor(public readonly code: RecognitionDiagnosticsErrorCode, message: string) {
    super(message);
    this.name = "RecognitionDiagnosticsError";
  }
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TEMP = /^\.metadata-[0-9a-f-]{36}\.tmp$/;
const CAPTURE_KEYS = ["sampleRate", "channels", "bitsPerSample", "frameCount", "sampleCount", "droppedFrames", "droppedSamples"] as const;
const SAFE_ERROR = "识别失败，请检查当前服务配置后重试。";
// Serialize factories sharing a root in this process, including reads versus retention/deletion.
const queues = new Map<string, Promise<unknown>>();
// Recognition has a 180-second deadline; allow a bounded 15 seconds to persist its outcome.
export const DIAGNOSIS_RETENTION_HOLD_MS = 195_000;
// Temporary process-local holds protect active recognition without blocking storage reads.
const retentionHolds = new Map<string, Map<symbol, { id: string; until: number }>>();
function fail(code: RecognitionDiagnosticsErrorCode, message: string): never { throw new RecognitionDiagnosticsError(code, message); }
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const errno = (error: unknown, code: string): boolean => object(error) && error.code === code;

function validId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !ID.test(id)) fail("INVALID_ID", "诊断记录编号无效。");
}
function validMode(mode: unknown): asserts mode is DiagnosisProcessing {
  if (!MODES.includes(mode as DiagnosisProcessing)) fail("INVALID_RESULT", "不支持此音频处理方式。");
}
function identifier(value: unknown): string {
  // Identifiers only: reject endpoint URLs, query strings, authorization headers and access keys.
  if (typeof value !== "string" || value.length > 256 ||
    !/^[\p{L}\p{N}_.:/@+ -]*$/u.test(value) || /:\/\/|\bbearer\b|\bsk-/i.test(value)) {
    fail("INVALID_SETTINGS", "诊断设置中的服务、模型或处理方式无效，请仅传入名称。");
  }
  return value;
}
function settings(value: unknown, source: DiagnosisRecord["source"]): DiagnosisSettings {
  if (!object(value) || typeof value.quietMode !== "boolean" || typeof value.echoCancellation !== "boolean") {
    fail("INVALID_SETTINGS", "诊断采音设置无效。");
  }
  const recordedProcessing = identifier(value.processing);
  const processing = source === "phone" && !value.quietMode ? "raw" : recordedProcessing;
  const { comparisonPreset, fixedGainDb } = source === "phone"
    ? parsePhoneCaptureSettings({ comparisonPreset: value.comparisonPreset, fixedGainDb: value.fixedGainDb }).patch : {};
  return { quietMode: value.quietMode, echoCancellation: value.echoCancellation,
    processing, provider: identifier(value.provider), model: identifier(value.model),
    ...(comparisonPreset ? { comparisonPreset } : {}),
    ...(value.quietMode && processing === "highpass-fixed"
      ? source === "desktop" ? { fixedGainDb: typeof value.fixedGainDb === "number" && Number.isFinite(value.fixedGainDb) && value.fixedGainDb >= 0 && value.fixedGainDb <= 30
          ? value.fixedGainDb : DESKTOP_QUIET_FIXED_GAIN_DB }
        : comparisonPreset === "optimized" && fixedGainDb !== undefined ? { fixedGainDb } : {}
      : {}),
  };
}
function capture(value: unknown): DiagnosisCapture {
  if (value === undefined) return {};
  if (!object(value)) fail("INVALID_CAPTURE", "诊断采音信息无效。");
  const result: DiagnosisCapture = {};
  for (const key of CAPTURE_KEYS) {
    const n = value[key];
    if (n !== undefined) {
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) fail("INVALID_CAPTURE", "诊断采音统计必须是非负整数。");
      result[key] = n;
    }
  }
  for (const key of ["requested", "actual"] as const) {
    const constraints = value[key];
    if (constraints !== undefined) {
      if (!object(constraints)) fail("INVALID_CAPTURE", "采音约束信息无效。");
      const clean: NonNullable<DiagnosisCapture["actual"]> = {};
      for (const flag of ["echoCancellation", "noiseSuppression", "autoGainControl"] as const) {
        if (typeof constraints[flag] === "boolean") clean[flag] = constraints[flag];
      }
      if (key === "actual") {
        for (const numeric of ["sampleRate", "channelCount"] as const) {
          const n = constraints[numeric];
          if (n !== undefined) {
            if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) fail("INVALID_CAPTURE", "实际采音格式信息无效。");
            clean[numeric] = n;
          }
        }
      }
      result[key] = clean;
    }
  }
  for (const key of ["contextSampleRate", "streamReadyMs", "firstPacketMs", "firstSampleEstimateMs"] as const) {
    const n = value[key];
    if (n !== undefined) {
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) fail("INVALID_CAPTURE", "采音采样率或耗时信息无效。");
      result[key] = n;
    }
  }
  if (typeof value.drained === "boolean") result.drained = value.drained;
  if (value.issue !== undefined) result.issue = ISSUES.includes(value.issue as DiagnosisCaptureIssue) ? value.issue as DiagnosisCaptureIssue : "unknown";
  return result;
}
function text(value: unknown): string {
  if (typeof value !== "string" || value.length > LIMITS.maxTextCharacters * 2 || Array.from(value).length > LIMITS.maxTextCharacters) {
    fail("INVALID_TEXT", `对照文字最多支持 ${LIMITS.maxTextCharacters} 个字符。`);
  }
  return value;
}

/** Strict comparison: punctuation, spaces, case, Chinese numbers and Arabic digits all differ. */
export function compareDiagnosisText(reference: string, hypothesis: string): DiagnosisComparison {
  const a = Array.from(text(reference)), b = Array.from(text(hypothesis));
  let previous = Uint16Array.from({ length: b.length + 1 }, (_, i) => i);
  let current = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [previous, current] = [current, previous];
  }
  const distance = previous[b.length]!;
  return { distance, referenceLength: a.length, hypothesisLength: b.length,
    cer: a.length ? distance / a.length : null, exactMatch: distance === 0 };
}
function transcript(value: unknown, expected: string): DiagnosisTranscript {
  if (!object(value) || typeof value.elapsedMs !== "number" || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 ||
    value.elapsedMs > 24 * 60 * 60 * 1000 || (value.text === undefined) === (value.error === undefined) ||
    (value.error !== undefined && (typeof value.error !== "string" || !value.error.trim()))) {
    fail("INVALID_RESULT", "识别结果无效：请提供文字或错误，以及有效耗时。");
  }
  const result: DiagnosisTranscript = {
    elapsedMs: value.elapsedMs, provider: identifier(value.provider), model: identifier(value.model), updatedAt: new Date().toISOString(),
  };
  if (value.text !== undefined) {
    result.text = text(value.text);
    result.comparison = compareDiagnosisText(expected, result.text);
  } else {
    // Provider exceptions can echo Authorization, API keys or credential-bearing URLs. Never persist them.
    result.error = SAFE_ERROR;
  }
  return result;
}
const EXPORT_STAGES: Record<DiagnosisPhoneStage, string> = {
  stage1: "stage1_phone_raw.wav", stage2: "stage2_phone_presend.wav", stage3: "stage3_pc_received.wav",
  stage4: "stage4_post_quiet.wav", stage5: "stage5_to_asr.wav",
};
const NATIVE_WAV = "stage1_phone_raw_native.wav";
const ASR_WAV = /^stage5-([0-9a-f-]{36})\.wav$/;
const PHONE_FILES = Symbol("diagnosis phone storage files");
interface PhoneFiles {
  native?: { sampleCount: number; sampleRate: number };
  asr?: string;
}
// Private storage manifest. Immutable ASR file generations let metadata.json atomically
// switch which audio is visible without risking a metadata/WAV mismatch on rename failure.
type StoredRecord = DiagnosisRecord & { [PHONE_FILES]?: PhoneFiles };
const fileBytes = (samples: number) => WAV_HEADER_BYTES + samples * 2;
const finite = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
const integer = (v: unknown, min: number, max: number): v is number => finite(v, min, max) && Number.isSafeInteger(v);
function managedName(name: string): boolean {
  const asr = ASR_WAV.exec(name);
  return name === "metadata.json" || TEMP.test(name) || MODES.some(mode => name === `${mode}.wav`) ||
    name === EXPORT_STAGES.stage1 || name === EXPORT_STAGES.stage4 || name === NATIVE_WAV || !!(asr && ID.test(asr[1]!));
}
function snapshotFrames(value: unknown, maxSamples = Number(LIMITS.maxSamples)) {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.maxFrames) fail("INVALID_CAPTURE", "采音数据无效，请重新录音。");
  let samples = 0;
  for (const frame of value) {
    if (!(frame instanceof Int16Array) || frame.buffer instanceof SharedArrayBuffer) fail("INVALID_CAPTURE", "采音必须是独占内存的 16 位单声道 PCM。");
    samples += frame.length;
    if (samples > maxSamples) fail("INVALID_CAPTURE", `诊断录音超过采样上限（${maxSamples} 个样本）。`);
  }
  if (!samples) fail("INVALID_CAPTURE", "录音为空，请录音后再保存诊断。");
  return { frames: value.map(frame => new Int16Array(frame)), samples };
}
function deviceText(value: unknown, max: number, userAgent = false): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > max ||
    !/^[\p{L}\p{N}_.+ /();,-]+$/u.test(value) || /\b(?:bearer|authorization|api[-_ ]?key|access[-_ ]?token|sk-|x-amz-)\b/i.test(value) ||
    (userAgent && !/^Mozilla\/\d/i.test(value)) || (!userAgent && /[/();,]/.test(value))) return undefined;
  return value.trim();
}
function phoneTelemetry(value: unknown): DiagnosisPhoneTelemetry | undefined {
  if (!object(value)) return undefined;
  const result: DiagnosisPhoneTelemetry = {};
  for (const key of ["frames", "droppedFrames", "outOfOrderFrames", "gapCount", "bufferedAmountPeak", "disconnectCount"] as const) {
    const v = value[key];
    if (integer(v, 0, Number.MAX_SAFE_INTEGER)) result[key] = v;
  }
  for (const key of ["totalGapMs", "maxGapMs", "jitterP50Ms", "jitterP95Ms", "jitterMaxMs"] as const) {
    const v = value[key];
    if (finite(v, 0, 24 * 60 * 60 * 1000)) result[key] = v;
  }
  if (object(value.device)) {
    const device: NonNullable<DiagnosisPhoneTelemetry["device"]> = {};
    for (const [key, max] of [["userAgent", 512], ["model", 96], ["androidVersion", 32], ["webViewVersion", 32]] as const) {
      const v = deviceText(value.device[key], max, key === "userAgent");
      if (v !== undefined) device[key] = v;
    }
    if (Object.keys(device).length) result.device = device;
  }
  if (object(value.trackSettings)) {
    const track: NonNullable<DiagnosisPhoneTelemetry["trackSettings"]> = {};
    for (const key of ["echoCancellation", "noiseSuppression", "autoGainControl"] as const) {
      const v = value.trackSettings[key];
      if (typeof v === "boolean") track[key] = v;
    }
    for (const [key, max] of [["sampleRate", 192000], ["sampleSize", 64], ["channelCount", 32]] as const) {
      const v = value.trackSettings[key];
      if (integer(v, 1, max)) track[key] = v;
    }
    const { latency, volume } = value.trackSettings;
    if (finite(latency, 0, 60)) track.latency = latency;
    if (finite(volume, 0, 1)) track.volume = volume;
    if (Object.keys(track).length) result.trackSettings = track;
  }
  return Object.keys(result).length ? result : undefined;
}
function loadPhone(value: unknown, manifest: unknown, record: StoredRecord): void {
  if (value === undefined && manifest === undefined) return; // Existing schema v1 records.
  if (record.source !== "phone" || !object(value) || !object(value.stages) || (manifest !== undefined && !object(manifest))) throw new Error();
  const stages: NonNullable<DiagnosisRecord["phone"]>["stages"] = {};
  for (const stage of STAGES) {
    const m = value.stages[stage];
    if (m === undefined) continue;
    if (!object(m) || m.sampleRate !== PCM_RATE || !integer(m.sampleCount, 1, LIMITS.maxSamples) ||
      (stage === "stage1" && m.sampleCount > LIMITS.maxPhoneRawSeconds * PCM_RATE) ||
      ((stage === "stage2" || stage === "stage3" || (stage === "stage4" && !record.settings.quietMode)) && m.sampleCount !== record.sampleCount) ||
      !finite(m.peak, 0, 1) || !finite(m.rms, 0, m.peak) || !finite(m.gainDb, -100, 100) ||
      !integer(m.clippedSamples, 0, m.sampleCount) || !finite(m.spectralCentroidHz, 0, PCM_RATE / 2) ||
      !finite(m.energyAbove4kRatio, 0, 1)) throw new Error();
    stages[stage] = { sampleRate: PCM_RATE, sampleCount: m.sampleCount, peak: m.peak, rms: m.rms, gainDb: m.gainDb,
      clippedSamples: m.clippedSamples, spectralCentroidHz: m.spectralCentroidHz, energyAbove4kRatio: m.energyAbove4kRatio };
  }
  // Alias metadata must agree as well as aliasing the same PCM file.
  if (JSON.stringify(stages.stage2) !== JSON.stringify(stages.stage3) ||
    (!record.settings.quietMode && JSON.stringify(stages.stage4) !== JSON.stringify(stages.stage3))) throw new Error();
  const files: PhoneFiles = {};
  if (object(manifest) && manifest.native !== undefined) {
    const m = manifest.native;
    if (!stages.stage1 || !object(m) || !integer(m.sampleRate, MIN_NATIVE_RATE, MAX_NATIVE_RATE) || m.sampleRate === PCM_RATE ||
      !integer(m.sampleCount, 1, m.sampleRate * LIMITS.maxPhoneRawSeconds) ||
      Math.max(1, Math.round(m.sampleCount * PCM_RATE / m.sampleRate)) !== stages.stage1.sampleCount) throw new Error();
    files.native = { sampleCount: m.sampleCount, sampleRate: m.sampleRate };
  }
  if (object(manifest) && manifest.asr !== undefined) {
    if (typeof manifest.asr !== "string" || !ID.test(manifest.asr) || !stages.stage5) throw new Error();
    files.asr = manifest.asr;
  } else if (stages.stage5) throw new Error();
  if (files.native || files.asr) record[PHONE_FILES] = files;
  const telemetry = phoneTelemetry(value.telemetry);
  record.phone = { stages, ...(telemetry ? { telemetry } : {}) };
  if (value.profileTranscript !== undefined) {
    const saved = value.profileTranscript;
    if (!stages.stage4 || !object(saved) || !timestamp(saved.updatedAt)) throw new Error();
    record.phone.profileTranscript = { ...transcript(saved, record.expectedText), updatedAt: saved.updatedAt };
  }
}
function phoneProfile(record: StoredRecord): NonNullable<DiagnosisRecord["phone"]> {
  if (!record.phone?.stages.stage4) fail("NOT_FOUND", "这条记录没有手机阶段 4 音频，请重新采集手机诊断。");
  return record.phone;
}
function storedAudioBytes(record: StoredRecord): number {
  const stages = record.phone?.stages, native = record[PHONE_FILES]?.native;
  return MODES.filter(mode => record.levels[mode]).length * fileBytes(record.sampleCount) + (stages?.stage1 ? fileBytes(stages.stage1.sampleCount) : 0) +
    (record.settings.quietMode && stages?.stage4 ? fileBytes(stages.stage4.sampleCount) : 0) +
    (stages?.stage5 ? fileBytes(stages.stage5.sampleCount) : 0) + (native ? fileBytes(native.sampleCount) : 0);
}
function encode(record: StoredRecord, audioBytes = storedAudioBytes(record), exporting = false): string {
  // totalBytes includes metadata itself; converge after changes in the number of digits.
  const manifest = exporting ? undefined : record[PHONE_FILES];
  for (let i = 0; i < 5; i++) {
    const json = JSON.stringify({ ...record, ...(manifest ? { phoneFiles: manifest } : {}) });
    const bytes = Buffer.byteLength(json);
    if (bytes > LIMITS.maxMetadataBytes) fail("INVALID_TEXT", "诊断记录文字过多，无法保存。");
    if (record.totalBytes === audioBytes + bytes) return json;
    record.totalBytes = audioBytes + bytes;
  }
  fail("STORAGE_ERROR", "无法计算诊断记录大小。");
}
function timestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value));
}

export interface RecognitionDiagnostics {
  saveCapture(input: DiagnosisCaptureInput): Promise<DiagnosisRecord>;
  list(): Promise<DiagnosisSummary[]>;
  holdRecord(id: string): Promise<() => Promise<void>>;
  get(id: string): Promise<DiagnosisRecord>;
  readWav(id: string, processing: DiagnosisProcessing): Promise<Buffer>;
  readPhoneStage(id: string, stage: DiagnosisPhoneStage): Promise<Buffer>;
  /** Explicit ASR test only; frames must be the exact PCM passed to the ASR runner. */
  savePhoneAsrInput(id: string, frames: Int16Array[], mode: DiagnosisRecognitionVariant): Promise<void>;
  exportRecord(id: string, parentDir: string, destination?: string): Promise<string>;
  updateTranscript(id: string, processing: DiagnosisRecognitionVariant, result: DiagnosisTranscriptInput): Promise<DiagnosisRecord>;
  updateExpectedText(id: string, text: string): Promise<DiagnosisRecord>;
  remove(id: string): Promise<void>;
}

/** Explicit local storage only. Importing/constructing this factory performs no I/O or Electron initialization.
 * Callers own capture arming, resampling, ASR invocation and suppression of polish/cursor output.
 * Use one app process per root; the queue does not implement a cross-process filesystem lock.
 */
export function createRecognitionDiagnostics(rootDir: string): RecognitionDiagnostics {
  if (typeof rootDir !== "string" || !rootDir.trim()) fail("UNSAFE_PATH", "诊断存储目录无效。");
  const root = resolve(rootDir);
  const queueKey = process.platform === "win32" ? root.toLowerCase() : root;

  async function directory(path: string): Promise<void> {
    const stat = await fs.lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail("UNSAFE_PATH", "诊断目录不安全，不能使用符号链接或目录联接。");
  }
  async function directoryTree(path: string, create = false): Promise<void> {
    const parent = dirname(path);
    if (parent !== path) await directoryTree(parent, create);
    try { await directory(path); }
    catch (error) {
      if (!create || parent === path || !errno(error, "ENOENT")) throw error;
      try { await fs.mkdir(path, { mode: 0o700 }); }
      catch (mkdirError) { if (!errno(mkdirError, "EEXIST")) throw mkdirError; }
      await directory(path);
    }
  }
  function run<T>(operation: () => Promise<T>): Promise<T> {
    const previous = queues.get(queueKey) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      try { await directoryTree(root, true); return await operation(); }
      catch (error) {
        if (error instanceof RecognitionDiagnosticsError) throw error;
        if (errno(error, "ENOENT")) fail("NOT_FOUND", "诊断记录不存在或已按保留策略清理。");
        fail("STORAGE_ERROR", "无法读写本地诊断记录，请检查磁盘空间和目录权限。");
      }
    });
    queues.set(queueKey, pending);
    void pending.finally(() => { if (queues.get(queueKey) === pending) queues.delete(queueKey); }).catch(() => undefined);
    return pending;
  }
  async function recordDirectory(id: string): Promise<string> {
    validId(id);
    const dir = join(root, id);
    await directory(dir);
    return dir;
  }
  async function readFile(path: string, max: number): Promise<Buffer> {
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail("UNSAFE_PATH", "诊断文件不安全，不能读取链接文件。");
    if (stat.size > max) fail("CORRUPT_RECORD", "诊断文件过大或已损坏。");
    const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const opened = await handle.stat();
      if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size || opened.nlink !== 1) {
        fail("UNSAFE_PATH", "诊断文件已变化，请重试。");
      }
      // Bounded read even if another process extends the file after stat.
      const buffer = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) fail("CORRUPT_RECORD", "诊断文件长度异常。");
      return buffer.subarray(0, offset);
    } finally { await handle.close(); }
  }
  async function readAudio(dir: string, name: string, samples: number, rate = PCM_RATE): Promise<Buffer> {
    const buffer = await readFile(join(dir, name), fileBytes(samples));
    if (!validWav(buffer, samples, rate)) fail("CORRUPT_RECORD", "诊断音频已损坏，请重新采集。");
    return buffer;
  }
  function stageStorageName(record: StoredRecord, stage: DiagnosisPhoneStage): string {
    if (stage === "stage2" || stage === "stage3" || (stage === "stage4" && !record.settings.quietMode)) return "raw.wav";
    if (stage === "stage5") return `stage5-${record[PHONE_FILES]!.asr!}.wav`;
    return EXPORT_STAGES[stage];
  }
  async function readStage(dir: string, record: StoredRecord, stage: DiagnosisPhoneStage): Promise<Buffer> {
    const metrics = record.phone?.stages[stage];
    if (!metrics) fail("NOT_FOUND", "此手机音频阶段未采集。");
    return readAudio(dir, stageStorageName(record, stage), metrics.sampleCount, metrics.sampleRate);
  }
  async function load(id: string): Promise<StoredRecord> {
    const dir = await recordDirectory(id);
    const buffer = await readFile(join(dir, "metadata.json"), LIMITS.maxMetadataBytes);
    try {
      const value: unknown = JSON.parse(buffer.toString("utf8"));
      if (!object(value) || value.schemaVersion !== 1 || value.id !== id || !timestamp(value.createdAt) ||
        Date.parse(value.createdAt) > Date.now() + 60_000 || (value.source !== "phone" && value.source !== "desktop") ||
        value.sampleRate !== 16000 || value.bitsPerSample !== 16 || value.channels !== 1 ||
        typeof value.sampleCount !== "number" || !Number.isSafeInteger(value.sampleCount) || value.sampleCount < 1 ||
        value.sampleCount > LIMITS.maxSamples || value.durationMs !== value.sampleCount / 16 ||
        !object(value.levels) || !object(value.transcripts)) throw new Error();
      const expectedText = text(value.expectedText);
      const storedLevels = {} as DiagnosisRecord["levels"];
      const transcripts: DiagnosisRecord["transcripts"] = {};
      for (const mode of MODES) {
        const level = value.levels[mode];
        // Optional, additive track: do not invalidate or rewrite old three-track records.
        if ((mode === "stream-replica" || mode === "highpass-gain-streaming") && level === undefined) continue;
        if (!object(level) || typeof level.peak !== "number" || !Number.isFinite(level.peak) || level.peak < 0 || level.peak > 1 ||
          typeof level.rms !== "number" || !Number.isFinite(level.rms) || level.rms < 0 || level.rms > level.peak ||
          typeof level.gainDb !== "number" || !Number.isFinite(level.gainDb) || Math.abs(level.gainDb) > 100 ||
          typeof level.clippedSamples !== "number" || !Number.isInteger(level.clippedSamples) || level.clippedSamples < 0 ||
          level.clippedSamples > value.sampleCount || (mode === "raw" && level.gainDb !== 0)) throw new Error();
        storedLevels[mode] = { peak: level.peak, rms: level.rms, gainDb: level.gainDb, clippedSamples: level.clippedSamples };
        const saved = value.transcripts[mode];
        if (saved !== undefined) {
          if (!object(saved) || !timestamp(saved.updatedAt)) throw new Error();
          transcripts[mode] = { ...transcript(saved, expectedText), updatedAt: saved.updatedAt };
        }
      }
      const result: StoredRecord = { schemaVersion: 1, id, createdAt: value.createdAt, source: value.source,
        durationMs: value.sampleCount / 16, sampleRate: 16000, bitsPerSample: 16, channels: 1, sampleCount: value.sampleCount,
        settings: settings(value.settings, value.source), capture: capture(value.capture), levels: storedLevels, transcripts, expectedText, totalBytes: 0 };
      loadPhone(value.phone, value.phoneFiles, result);
      return result;
    } catch { fail("CORRUPT_RECORD", "诊断记录信息已损坏，可删除后重新采集。"); }
  }
  async function metadata(record: StoredRecord, json = encode(record)): Promise<void> {
    const dir = await recordDirectory(record.id);
    const temp = join(dir, `.metadata-${randomUUID()}.tmp`);
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      try { await handle.writeFile(json, "utf8"); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temp, join(dir, "metadata.json"));
    } catch (error) {
      await fs.unlink(temp).catch(cleanup => { if (!errno(cleanup, "ENOENT")) throw cleanup; });
      throw error;
    }
  }
  async function discard(id: string): Promise<void> {
    let dir: string;
    try { dir = await recordDirectory(id); } catch (error) { if (errno(error, "ENOENT")) return; throw error; }
    const entries = await fs.readdir(dir, { withFileTypes: true });
    // No recursive deletion. Unknown files/dirs are never followed or removed.
    for (const entry of entries) {
      if (!entry.isFile() || !managedName(entry.name)) {
        fail("UNSAFE_PATH", "诊断目录含有未知文件或链接，已停止删除。");
      }
    }
    for (const entry of entries) await fs.unlink(join(dir, entry.name));
    await fs.rmdir(dir);
  }
  async function inventory(): Promise<{ record: StoredRecord; bytes: number }[]> {
    const result: { record: StoredRecord; bytes: number }[] = [];
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!ID.test(entry.name)) continue;
      const record = await load(entry.name);
      const dir = await recordDirectory(record.id);
      let bytes = 0;
      for (const file of await fs.readdir(dir, { withFileTypes: true })) {
        if (!file.isFile() || !managedName(file.name)) {
          fail("UNSAFE_PATH", "诊断目录含有未知文件或链接。");
        }
        const stat = await fs.lstat(join(dir, file.name));
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail("UNSAFE_PATH", "诊断文件不安全。");
        bytes += stat.size;
      }
      record.totalBytes = bytes;
      result.push({ record, bytes });
    }
    return result.sort((a, b) => a.record.createdAt.localeCompare(b.record.createdAt) || a.record.id.localeCompare(b.record.id));
  }
  function heldIds(): Set<string> {
    const holds = retentionHolds.get(queueKey);
    const held = new Set<string>();
    if (holds) {
      const now = performance.now();
      for (const [token, hold] of holds) {
        if (hold.until <= now) holds.delete(token);
        else held.add(hold.id);
      }
      if (!holds.size) retentionHolds.delete(queueKey);
    }
    return held;
  }
  async function retain(protectedId?: string, projectedDelta = 0): Promise<StoredRecord[]> {
    const protectedIds = heldIds();
    if (protectedId) protectedIds.add(protectedId);
    const entries = await inventory();
    const remaining: typeof entries = [], evictions: typeof entries = [];
    for (const entry of entries) {
      if (!protectedIds.has(entry.record.id) && Date.now() - Date.parse(entry.record.createdAt) >= LIMITS.maxAgeMs) evictions.push(entry);
      else remaining.push(entry);
    }
    let bytes = remaining.reduce((sum, entry) => sum + entry.bytes, projectedDelta);
    while (remaining.length > LIMITS.maxRecords || bytes > LIMITS.maxTotalBytes) {
      const index = remaining.findIndex(entry => !protectedIds.has(entry.record.id));
      if (index < 0) fail("CORRUPT_RECORD", "诊断记录超过本地存储上限。");
      const [oldest] = remaining.splice(index, 1);
      evictions.push(oldest!);
      bytes -= oldest!.bytes;
    }
    for (const entry of evictions) await discard(entry.record.id);
    return remaining.map(entry => entry.record);
  }
  async function existing(id: string): Promise<StoredRecord> {
    const record = (await retain()).find(entry => entry.id === id);
    if (!record) fail("NOT_FOUND", "诊断记录不存在或已按保留策略清理。");
    return record;
  }

  return {
    async saveCapture(input) {
      if (!object(input) || (input.source !== "phone" && input.source !== "desktop")) fail("INVALID_CAPTURE", "采音数据无效，请重新录音。");
      // Snapshot before waiting on disk so caller mutation cannot change the diagnostic evidence.
      const { frames, samples } = snapshotFrames(input.frames);
      const source = input.source;
      const safeSettings = settings(input.settings, source), safeCapture = capture(input.capture);
      const phone = source === "phone" ? input.phone : undefined;
      if (phone !== undefined && !object(phone)) fail("INVALID_CAPTURE", "手机诊断采音数据无效。");
      const rawRate = phone?.rawSampleRate === undefined ? PCM_RATE : phone.rawSampleRate;
      if (phone?.rawFrames !== undefined && !integer(rawRate, MIN_NATIVE_RATE, MAX_NATIVE_RATE)) fail("INVALID_CAPTURE", "手机原始音频采样率无效。");
      const worklet = phone?.rawFrames === undefined ? undefined : snapshotFrames(phone.rawFrames, rawRate * LIMITS.maxPhoneRawSeconds);
      const postQuiet = !safeSettings.quietMode || phone?.postQuietFrames === undefined ? undefined : snapshotFrames(phone.postQuietFrames);
      const gain = postQuiet && phone?.postQuietGainDb !== undefined ? phone.postQuietGainDb : 0;
      if (!finite(gain, -100, 100)) fail("INVALID_CAPTURE", "手机轻声处理增益无效。");
      const telemetry = phoneTelemetry(phone?.telemetry);
      return run(async () => {
        await retain();
        const record: StoredRecord = { schemaVersion: 1, id: randomUUID(), createdAt: new Date().toISOString(), source,
          sampleRate: 16000, bitsPerSample: 16, channels: 1, sampleCount: samples, durationMs: samples / 16,
          settings: safeSettings, capture: safeCapture, levels: {} as DiagnosisRecord["levels"], transcripts: {}, expectedText: "", totalBytes: 0 };
        const dir = join(root, record.id);
        await fs.mkdir(dir, { mode: 0o700 });
        try {
          for (const mode of LEGACY_MODES) {
            const enhanced = enhanceQuietAudio(frames, mode);
            record.levels[mode] = levels(enhanced.frames, enhanced.gainDb);
            await fs.writeFile(join(dir, `${mode}.wav`), wav(enhanced.frames, samples), { flag: "wx", mode: 0o600 });
          }
          if (source === "desktop") {
            // Keep an explicit legacy-adaptive streaming comparison even after switching
            // the live desktop default to fixed gain. Includes the production tail flush.
            const adaptive = renderQuietAudio(frames, "highpass-gain", true);
            const rawLevels = record.levels.raw;
            const adaptiveLevels = levels(adaptive.frames, 0);
            adaptiveLevels.gainDb = rawLevels.rms > 0 && adaptiveLevels.rms > 0
              ? 20 * Math.log10(adaptiveLevels.rms / rawLevels.rms) : 0;
            record.levels["highpass-gain-streaming"] = adaptiveLevels;
            await fs.writeFile(join(dir, "highpass-gain-streaming.wav"), wav(adaptive.frames, samples), { flag: "wx", mode: 0o600 });
            const mode = safeSettings.quietMode ? safeSettings.processing : "raw";
            if (!["raw", "gain", "highpass", "highpass-gain", "highpass-fixed"].includes(mode)) {
              fail("INVALID_SETTINGS", "无法复刻此电脑音频处理方式。");
            }
            // Reuse the exact production renderer. Streaming providers use QuietAudioProcessor;
            // buffered providers keep their production utterance gain. Fixed gain always streams.
            const replica = renderQuietAudio(frames, mode as QuietProcessingMode,
              streamsQuietAudio(safeSettings.provider), safeSettings.fixedGainDb);
            record.levels["stream-replica"] = levels(replica.frames, replica.gainDb);
            await fs.writeFile(join(dir, "stream-replica.wav"), wav(replica.frames, samples), { flag: "wx", mode: 0o600 });
          }
          if (source === "phone") {
            // Successful strict-v2 captures arrive intact. No separate stage2 PCM is claimed
            // from a client: both sides of the transport resolve to this same raw input.
            const received = stageMetrics(frames, samples, 0);
            const stages: NonNullable<DiagnosisRecord["phone"]>["stages"] = { stage2: { ...received }, stage3: received };
            record.phone = { stages, ...(telemetry ? { telemetry } : {}) };
            if (!safeSettings.quietMode) stages.stage4 = { ...received };
            else if (postQuiet) {
              stages.stage4 = stageMetrics(postQuiet.frames, postQuiet.samples, gain);
              await fs.writeFile(join(dir, EXPORT_STAGES.stage4), wav(postQuiet.frames, postQuiet.samples), { flag: "wx", mode: 0o600 });
            }
            if (worklet) {
              let aligned = worklet;
              if (rawRate !== PCM_RATE) {
                const resampled = alignNativePcm(worklet.frames, worklet.samples, rawRate);
                aligned = { frames: [resampled], samples: resampled.length };
                record[PHONE_FILES] = { native: { sampleCount: worklet.samples, sampleRate: rawRate } };
                await fs.writeFile(join(dir, NATIVE_WAV), wav(worklet.frames, worklet.samples, rawRate), { flag: "wx", mode: 0o600 });
              }
              stages.stage1 = stageMetrics(aligned.frames, aligned.samples, 0);
              await fs.writeFile(join(dir, EXPORT_STAGES.stage1), wav(aligned.frames, aligned.samples), { flag: "wx", mode: 0o600 });
            }
          }
          await metadata(record);
          await retain(record.id);
          return record;
        } catch (error) { await discard(record.id); throw error; }
      });
    },
    list: () => run(async () => (await retain()).reverse().map(record => ({ id: record.id, createdAt: record.createdAt,
      source: record.source, durationMs: record.durationMs, settings: record.settings, levels: record.levels,
      transcripts: record.transcripts, expectedText: record.expectedText, totalBytes: record.totalBytes }))),
    async holdRecord(id) {
      validId(id);
      return run(async () => {
        await existing(id);
        const token = Symbol(id);
        const holds = retentionHolds.get(queueKey) ?? new Map<symbol, { id: string; until: number }>();
        holds.set(token, { id, until: performance.now() + DIAGNOSIS_RETENTION_HOLD_MS });
        retentionHolds.set(queueKey, holds);
        return () => run(async () => {
          holds.delete(token);
          if (!holds.size && retentionHolds.get(queueKey) === holds) retentionHolds.delete(queueKey);
        });
      });
    },
    async get(id) { validId(id); return run(() => existing(id)); },
    async readWav(id, processing) {
      validId(id); validMode(processing);
      return run(async () => {
        const record = await existing(id);
        if (!record.levels[processing]) fail("NOT_FOUND", "这条旧记录没有此音频版本，请重新采集电脑诊断。");
        return readAudio(await recordDirectory(id), `${processing}.wav`, record.sampleCount);
      });
    },
    async readPhoneStage(id, stage) {
      validId(id);
      if (!STAGES.includes(stage)) fail("INVALID_RESULT", "不支持此手机音频阶段。");
      return run(async () => {
        const record = await existing(id);
        return readStage(await recordDirectory(id), record, stage);
      });
    },
    async savePhoneAsrInput(id, frames, mode) {
      validId(id);
      let audio: ReturnType<typeof snapshotFrames> | undefined, inputError: unknown;
      try { if (mode !== "post-quiet") validMode(mode); audio = snapshotFrames(frames); }
      catch (error) { inputError = error; }
      return run(async () => {
        const record = await existing(id);
        if (record.source !== "phone") return;
        if (!audio) throw inputError;
        const dir = await recordDirectory(id);
        const variant = mode === "post-quiet" ? await readStage(dir, record, "stage4") : await readAudio(dir, `${mode}.wav`, record.sampleCount);
        const originalGain = mode === "post-quiet" ? phoneProfile(record).stages.stage4!.gainDb : record.levels[mode]?.gainDb ?? 0;
        const gainDb = matchesWav(audio.frames, audio.samples, variant) ? originalGain : 0;
        const next = randomUUID(), previous = record[PHONE_FILES]?.asr;
        const file = join(dir, `stage5-${next}.wav`);
        const previousFile = previous && join(dir, `stage5-${previous}.wav`);
        const oldWavBytes = previousFile ? await fs.lstat(previousFile).then(stat => stat.size, error => {
          if (errno(error, "ENOENT")) return 0;
          throw error;
        }) : 0;
        const oldMetadataBytes = (await fs.lstat(join(dir, "metadata.json"))).size;
        record.phone ??= { stages: {} };
        record.phone.stages.stage5 = stageMetrics(audio.frames, audio.samples, gainDb);
        record[PHONE_FILES] = { ...record[PHONE_FILES], asr: next };
        const json = encode(record);
        const delta = fileBytes(audio.samples) - oldWavBytes + Buffer.byteLength(json) - oldMetadataBytes;
        // Enforce the committed footprint before replacing metadata, so retention failure
        // cannot leave a visible new stage 5 after this API reports failure.
        await retain(id, delta);
        const handle = await fs.open(file, "wx", 0o600);
        try {
          try { await handle.writeFile(wav(audio.frames, audio.samples)); await handle.sync(); }
          finally { await handle.close(); }
          await metadata(record, json);
        } catch (error) {
          await fs.unlink(file).catch(cleanup => { if (!errno(cleanup, "ENOENT")) throw cleanup; });
          throw error;
        }
        // Metadata is committed. If an old generation is locked, keep counting those
        // bytes in inventory rather than reporting a failed save after commit.
        if (previousFile) await fs.unlink(previousFile).catch(() => undefined);
      });
    },
    async exportRecord(id, parentDir, destination) {
      validId(id);
      if (typeof parentDir !== "string" || !isAbsolute(parentDir)) fail("UNSAFE_PATH", "请选择已存在的诊断导出目录。");
      const parent = resolve(parentDir);
      const relativeParent = relative(root, parent);
      // An export inside the managed store could poison the retention inventory.
      if (!relativeParent || (!isAbsolute(relativeParent) && relativeParent !== ".." && !relativeParent.startsWith(`..${sep}`))) {
        fail("UNSAFE_PATH", "请选择诊断存储以外的导出目录。");
      }
      if (destination !== undefined && (!isAbsolute(destination) || resolve(destination) === parent || resolve(join(destination, "..")) !== parent)) {
        fail("UNSAFE_PATH", "Export destination must be a direct child of its parent.");
      }
      return run(async () => {
        await directoryTree(parent);
        const record = await existing(id), dir = await recordDirectory(id);
        const files = new Map<string, Buffer>();
        for (const mode of MODES) if (record.levels[mode]) files.set(`${mode}.wav`, await readAudio(dir, `${mode}.wav`, record.sampleCount));
        for (const stage of STAGES) {
          if (!record.phone?.stages[stage]) continue;
          const name = stageStorageName(record, stage);
          files.set(EXPORT_STAGES[stage], files.get(name) ?? await readStage(dir, record, stage));
        }
        const native = record[PHONE_FILES]?.native;
        if (native) files.set(NATIVE_WAV, await readAudio(dir, NATIVE_WAV, native.sampleCount, native.sampleRate));
        const bytes = Array.from(files.values()).reduce((sum, buffer) => sum + buffer.length, 0);
        // Only export reconstructed, allowlisted metadata (never copy on-disk JSON verbatim).
        files.set("metadata.json", Buffer.from(encode(record, bytes, true)));
        const dest = destination ?? await fs.mkdtemp(join(parent, "qingshuo-diagnosis-"));
        if (destination !== undefined) {
          try { await fs.mkdir(dest, { mode: 0o700 }); }
          catch (error) {
            if (errno(error, "EEXIST")) fail("EXPORT_EXISTS", "Diagnostics export destination already exists.");
            throw error;
          }
        }
        const written: string[] = [];
        try {
          for (const [name, data] of files) {
            const path = join(dest, name), handle = await fs.open(path, "wx", 0o600);
            written.push(path);
            try { await handle.writeFile(data); }
            finally { await handle.close(); }
          }
        } catch (error) {
          for (const path of written) await fs.unlink(path);
          await fs.rmdir(dest);
          throw error;
        }
        return dest;
      });
    },
    async updateTranscript(id, processing, result) {
      validId(id); if (processing !== "post-quiet") validMode(processing);
      const safeResult = transcript(result, "");
      return run(async () => {
        const record = await existing(id);
        if (safeResult.text !== undefined) safeResult.comparison = compareDiagnosisText(record.expectedText, safeResult.text);
        if (processing === "post-quiet") phoneProfile(record).profileTranscript = safeResult;
        else record.transcripts[processing] = safeResult;
        await metadata(record);
        await retain(id);
        return record;
      });
    },
    async updateExpectedText(id, value) {
      validId(id); const expected = text(value);
      return run(async () => {
        const record = await existing(id);
        record.expectedText = expected;
        for (const result of [...Object.values(record.transcripts), record.phone?.profileTranscript]) {
          if (result?.text !== undefined) result.comparison = compareDiagnosisText(expected, result.text);
        }
        await metadata(record);
        await retain(id);
        return record;
      });
    },
    async remove(id) { validId(id); return run(() => discard(id)); },
  };
}



