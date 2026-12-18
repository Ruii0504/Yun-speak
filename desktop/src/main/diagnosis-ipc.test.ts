import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Settings } from "../shared/types";
import { DIAGNOSIS_LIMITS, DIAGNOSIS_PHONE_STAGES, DIAGNOSIS_LEGACY_PROCESSING as DIAGNOSIS_PROCESSING, type DiagnosisRecord } from "../shared/recognition-diagnostics";
import { registerDiagnosisIpc } from "./diagnosis-ipc";
import { createRecognitionDiagnostics } from "./recognition-diagnostics";
import { enhanceQuietAudio } from "./quiet-audio";

vi.mock("./quiet-audio", async importOriginal => {
  const actual = await importOriginal<typeof import("./quiet-audio")>();
  return { ...actual, enhanceQuietAudio: vi.fn(actual.enhanceQuietAudio) };
});

// Keep the real Dictation/Electron/provider modules out of this IPC-only suite.
// The injected recognizeDiagnosis spy is the only simulated recognition boundary.
type Dependencies = Parameters<typeof registerDiagnosisIpc>[0];
type Listener = Parameters<Dependencies["handle"]>[1];
type DiagnosisAudio = Parameters<Dependencies["dictation"]["recognizeDiagnosis"]>[0];
const CHANNELS = ["status", "arm", "disarm", "list", "get", "audio", "stage-audio", "export", "exportDir", "pickExportDir", "recognize", "expected", "delete"];
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const IPC_SAFE_ERROR = "识别未完成，请检查模型配置和网络后重试；取消的识别不会输出文字。";
// Storage applies its own final error mask; assert both sides of this boundary.
const STORED_SAFE_ERROR = "识别失败，请检查当前服务配置后重试。";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function settings(patch: Partial<Settings> = {}): Settings {
  return {
    asrProvider: "openai", asrModel: "current-whisper", localModel: "base-q5_1",
    asrApiKey: "ipc-private-api-key", asrBaseUrl: "https://user:ipc-private-password@example.invalid/v1",
    seedAsrApiKey: "ipc-private-seed-key", seedAsrAccessToken: "ipc-private-access-token",
    seedAsrAppId: "ipc-private-app-id", seedAsrAuthMode: "api-key",
    seedAsrResourceId: "volc.seedasr.sauc.duration", doubaoAppKey: "ipc-private-doubao-key",
    polishApiKey: "ipc-private-polish-key", quietMode: true, quietProcessing: "highpass-gain",
    polishEnabled: true, autoPaste: true, language: "zh", hotwords: [], ...patch,
  } as Settings;
}

let root: string;
let record: DiagnosisRecord;
let currentSettings: Settings;
let busy: boolean;
let armed: boolean;
let micTesting: boolean;
let listeners: Map<string, Listener>;
let diagnostics: ReturnType<typeof createRecognitionDiagnostics>;
let dictation: {
  isBusy: ReturnType<typeof vi.fn<Dependencies["dictation"]["isBusy"]>>;
  diagnosisStatus: ReturnType<typeof vi.fn<Dependencies["dictation"]["diagnosisStatus"]>>;
  armDiagnosis: ReturnType<typeof vi.fn<Dependencies["dictation"]["armDiagnosis"]>>;
  recognizeDiagnosis: ReturnType<typeof vi.fn<Dependencies["dictation"]["recognizeDiagnosis"]>>;
};
let deps: Dependencies;
let fetcher: ReturnType<typeof vi.fn>;
let loadedFrames: Int16Array[][];

async function loadDiagnosisAudio(audio: DiagnosisAudio): Promise<Int16Array[]> {
  const frames = typeof audio === "function" ? await audio() : audio;
  loadedFrames.push(frames);
  return frames;
}

// Dictation reserves the session before loading audio; the provider only starts
// once the loader succeeds, matching the real recognition boundary.
function mockDiagnosisProvider() {
  const provider = vi.fn((_frames: Int16Array[]) => "识别结果123");
  dictation.recognizeDiagnosis.mockImplementation(async (audio, _settings, onPcm) => {
    const frames = await loadDiagnosisAudio(audio);
    const text = provider(frames);
    for (const frame of frames) onPcm?.(frame);
    return text;
  });
  return provider;
}

function pcm16le(samples: Int16Array): Buffer {
  const bytes = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) bytes.writeInt16LE(samples[i]!, i * 2);
  return bytes;
}

