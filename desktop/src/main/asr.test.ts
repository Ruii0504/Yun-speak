import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";
vi.mock("electron-log/main.js", () => ({ default: { debug: vi.fn(), warn: vi.fn() } }));
vi.mock("../shared/zhNorm", () => ({ simplifyWhisperOutput: (text: string) => text }));
vi.mock("./i18n", () => ({ t: (key: string) => key }));
vi.mock("./chatgpt", () => ({ transcribeViaChatgpt: vi.fn(async () => "chatgpt text") }));
vi.mock("./localasr", () => ({ ensureLocalServer: vi.fn(), isFireRedModel: () => false, isSherpaModel: () => true,
  streamingModelReady: () => false, transcribeSherpa: vi.fn(async () => "local text"), whisperLanguage: (s: string) => s }));
vi.mock("./streaming-asr", () => ({ startStreamingCaptions: vi.fn(), streamingWorkerHealthy: () => false }));
vi.mock("./seed-asr", () => ({ startSeedAsr: vi.fn() }));
import { startSeedAsr } from "./seed-asr";
import { transcribeViaChatgpt } from "./chatgpt";
import { pcmToWav, startChatgptAsrSession, startLocalAsrSession, startOpenAiAsrSession, testAsr } from "./asr";
const config = (overrides: Partial<Settings> = {}): Settings => ({ asrBaseUrl: "http://localhost:8080/v1", asrApiKey: "", asrModel: "custom-audio", language: "auto", ...overrides } as Settings);
let fetcher = vi.fn();
beforeEach(() => { fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("custom ASR", () => {
  it("uploads actual voiced WAV to test audio/model capability without a key", async () => {
    fetcher.mockResolvedValue(Response.json({ text: "Test connection." }));
    expect((await testAsr(config())).ok).toBe(true);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe("http://localhost:8080/v1/audio/transcriptions");
    expect(options.headers).toEqual({});
    const form = options.body as FormData;
    expect(form.get("model")).toBe("custom-audio");
    const wav = Buffer.from(await (form.get("file") as Blob).arrayBuffer());
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.length).toBeGreaterThan(1000);
    // The payload is synthesized speech rather than an all-zero silence probe.
    expect(wav.subarray(128).filter((b) => b !== 0).length).toBeGreaterThan(1000);
  });
  it.each(["<html>ok</html>", JSON.stringify({ data: [] }), JSON.stringify({ text: 5 }), JSON.stringify({ text: "" })])("rejects false-positive test response %s", async (body) => {
    fetcher.mockResolvedValue(new Response(body));
    expect((await testAsr(config())).ok).toBe(false);
  });
  it("bounds a connection test whose response body never completes", async () => {
    vi.useFakeTimers();
    fetcher.mockResolvedValue(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"text":"')); } })));
    const pending = testAsr(config());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await pending).toMatchObject({ ok: false, detail: expect.stringContaining("timed out") });
    expect(fetcher.mock.calls[0]![1].signal.aborted).toBe(true);
  });
  it("preserves structured server errors and validates URLs before sending", async () => {
    fetcher.mockResolvedValue(Response.json({ error: { message: "model unavailable" } }, { status: 404 }));
    expect(await testAsr(config())).toEqual({ ok: false, detail: "HTTP 404 model unavailable" });
    fetcher.mockClear();
    expect((await testAsr(config({ asrBaseUrl: "file:///tmp" }))).ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not upload empty frames or accept audio after finish", async () => {
    const session = startOpenAiAsrSession(config());
    session.pushPcm(new Int16Array());
    expect(await session.finish()).toBe("");
    session.pushPcm(Int16Array.of(1, 2));
    expect(await session.finish()).toBe("");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("buffers OpenAI PCM without streaming upload, then posts one WAV at finish", async () => {
    fetcher.mockResolvedValue(Response.json({ text: " done " }));
    const session = startOpenAiAsrSession(config({ asrBaseUrl: "http://localhost/v1/audio/transcriptions/?tenant=one" }));
    const frame = Int16Array.of(10, 20); session.pushPcm(frame); frame[0] = 99;
    session.pushPcm(Int16Array.of(25));
    expect(fetcher).not.toHaveBeenCalled();
    const first = session.finish();
    expect(session.finish()).toBe(first);
    session.pushPcm(Int16Array.of(30));
    expect(await first).toBe("done");
    expect(await session.finish()).toBe("done");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe("http://localhost/v1/audio/transcriptions?tenant=one");
    const form = fetcher.mock.calls[0]![1].body as FormData;
    expect(form.has("language")).toBe(false);
    const wav = Buffer.from(await (form.get("file") as Blob).arrayBuffer());
    expect(wav.readInt16LE(44)).toBe(10);
    expect(wav.readInt16LE(48)).toBe(25);
    expect(wav.readUInt32LE(40)).toBe(6);
  });
  it("sends an explicit language and only a non-empty bearer key", async () => {
    fetcher.mockResolvedValue(Response.json({ text: "" }));
    const session = startOpenAiAsrSession(config({ language: "zh", asrApiKey: " key " }));
    session.pushPcm(Int16Array.of(1));
    expect(await session.finish()).toBe(""); // silence/no speech is valid in production
    expect(fetcher.mock.calls[0]![1].headers).toEqual({ Authorization: "Bearer key" });
    expect((fetcher.mock.calls[0]![1].body as FormData).get("language")).toBe("zh");
  });
  it("cancel aborts a request even if fetch ignores its signal", async () => {
    fetcher.mockImplementation(() => new Promise<Response>(() => undefined));
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    const pending = session.finish(); await Promise.resolve();
    session.cancel();
    expect(await pending).toBe("");
    expect(fetcher.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(await session.finish()).toBe("");
  });
  it("cancel also suppresses a late result during response-body consumption", async () => {
    fetcher.mockResolvedValue(new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"text":"')); } })));
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    const pending = session.finish(); await Promise.resolve(); await Promise.resolve();
    session.cancel();
    expect(await pending).toBe("");
  });
  it("keeps the ASR finish deadline active through body reads", async () => {
    vi.useFakeTimers();
    fetcher.mockResolvedValue(new Response(new ReadableStream({ start() { /* stalled body */ } })));
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    const pending = session.finish();
    const check = expect(pending).rejects.toThrow("error.asrTimeout");
    await vi.advanceTimersByTimeAsync(60_000); await check;
  });
  it("rejects malformed production responses rather than silently losing speech", async () => {
    fetcher.mockResolvedValue(Response.json({ text: { value: "wrong" } }));
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    await expect(session.finish()).rejects.toThrow("expected a text string");
  });
  it("preserves PCM offsets and the existing ChatGPT/local dispatch contracts", async () => {
    const wav = pcmToWav([Int16Array.of(9, 1, 2, 8).subarray(1, 3)]);
    expect(wav.readInt16LE(44)).toBe(1); expect(wav.readInt16LE(46)).toBe(2);
    const chat = startChatgptAsrSession(config()); chat.pushPcm(Int16Array.of(1));
    expect(await chat.finish()).toBe("chatgpt text");
    const local = startLocalAsrSession(config()); local.pushPcm(Int16Array.of(1));
    expect(await local.finish()).toBe("local text");
  });
});


describe("ChatGPT ASR session cancellation", () => {
  beforeEach(() => { vi.mocked(transcribeViaChatgpt).mockClear(); });

  it("does not start a transcription after cancellation", async () => {
    const session = startChatgptAsrSession(config());
    session.pushPcm(Int16Array.of(1, 2));
    session.cancel();
    session.pushPcm(Int16Array.of(3));
    expect(await session.finish()).toBe("");
    expect(transcribeViaChatgpt).not.toHaveBeenCalled();
  });

  it("passes cancellation to the active request and consumes its abort rejection", async () => {
    let activeSignal: AbortSignal | undefined;
    vi.mocked(transcribeViaChatgpt).mockImplementationOnce((_wav, _language, signal) => {
      activeSignal = signal;
      return new Promise<string>((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      });
    });
    const session = startChatgptAsrSession(config());
    session.pushPcm(Int16Array.of(1));
    const pending = session.finish();
    expect(activeSignal).toBeInstanceOf(AbortSignal);
    expect(activeSignal!.aborted).toBe(false);
    session.cancel();
    expect(activeSignal!.aborted).toBe(true);
    expect(await pending).toBe("");
    expect(transcribeViaChatgpt).toHaveBeenCalledOnce();
  });

  it("discards a late result if the transport ignores cancellation", async () => {
    let complete!: (text: string) => void;
    vi.mocked(transcribeViaChatgpt).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const session = startChatgptAsrSession(config());
    session.pushPcm(Int16Array.of(1));
    const pending = session.finish();
    session.cancel();
    complete("must not output this text");
    expect(await pending).toBe("");
  });

  it("snapshots PCM, keeps explicit language and uploads only once", async () => {
    const session = startChatgptAsrSession(config({ language: "zh" }));
    const frame = Int16Array.of(11, -22);
    session.pushPcm(frame);
    frame[0] = 99;
    const pending = session.finish();
    session.pushPcm(Int16Array.of(33));
    expect(session.finish()).toBe(pending);
    expect(await pending).toBe("chatgpt text");
    expect(transcribeViaChatgpt).toHaveBeenCalledOnce();
    const [wav, language, signal] = vi.mocked(transcribeViaChatgpt).mock.calls[0]!;
    expect(language).toBe("zh");
    expect(signal!.aborted).toBe(false);
    expect(wav.readUInt32LE(40)).toBe(4);
    expect(wav.readInt16LE(44)).toBe(11);
    expect(wav.readInt16LE(46)).toBe(-22);
  });

  it("preserves genuine errors when the session was not cancelled", async () => {
    vi.mocked(transcribeViaChatgpt).mockRejectedValueOnce(new Error("transcription unavailable"));
    const session = startChatgptAsrSession(config());
    session.pushPcm(Int16Array.of(1));
    await expect(session.finish()).rejects.toThrow("transcription unavailable");
  });
});

describe("Seed-ASR connection probe", () => {
  const seedSettings = (extra: Partial<Settings> = {}): Settings => config({
    asrProvider: "seed-asr", seedAsrAuthMode: "api-key", seedAsrApiKey: "probe-api-key",
    seedAsrAppId: "retained-app", seedAsrAccessToken: "retained-token", seedAsrResourceId: "volc.seedasr.sauc.duration", ...extra,
  });
  const session = () => ({ pushPcm: vi.fn<(frame: Int16Array) => void>(), finish: vi.fn(async () => "测试连接"), cancel: vi.fn() });
  it.each(["api-key", "legacy"] as const)("uses only %s credentials and sends authored speech, never user audio", async mode => {
    const probe = session(); vi.mocked(startSeedAsr).mockReturnValueOnce(probe);
    expect(await testAsr(seedSettings({ seedAsrAuthMode: mode }))).toMatchObject({ ok: true });
    const options = vi.mocked(startSeedAsr).mock.calls.at(-1)![0];
    expect(options).toMatchObject({
      apiKey: mode === "api-key" ? "probe-api-key" : "",
      appId: mode === "legacy" ? "retained-app" : "",
      accessToken: mode === "legacy" ? "retained-token" : "",
      resourceId: "volc.seedasr.sauc.duration",
    });
    expect(probe.pushPcm).toHaveBeenCalledOnce();
    const samples = probe.pushPcm.mock.calls[0]![0] as Int16Array;
    expect(samples).toBeInstanceOf(Int16Array); expect(samples.length).toBeGreaterThan(1000);
    expect(samples.some(value => value !== 0)).toBe(true);
    expect(probe.finish).toHaveBeenCalledOnce(); expect(probe.cancel).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(["", "   ", "...？"])("does not claim success without recognized words (%s)", async text => {
    const probe = session(); probe.finish.mockResolvedValueOnce(text); vi.mocked(startSeedAsr).mockReturnValueOnce(probe);
    expect(await testAsr(seedSettings())).toMatchObject({ ok: false }); expect(probe.cancel).toHaveBeenCalledOnce();
  });
  it("cleans up a failed probe", async () => {
    const probe = session(); probe.finish.mockRejectedValueOnce(new Error("speech resource unavailable")); vi.mocked(startSeedAsr).mockReturnValueOnce(probe);
    expect(await testAsr(seedSettings())).toEqual({ ok: false, detail: "speech resource unavailable" });
    expect(probe.cancel).toHaveBeenCalledOnce();
  });
  it("aborts and closes a stalled probe even if the provider ignores cancellation", async () => {
    vi.useFakeTimers();
    const probe = session(); probe.finish.mockImplementationOnce(() => new Promise<string>(() => undefined)); vi.mocked(startSeedAsr).mockReturnValueOnce(probe);
    const pending = testAsr(seedSettings()); await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toMatchObject({ ok: false, detail: expect.stringContaining("timed out") });
    expect(vi.mocked(startSeedAsr).mock.calls.at(-1)![0].signal!.aborted).toBe(true); expect(probe.cancel).toHaveBeenCalledOnce();
  });
});