async function invoke(name: string, ...args: unknown[]): Promise<any> {
  const listener = listeners.get(`diagnosis:${name}`);
  if (!listener) throw new Error(`Missing test handler: ${name}`);
  return listener({}, ...args);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "diagnosis-ipc-test-"));
  diagnostics = createRecognitionDiagnostics(root);
  // Quiet, DC-offset PCM makes gain/highpass variants observably different from raw.
  const pcm = Int16Array.from({ length: 1600 }, (_, i) => Math.round(180 + 80 * Math.sin(i * 0.13)));
  pcm[0] = -32768; pcm[1] = 32767;
  record = await diagnostics.saveCapture({
    frames: [pcm.subarray(0, 731), pcm.subarray(731)], source: "phone",
    settings: { quietMode: true, echoCancellation: false, processing: "raw", provider: "local", model: "capture-model" },
  });
  for (const method of ["saveCapture", "list", "get", "readWav", "updateTranscript", "updateExpectedText", "remove"] as const) {
    vi.spyOn(diagnostics, method);
  }
  vi.mocked(enhanceQuietAudio).mockClear();
  currentSettings = settings(); busy = false; armed = false; micTesting = false;
  listeners = new Map();
  loadedFrames = [];
  dictation = {
    isBusy: vi.fn(() => busy),
    diagnosisStatus: vi.fn(() => ({ armed })),
    // Mirror only the documented dependency contract; do not load Dictation itself.
    armDiagnosis: vi.fn((value: boolean) => {
      if (busy) throw new Error("请先结束本次录音或识别，再设置诊断采集。");
      armed = value; return { armed };
    }),
    recognizeDiagnosis: vi.fn<Dependencies["dictation"]["recognizeDiagnosis"]>(async (audio, _settings, onPcm) => {
      for (const frame of await loadDiagnosisAudio(audio)) onPcm?.(frame);
      return "识别结果123";
    }),
  };
  deps = {
    handle: vi.fn((channel, listener) => {
      if (listeners.has(channel)) throw new Error(`Duplicate handler: ${channel}`);
      listeners.set(channel, listener);
    }),
    diagnostics, dictation, settings: vi.fn(() => currentSettings), microphoneTesting: vi.fn(() => micTesting), chooseExportDirectory: vi.fn(async () => undefined),
  };
  fetcher = vi.fn(() => { throw new Error("Unexpected real network request in IPC tests"); });
  vi.stubGlobal("fetch", fetcher);
  registerDiagnosisIpc(deps);
});

afterEach(async () => {
  vi.useRealTimers();
  expect(fetcher).not.toHaveBeenCalled();
  expect(enhanceQuietAudio).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // Delete only this suite's freshly-created temporary directory.
  if (!resolve(root).startsWith(resolve(join(tmpdir(), "diagnosis-ipc-test-")))) throw new Error("Unexpected test cleanup path");
  await rm(root, { recursive: true, force: true });
});

describe("diagnosis IPC registration and local actions", () => {
  it("reads the fixed path and picks a directory only on the secondary IPC", async () => {
    deps.getExportDirectory = vi.fn(() => "C:/exports");
    deps.pickExportDirectory = vi.fn(async () => "C:/selected");
    expect(await invoke("exportDir")).toBe("C:/exports");
    expect(deps.pickExportDirectory).not.toHaveBeenCalled();
    expect(await invoke("pickExportDir")).toBe("C:/selected");
    expect(deps.pickExportDirectory).toHaveBeenCalledTimes(1);
  });
  it("returns cancellation and propagates secondary picker failures", async () => {
    deps.pickExportDirectory = vi.fn(async () => undefined);
    expect(await invoke("pickExportDir")).toBeUndefined();
    deps.pickExportDirectory = vi.fn(async () => { throw new Error("cannot persist"); });
    await expect(invoke("pickExportDir")).rejects.toThrow("cannot persist");
  });

  it("registers exactly thirteen distinct channels without recognizing or reading storage", () => {
    expect([...listeners.keys()].sort()).toEqual(CHANNELS.map(name => `diagnosis:${name}`).sort());
    expect(deps.handle).toHaveBeenCalledTimes(CHANNELS.length);
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    expect(diagnostics.readWav).not.toHaveBeenCalled();
    expect(diagnostics.list).not.toHaveBeenCalled();
    expect(diagnostics.get).not.toHaveBeenCalled();
    expect(deps.settings).not.toHaveBeenCalled();
  });

  it("keeps all eight non-recognize actions local, including arming and replay", async () => {
    expect(await invoke("status")).toEqual({ armed: false });
    expect(await invoke("arm")).toEqual({ armed: true });
    expect(await invoke("disarm")).toEqual({ armed: false });
    expect((await invoke("list"))[0].id).toBe(record.id);
    expect(await invoke("get", record.id)).toEqual(record);
    const audio = await invoke("audio", record.id, "raw");
    expect(audio).toMatch(/^data:audio\/wav;base64,/);
    expect((await invoke("expected", record.id, "正确文字123")).expectedText).toBe("正确文字123");
    await invoke("delete", record.id);
    expect(await diagnostics.list()).toEqual([]);
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    expect(diagnostics.updateTranscript).not.toHaveBeenCalled();
    expect(diagnostics.saveCapture).not.toHaveBeenCalled();
    expect(deps.settings).not.toHaveBeenCalled();
  });

  it.each(DIAGNOSIS_PROCESSING)("replays the exact stored %s WAV", async mode => {
    const wav = await diagnostics.readWav(record.id, mode);
    vi.mocked(diagnostics.readWav).mockClear();
    expect(await invoke("audio", record.id, mode)).toBe(`data:audio/wav;base64,${wav.toString("base64")}`);
    expect(diagnostics.readWav).toHaveBeenCalledExactlyOnceWith(record.id, mode);
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
  });

  it("passes arm/disarm busy refusal through without reaching recognition", async () => {
    busy = true;
    await expect(invoke("arm")).rejects.toThrow("请先结束");
    await expect(invoke("disarm")).rejects.toThrow("请先结束");
    expect(armed).toBe(false);
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
  });

  it("refuses arming during microphone testing but allows disarming", async () => {
    armed = true; micTesting = true;
    await expect(invoke("arm")).rejects.toThrow("麦克风测试");
    expect(dictation.armDiagnosis).not.toHaveBeenCalled();
    expect(await invoke("disarm")).toEqual({ armed: false });
  });
});

describe("diagnosis IPC input boundaries", () => {
  it.each(["get", "audio", "stage-audio", "export", "recognize", "expected", "delete"])("rejects malformed IDs before %s accesses dependencies", async channel => {
    for (const id of [undefined, null, 7, {}, "", "../outside", "..\\outside", "a/b", "a\\b", "a%2fb", "a\0b", "a".repeat(81)]) {
      await expect(invoke(channel, id, channel === "expected" ? "文字" : "raw")).rejects.toThrow("编号无效");
    }
    for (const method of ["get", "readWav", "updateExpectedText", "remove", "updateTranscript"] as const) expect(diagnostics[method]).not.toHaveBeenCalled();
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    expect(deps.settings).not.toHaveBeenCalled();
  });

  it.each(["audio", "recognize"])("rejects unsupported variants for %s without reading or recognizing", async channel => {
    for (const mode of [undefined, null, 0, {}, "", "highpass", "RAW", "../raw", "raw.wav"]) {
      await expect(invoke(channel, record.id, mode)).rejects.toThrow("有效的录音版本");
    }
    expect(diagnostics.readWav).not.toHaveBeenCalled();
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
  });

  it("rejects non-text expected input without updating storage", async () => {
    for (const value of [undefined, null, 1, {}, ["text"]]) await expect(invoke("expected", record.id, value)).rejects.toThrow("必须是文本");
    expect(diagnostics.updateExpectedText).not.toHaveBeenCalled();
  });

  it.each(["busy", "armed", "microphone testing"])("refuses recognition when %s before reading PCM or settings", async state => {
    busy = state === "busy"; armed = state === "armed"; micTesting = state === "microphone testing";
    await expect(invoke("recognize", record.id, "raw")).rejects.toThrow(state === "microphone testing" ? "麦克风测试" : "请先结束");
    expect(diagnostics.readWav).not.toHaveBeenCalled();
    expect(deps.settings).not.toHaveBeenCalled();
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    expect(diagnostics.updateTranscript).not.toHaveBeenCalled();
  });
});

describe("diagnosis IPC recognition and persistence", () => {
  it.each(DIAGNOSIS_PROCESSING)("passes %s PCM samples unchanged and saves the current provider/model", async mode => {
    const wav = await diagnostics.readWav(record.id, mode);
    vi.mocked(diagnostics.readWav).mockClear();
    const originalWav = Buffer.from(wav);
    const expectedSamples = Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + 2 * i));
    vi.mocked(diagnostics.readWav).mockResolvedValueOnce(wav);
    const result = await invoke("recognize", record.id, mode) as DiagnosisRecord;
    expect(diagnostics.readWav).toHaveBeenCalledExactlyOnceWith(record.id, mode);
    expect(dictation.recognizeDiagnosis).toHaveBeenCalledTimes(1);
    const [audio, passedSettings] = dictation.recognizeDiagnosis.mock.calls[0]!;
    expect(audio).toBeTypeOf("function");
    expect(loadedFrames).toHaveLength(1);
    const frames = loadedFrames[0]!;
    expect(frames).toHaveLength(1);
    expect(frames[0]).toBeInstanceOf(Int16Array);
    expect(Array.from(frames[0]!)).toEqual(expectedSamples);
    expect(wav).toEqual(originalWav);
    expect(passedSettings).toEqual(currentSettings);
    expect(passedSettings).not.toBe(currentSettings);
    expect(diagnostics.updateTranscript).toHaveBeenCalledExactlyOnceWith(record.id, mode, {
      text: "识别结果123", elapsedMs: expect.any(Number), provider: "openai", model: "current-whisper",
    });
    expect(result.transcripts[mode]).toMatchObject({ text: "识别结果123", provider: "openai", model: "current-whisper" });
    expect(result.transcripts[mode]!.elapsedMs).toBeGreaterThanOrEqual(0);
    expect((await createRecognitionDiagnostics(root).get(record.id)).transcripts[mode]).toEqual(result.transcripts[mode]);
    expect(result.settings).toEqual(record.settings);
    for (const other of DIAGNOSIS_PROCESSING.filter(value => value !== mode)) expect(result.transcripts[other]).toBeUndefined();
  });

  it.each([
    ["seed-asr", "Seed-ASR 2.0"], ["local", "base-q5_1"], ["chatgpt", "ChatGPT"], ["doubao", "豆包网页"],
  ] as const)("records %s with its effective model label %s", async (provider, model) => {
    currentSettings.asrProvider = provider;
    const result = await invoke("recognize", record.id, "gain") as DiagnosisRecord;
    expect(result.transcripts.gain).toMatchObject({ provider, model, text: "识别结果123" });
  });

  it("snapshots provider/model before async WAV reading and ignores later settings replacement", async () => {
    const gate = deferred<Buffer>();
    const wav = await diagnostics.readWav(record.id, "raw");
    vi.mocked(diagnostics.readWav).mockReturnValueOnce(gate.promise);
    const pending = invoke("recognize", record.id, "raw");
    currentSettings.asrProvider = "local"; currentSettings.asrModel = "changed-model";
    currentSettings = settings({ asrProvider: "seed-asr" });
    gate.resolve(wav);
    const result = await pending as DiagnosisRecord;
    expect(dictation.recognizeDiagnosis.mock.calls[0]![1]).toMatchObject({ asrProvider: "openai", asrModel: "current-whisper" });
    expect(result.transcripts.raw).toMatchObject({ provider: "openai", model: "current-whisper" });
  });

  it.each(["", "  \n", "……！？", "🎙️"])("stores a safe failure when recognition returns no letters or digits: %j", async text => {
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => {
      await loadDiagnosisAudio(audio);
      return text;
    });
    const result = await invoke("recognize", record.id, "raw") as DiagnosisRecord;
    expect(result.transcripts.raw).toMatchObject({ error: STORED_SAFE_ERROR, provider: "openai", model: "current-whisper" });
    expect(result.transcripts.raw?.text).toBeUndefined();
    expect(diagnostics.updateTranscript).toHaveBeenCalledWith(record.id, "raw", expect.objectContaining({ error: IPC_SAFE_ERROR }));
  });

  it.each(["正常文字", "123", "日本語", "hello"])("accepts a meaningful result %j", async text => {
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => {
      await loadDiagnosisAudio(audio);
      return text;
    });
    expect((await invoke("recognize", record.id, "raw")).transcripts.raw.text).toBe(text);
  });

  it.each(["error", "string", "abort"])("never returns or persists provider credentials from a rejected %s", async kind => {
    const secrets = [currentSettings.asrApiKey, currentSettings.seedAsrApiKey, currentSettings.seedAsrAccessToken,
      currentSettings.seedAsrAppId, currentSettings.doubaoAppKey, currentSettings.polishApiKey, "ipc-private-password"];
    const body = `Authorization: Bearer ${secrets.join(" ")} ${currentSettings.asrBaseUrl}`;
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => {
      await loadDiagnosisAudio(audio);
      throw kind === "string" ? body : Object.assign(new Error(body), { name: kind === "abort" ? "AbortError" : "Error" });
    });
    const result = await invoke("recognize", record.id, "highpass-gain") as DiagnosisRecord;
    const payload = vi.mocked(diagnostics.updateTranscript).mock.calls[0]![2];
    expect(payload).toEqual({ error: IPC_SAFE_ERROR, elapsedMs: expect.any(Number), provider: "openai", model: "current-whisper" });
    expect(result.transcripts["highpass-gain"]).toMatchObject({ error: STORED_SAFE_ERROR, provider: "openai", model: "current-whisper" });
    expect(result.transcripts["highpass-gain"]?.text).toBeUndefined();
    const disk = await readFile(join(root, record.id, "metadata.json"), "utf8");
    expect((JSON.parse(disk) as DiagnosisRecord).transcripts["highpass-gain"]?.error).toBe(STORED_SAFE_ERROR);
    expect((await createRecognitionDiagnostics(root).get(record.id)).transcripts["highpass-gain"]).toEqual(result.transcripts["highpass-gain"]);
    expect(JSON.stringify(result)).not.toContain(IPC_SAFE_ERROR);
    expect(disk).not.toContain(IPC_SAFE_ERROR);
    for (const secret of secrets) {
      expect(JSON.stringify(payload)).not.toContain(secret);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(disk).not.toContain(secret);
    }
    expect(disk).not.toContain("example.invalid");
    expect(disk).not.toContain("Authorization");
  });
});

describe("diagnosis IPC recognition exclusion and cleanup", () => {
  it.each(["read", "recognize", "save"])("holds the lock during async %s, including same-record delete/expected", async stage => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const originalRead = diagnostics.readWav.bind(diagnostics);
    const originalUpdate = diagnostics.updateTranscript.bind(diagnostics);
    if (stage === "read") vi.mocked(diagnostics.readWav).mockImplementationOnce(async (...args) => { entered.resolve(); await release.promise; return originalRead(...args); });
    if (stage === "recognize") dictation.recognizeDiagnosis.mockImplementationOnce(async audio => { await loadDiagnosisAudio(audio); entered.resolve(); await release.promise; return "识别完成"; });
    if (stage === "save") vi.mocked(diagnostics.updateTranscript).mockImplementationOnce(async (...args) => { entered.resolve(); await release.promise; return originalUpdate(...args); });
    const pending = invoke("recognize", record.id, "raw");
    try {
      await entered.promise;
      // Intentionally leave isBusy false: the IPC lock must cover dependency await gaps.
      await expect(invoke("recognize", record.id, "gain")).rejects.toThrow("请先结束");
      await expect(invoke("recognize", OTHER_ID, "raw")).rejects.toThrow("请先结束");
      await expect(invoke("delete", record.id)).rejects.toThrow("正在识别");
      await expect(invoke("expected", record.id, "修改")).rejects.toThrow("正在识别");
      expect(diagnostics.remove).not.toHaveBeenCalled();
      expect(diagnostics.updateExpectedText).not.toHaveBeenCalled();
      expect((await invoke("get", record.id)).id).toBe(record.id);
      expect(await invoke("audio", record.id, "raw")).toMatch(/^data:audio\/wav;base64,/);
    } finally { release.resolve(); await pending; }
    expect((await invoke("expected", record.id, "完成后修改")).expectedText).toBe("完成后修改");
    await invoke("delete", record.id);
    expect(diagnostics.remove).toHaveBeenCalledExactlyOnceWith(record.id);
  });

  it("allows expected/delete on another record during recognition", async () => {
    const gate = deferred<string>();
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => { await loadDiagnosisAudio(audio); return gate.promise; });
    vi.mocked(diagnostics.remove).mockResolvedValueOnce(undefined);
    vi.mocked(diagnostics.updateExpectedText).mockResolvedValueOnce({ ...record, id: OTHER_ID, expectedText: "另一条" });
    const pending = invoke("recognize", record.id, "raw");
    try {
      expect((await invoke("expected", OTHER_ID, "另一条")).id).toBe(OTHER_ID);
      await invoke("delete", OTHER_ID);
      expect(diagnostics.remove).toHaveBeenCalledExactlyOnceWith(OTHER_ID);
    } finally { gate.resolve("完成"); await pending; }
  });

  it.each(["read", "recognize", "save"])("releases the lock after %s fails so a later recognition can run", async stage => {
    if (stage === "read") vi.mocked(diagnostics.readWav).mockRejectedValueOnce(new Error("本地音频读取失败"));
    if (stage === "recognize") dictation.recognizeDiagnosis.mockImplementationOnce(async audio => { await loadDiagnosisAudio(audio); throw new Error("识别服务失败"); });
    if (stage === "save") vi.mocked(diagnostics.updateTranscript).mockRejectedValueOnce(new Error("本地结果保存失败"));
    const first = invoke("recognize", record.id, "raw");
    if (stage === "save") await expect(first).rejects.toThrow("本地结果保存失败");
    else expect((await first).transcripts.raw.error).toBe(STORED_SAFE_ERROR);
    expect((await invoke("recognize", record.id, "gain")).transcripts.gain.text).toBe("识别结果123");
  });

  it("refuses arming while recognition is waiting for local audio", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const originalRead = diagnostics.readWav.bind(diagnostics);
    vi.mocked(diagnostics.readWav).mockImplementationOnce(async (...args) => { entered.resolve(); await release.promise; return originalRead(...args); });
    const pending = invoke("recognize", record.id, "raw");
    try {
      await entered.promise;
      await expect(invoke("arm")).rejects.toThrow(/请先.*(?:结束|完成)/);
      expect(dictation.armDiagnosis).not.toHaveBeenCalled();
    } finally { armed = false; release.resolve(); await pending; }
  });

  it("persists a safe failure when the audio loader rejects before producing PCM", async () => {
    const detail = `read failed: ${currentSettings.asrApiKey} ${currentSettings.asrBaseUrl}`;
    vi.mocked(diagnostics.readWav).mockRejectedValueOnce(new Error(detail));
    const result = await invoke("recognize", record.id, "raw") as DiagnosisRecord;
    expect(dictation.recognizeDiagnosis).toHaveBeenCalledTimes(1);
    expect(dictation.recognizeDiagnosis.mock.calls[0]![0]).toBeTypeOf("function");
    expect(loadedFrames).toEqual([]);
    expect(diagnostics.updateTranscript).toHaveBeenCalledExactlyOnceWith(record.id, "raw", {
      error: IPC_SAFE_ERROR, elapsedMs: expect.any(Number), provider: "openai", model: "current-whisper",
    });
    expect(result.transcripts.raw).toMatchObject({ error: STORED_SAFE_ERROR, provider: "openai", model: "current-whisper" });
    const disk = await readFile(join(root, record.id, "metadata.json"), "utf8");
    expect((JSON.parse(disk) as DiagnosisRecord).transcripts.raw?.error).toBe(STORED_SAFE_ERROR);
    expect((await createRecognitionDiagnostics(root).get(record.id)).transcripts.raw).toEqual(result.transcripts.raw);
    for (const output of [JSON.stringify(result), disk]) {
      expect(output).not.toContain(IPC_SAFE_ERROR);
      expect(output).not.toContain(currentSettings.asrApiKey);
      expect(output).not.toContain("example.invalid");
      expect(output).not.toContain("read failed");
    }
    expect((await invoke("recognize", record.id, "gain")).transcripts.gain.text).toBe("识别结果123");
  });

  it.each(["success", "cancel"])("protects a record that expires during %s, saves the outcome, then releases retention", async outcome => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const expiresAt = Date.parse(record.createdAt) + DIAGNOSIS_LIMITS.maxAgeMs;
    vi.setSystemTime(expiresAt - 100);
    const entered = deferred<void>();
    const gate = deferred<string>();
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => {
      await loadDiagnosisAudio(audio); entered.resolve(); return gate.promise;
    });
    const pending = invoke("recognize", record.id, "raw");
    await entered.promise;
    vi.setSystemTime(expiresAt + 1);
    expect((await createRecognitionDiagnostics(root).list()).map(item => item.id)).toEqual([record.id]);
    if (outcome === "success") gate.resolve("保存完成");
    else gate.reject(new Error("canceled"));
    const result = await pending as DiagnosisRecord;
    expect(result.transcripts.raw).toMatchObject(outcome === "success" ? { text: "保存完成" } : { error: STORED_SAFE_ERROR });
    expect(JSON.parse(await readFile(join(root, record.id, "metadata.json"), "utf8")).transcripts.raw).toEqual(result.transcripts.raw);
    expect(await createRecognitionDiagnostics(root).list()).toEqual([]);
  });

  it("records nonnegative elapsed time if the system clock moves backwards", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => {
      await loadDiagnosisAudio(audio);
      vi.setSystemTime(Date.now() - 1000);
      return "正常完成";
    });
    const result = await invoke("recognize", record.id, "raw") as DiagnosisRecord;
    expect(result.transcripts.raw?.text).toBe("正常完成");
    expect(result.transcripts.raw?.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it("releases a hold that finishes acquiring after cancellation without reading or submitting audio", async () => {
    const gate = deferred<void>();
    const originalHold = diagnostics.holdRecord.bind(diagnostics);
    const released = vi.fn();
    vi.spyOn(diagnostics, "holdRecord").mockImplementationOnce(async id => {
      await gate.promise;
      const release = await originalHold(id);
      return async () => { released(); await release(); };
    });
    let lateLoad!: Promise<Int16Array[]>;
    dictation.recognizeDiagnosis.mockImplementationOnce(async audio => {
      lateLoad = loadDiagnosisAudio(audio);
      void lateLoad.catch(() => undefined);
      throw new Error("canceled while loading");
    });
    expect((await invoke("recognize", record.id, "raw")).transcripts.raw.error).toBe(STORED_SAFE_ERROR);
    gate.resolve();
    await expect(lateLoad).rejects.toThrow("诊断识别已取消");
    expect(released).toHaveBeenCalledTimes(1);
    expect(diagnostics.readWav).not.toHaveBeenCalled();
  });

  it("releases the lock if obtaining current settings throws", async () => {
    vi.mocked(deps.settings).mockImplementationOnce(() => { throw new Error("设置读取失败"); });
    await expect(invoke("recognize", record.id, "raw")).rejects.toThrow("设置读取失败");
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    expect(diagnostics.readWav).not.toHaveBeenCalled();
    expect(diagnostics.updateTranscript).not.toHaveBeenCalled();
    expect((await invoke("recognize", record.id, "gain")).transcripts.gain.text).toBe("识别结果123");
  });
});

describe("diagnosis IPC phone-stage workflow", () => {
  it("explicitly recognizes the captured post-quiet PCM, persists stage 5 and recomputes the profile CER", async () => {
    const raw = Int16Array.from({ length: 320 }, (_, i) => Math.round(140 + 60 * Math.sin(i / 8)));
    const postQuiet = Int16Array.from({ length: raw.length }, (_, i) => (i % 2 === 0 ? 1 : -1) * (0x1234 + i));
    const staged = await diagnostics.saveCapture({
      source: "phone", frames: [raw], settings: record.settings,
      phone: { postQuietFrames: [postQuiet.subarray(0, 113), postQuiet.subarray(113)] },
    });
    vi.mocked(enhanceQuietAudio).mockClear();
    const provider = mockDiagnosisProvider();
    const reference = "识别结果124";
    const hypothesis = "识别结果123";

    const before = await invoke("get", staged.id);
    expect(before.phone).not.toHaveProperty("profileTranscript");
    expect(before.phone.stages).not.toHaveProperty("stage5");
    expect((await invoke("expected", staged.id, reference)).expectedText).toBe(reference);
    const stage4 = Buffer.from(await invoke("stage-audio", staged.id, "stage4") as ArrayBuffer);
    const legacyAudio = (await invoke("audio", staged.id, "highpass-gain")) as string;
    const legacy = Buffer.from(legacyAudio.slice("data:audio/wav;base64,".length), "base64");
    expect(legacy).toHaveLength(stage4.length);
    expect(legacy.subarray(44)).not.toEqual(stage4.subarray(44));
    expect(stage4.subarray(44)).toEqual(pcm16le(postQuiet));
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    await expect(invoke("stage-audio", staged.id, "stage5")).rejects.toThrow();

    vi.mocked(diagnostics.get).mockClear();
    vi.mocked(diagnostics.readWav).mockClear();
    const hold = vi.spyOn(diagnostics, "holdRecord");
    const readStage = vi.spyOn(diagnostics, "readPhoneStage");
    const result = await invoke("recognize", staged.id, "post-quiet");
    expect(readStage).toHaveBeenCalledExactlyOnceWith(staged.id, "stage4");
    expect(hold).toHaveBeenCalledExactlyOnceWith(staged.id);
    expect(dictation.recognizeDiagnosis).toHaveBeenCalledTimes(1);
    const readOrder = readStage.mock.invocationCallOrder[0]!;
    expect(dictation.recognizeDiagnosis.mock.invocationCallOrder[0]).toBeLessThan(hold.mock.invocationCallOrder[0]!);
    expect(hold.mock.invocationCallOrder[0]).toBeLessThan(readOrder);
    expect(vi.mocked(diagnostics.get).mock.invocationCallOrder.filter(order => order < readOrder)).toEqual([]);
    expect(diagnostics.readWav).not.toHaveBeenCalled();
    expect(provider).toHaveBeenCalledTimes(1);
    const submittedPcm = Buffer.concat(provider.mock.calls[0]![0].map(pcm16le));
    expect(submittedPcm).toEqual(stage4.subarray(44));

    expect(result.phone.stages.stage5).toMatchObject({ sampleCount: postQuiet.length, sampleRate: 16000 });
    const stage5 = Buffer.from(await invoke("stage-audio", staged.id, "stage5") as ArrayBuffer);
    expect(stage5.subarray(44)).toEqual(submittedPcm);
    const persisted = await invoke("get", staged.id);
    expect(persisted.transcripts).toEqual({});
    expect(persisted.phone.profileTranscript).toEqual(result.phone.profileTranscript);
    expect(persisted.phone.profileTranscript).toMatchObject({
      text: hypothesis, provider: "openai", model: "current-whisper",
      comparison: { distance: 1, referenceLength: 7, hypothesisLength: 7, cer: 1 / 7, exactMatch: false },
    });

    const updated = await invoke("expected", staged.id, hypothesis);
    expect(updated.phone.profileTranscript).toMatchObject({
      text: hypothesis, comparison: { distance: 0, referenceLength: 7, hypothesisLength: 7, cer: 0, exactMatch: true },
    });
    expect((await invoke("get", staged.id)).phone.profileTranscript).toEqual(updated.phone.profileTranscript);
    const metadata = JSON.parse(await readFile(join(root, staged.id, "metadata.json"), "utf8"));
    expect(metadata).toMatchObject({ expectedText: hypothesis, phone: { profileTranscript: { text: hypothesis } } });
    expect(dictation.recognizeDiagnosis).toHaveBeenCalledTimes(1);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it.each(["desktop", "phone without stage 4"] as const)("rejects post-quiet for %s without submitting audio or updating disk", async kind => {
    const invalid = kind === "desktop"
      ? await diagnostics.saveCapture({ source: "desktop", frames: [Int16Array.of(1, -2, 3)], settings: record.settings })
      : record;
    vi.mocked(enhanceQuietAudio).mockClear();
    const provider = mockDiagnosisProvider();
    const dir = join(root, invalid.id);
    const before = await invoke("get", invalid.id);
    if (kind === "desktop") expect(before.phone).toBeUndefined();
    else expect(before.phone.stages).not.toHaveProperty("stage4");
    const filesBefore = await readdir(dir);
    const metadataBefore = await readFile(join(dir, "metadata.json"));
    vi.mocked(diagnostics.get).mockClear();
    const readStage = vi.spyOn(diagnostics, "readPhoneStage");

    await expect(invoke("recognize", invalid.id, "post-quiet")).rejects.toThrow(/手机|阶段\s*4|stage\s*4/i);
    expect(readStage).toHaveBeenCalledExactlyOnceWith(invalid.id, "stage4");
    expect(diagnostics.get).not.toHaveBeenCalled();
    expect(diagnostics.readWav).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    expect(await invoke("get", invalid.id)).toEqual(before);
    expect((await readdir(dir)).sort()).toEqual(filesBefore.sort());
    expect(await readFile(join(dir, "metadata.json"))).toEqual(metadataBefore);
  });

  // 真实 IPC 文件链路会逐段读取、校验并导出 5 个 WAV；Windows 并发读写时可能超过默认 5 秒。
  it("exposes five complete WAVs via IPC and local export only after manual recognition", async () => {
    const pcm = Int16Array.from({ length: 320 }, (_, i) => Math.round(150 * Math.sin(i / 8)));
    const staged = await diagnostics.saveCapture({ source: "phone", frames: [pcm],
      settings: record.settings, phone: { rawFrames: [pcm], rawSampleRate: 16000, postQuietFrames: [pcm], telemetry: { frames: 1, jitterP95Ms: 2 } },
    });
    expect(enhanceQuietAudio).toHaveBeenCalledTimes(3);
    vi.mocked(enhanceQuietAudio).mockClear();
    expect((await invoke("get", staged.id)).phone.stages).not.toHaveProperty("stage5");
    expect(dictation.recognizeDiagnosis).not.toHaveBeenCalled();
    await expect(invoke("stage-audio", staged.id, "../metadata.json")).rejects.toThrow("有效的手机音频阶段");
    await expect(invoke("stage-audio", staged.id, "stage5")).rejects.toThrow();
    const result = await invoke("recognize", staged.id, "raw");
    expect(result.phone.stages.stage5.sampleCount).toBe(320);
    const expectedWav = await diagnostics.readWav(staged.id, "raw");
    for (const stage of DIAGNOSIS_PHONE_STAGES) {
      const audio = Buffer.from(await invoke("stage-audio", staged.id, stage) as ArrayBuffer);
      expect(audio).toEqual(expectedWav);
    }
    await expect(invoke("export", staged.id)).resolves.toBe(false);
    const directory = join(root, "..", `${root.split(/[\\/]/).at(-1)}-export`);
    const exportParent = await mkdtemp(directory);
    try {
      vi.mocked(deps.chooseExportDirectory).mockResolvedValueOnce(exportParent);
      await expect(invoke("export", staged.id)).resolves.toMatch(/^.+[\\/]\d{8}-\d{6}$/);
      const [name] = await readdir(exportParent);
      expect(name).toMatch(/^\d{8}-\d{6}$/);
      const output = join(exportParent, name!);
      expect((await readdir(output)).filter(file => /^stage[1-5]_.*\.wav$/.test(file))).toHaveLength(5);
      const metadata = JSON.parse(await readFile(join(output, "metadata.json"), "utf8"));
      expect(metadata.phone.telemetry).toMatchObject({ frames: 1, jitterP95Ms: 2 });
    } finally {
      if (!resolve(exportParent).startsWith(resolve(directory))) throw new Error("Unexpected test export cleanup path");
      await rm(exportParent, { recursive: true, force: true });
    }
  }, 20_000);
});


describe("desktop production-replica IPC", () => {
  it.each(["stream-replica", "highpass-gain-streaming"] as const)("replays and recognizes %s verbatim through a mocked provider only", async mode => {
    const pcm = Int16Array.from({ length: 2137 }, (_, i) => Math.round(100 * Math.sin(i * 0.4)));
    const captured = await diagnostics.saveCapture({ source: "desktop", frames: [pcm],
      settings: { quietMode: true, echoCancellation: true, processing: "highpass-fixed", provider: "seed-asr", model: "test-only" } });
    vi.mocked(enhanceQuietAudio).mockClear(); // Setup renders controls; IPC recognition must not render again.
    const wav = await diagnostics.readWav(captured.id, mode);
    expect(await invoke("audio", captured.id, mode)).toBe(`data:audio/wav;base64,${wav.toString("base64")}`);
    const result = await invoke("recognize", captured.id, mode) as DiagnosisRecord;
    expect(Array.from(loadedFrames[0]![0]!)).toEqual(Array.from({ length: pcm.length }, (_, i) => wav.readInt16LE(44 + i * 2)));
    expect(result.transcripts[mode]?.text).toBeDefined();
    expect((await createRecognitionDiagnostics(root).get(captured.id)).transcripts[mode]).toEqual(result.transcripts[mode]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
