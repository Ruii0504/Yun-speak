import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";

// Match asr.test.ts: keep the production transport/encoder, stub native/local dependencies.
vi.mock("electron-log/main.js", () => ({ default: { info: vi.fn(), debug: vi.fn(), warn: vi.fn() } }));
vi.mock("../shared/zhNorm", () => ({ simplifyWhisperOutput: (text: string) => text }));
vi.mock("./i18n", () => ({ t: (key: string) => key }));
vi.mock("./chatgpt", () => ({ transcribeViaChatgpt: vi.fn(async () => "chatgpt text") }));
vi.mock("./localasr", () => ({ ensureLocalServer: vi.fn(), isFireRedModel: () => false, isSherpaModel: () => true,
  streamingModelReady: () => false, transcribeSherpa: vi.fn(async () => "local text"), whisperLanguage: (s: string) => s }));
vi.mock("./streaming-asr", () => ({ startStreamingCaptions: vi.fn(), streamingWorkerHealthy: () => false }));

import { startOpenAiAsrSession, testAsr } from "./asr";

const endpoint = "https://api.stepfun.test/v1/audio/asr/sse?tenant=one%2Ftwo&trace=1";
const config = (overrides: Partial<Settings> = {}): Settings => ({
  asrBaseUrl: endpoint, asrApiKey: " test-key ", asrModel: " stepaudio-3-asr-max ", language: "auto", ...overrides,
} as Settings);
const event = (data: unknown): string => "data: " + JSON.stringify(data) + "\n\n";
const finalResponse = (text: string): Response => new Response(
  event({ type: "transcript.text.delta", delta: "draft" }) + event({ type: "transcript.text.done", text }) + "data: [DONE]\n\n",
  { headers: { "Content-Type": "text/event-stream" } },
);

function stalledResponse(status = 200) {
  let markRead!: () => void;
  const reading = new Promise<void>((resolve) => { markRead = resolve; });
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(status === 200
        ? event({ type: "transcript.text.delta", delta: "unfinished" }) : '{"error":'));
    },
    pull() { markRead(); },
    cancel,
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status }), body, reading, cancel };
}

let fetcher = vi.fn<typeof fetch>();
beforeEach(() => { fetcher = vi.fn<typeof fetch>(); vi.stubGlobal("fetch", fetcher); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function stepFunUpload() {
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, options] = fetcher.mock.calls[0]!;
  expect(url).toBe(endpoint);
  expect(options!.method).toBe("POST");
  expect(options!.signal).toBeInstanceOf(AbortSignal);
  const headers = new Headers(options!.headers);
  expect(headers.get("Authorization")).toBe("Bearer test-key");
  expect(headers.get("Content-Type")).toBe("application/json");
  expect(headers.get("Accept")).toBe("text/event-stream");
  expect(typeof options!.body).toBe("string");
  const payload = JSON.parse(options!.body as string);
  expect(payload.audio.input).toEqual({
    transcription: { model: "stepaudio-3-asr-max", enable_itn: true },
    format: { type: "wav", codec: "pcm_s16le", rate: 16000, bits: 16, channel: 1 },
  });
  const wav = Buffer.from(payload.audio.data, "base64");
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(1);
  expect(wav.readUInt32LE(24)).toBe(16000);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
  return { payload, wav };
}

describe("StepFun ASR probe and dictation integration", () => {
  it("probes the configured full SSE endpoint with voiced WAV and JSON", async () => {
    fetcher.mockResolvedValue(finalResponse("Test connection."));
    expect(await testAsr(config({ asrBaseUrl: endpoint.replace("?", "/?") + "#ignored" })))
      .toEqual({ ok: true, detail: "stepaudio-3-asr-max · audio → text" });
    const { wav } = stepFunUpload();
    expect(wav.length).toBeGreaterThan(1000);
    expect(wav.subarray(44).filter((byte) => byte !== 0).length).toBeGreaterThan(1000);
  });

  it("uploads a snapshot of recorded PCM once and returns the corrected final", async () => {
    fetcher.mockResolvedValue(finalResponse("正确的终稿。"));
    const session = startOpenAiAsrSession(config());
    const backing = Int16Array.of(999, 10, -20, 888);
    session.pushPcm(backing.subarray(1, 3));
    backing[1] = 1234;
    session.pushPcm(Int16Array.of(30));
    const first = session.finish();
    expect(session.finish()).toBe(first);
    session.pushPcm(Int16Array.of(40));
    await expect(first).resolves.toBe("正确的终稿。");
    expect(session.finish()).toBe(first);
    const { wav } = stepFunUpload();
    expect(wav.readUInt32LE(40)).toBe(6);
    expect([wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48)]).toEqual([10, -20, 30]);
  });

  it.each(["zh", "en"])("passes explicit language %s through both paths", async (language) => {
    fetcher.mockImplementation(async () => finalResponse("recognized"));
    expect((await testAsr(config({ language }))).ok).toBe(true);
    const session = startOpenAiAsrSession(config({ language }));
    session.pushPcm(Int16Array.of(1));
    await expect(session.finish()).resolves.toBe("recognized");
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetcher.mock.calls) {
      expect(url).toBe(endpoint);
      expect(JSON.parse(options!.body as string).audio.input.transcription.language).toBe(language);
    }
  });

  it("rejects an empty probe final while accepting the same final for a real session", async () => {
    fetcher.mockImplementation(async () => finalResponse(""));
    expect(await testAsr(config())).toMatchObject({ ok: false, detail: expect.stringMatching(/empty/i) });
    const session = startOpenAiAsrSession(config());
    session.pushPcm(Int16Array.of(0));
    await expect(session.finish()).resolves.toBe("");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(["probe", "session"])("rejects a delta-only %s result", async (path) => {
    fetcher.mockResolvedValue(new Response(event({ type: "transcript.text.delta", delta: "partial" }) + "data: [DONE]\n\n"));
    if (path === "probe") {
      expect(await testAsr(config())).toMatchObject({ ok: false, detail: expect.stringMatching(/done|incomplete/i) });
    } else {
      const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
      const pending = session.finish();
      await expect(pending).rejects.toThrow(/done|incomplete/i);
      expect(session.finish()).toBe(pending);
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves structured authentication errors in both paths without retrying", async () => {
    fetcher.mockImplementation(async () => Response.json({ error: { message: "invalid API key" } }, { status: 401 }));
    expect(await testAsr(config())).toMatchObject({ ok: false, detail: expect.stringMatching(/HTTP 401.*invalid API key/) });
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    await expect(session.finish()).rejects.toThrow(/HTTP 401.*invalid API key/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not send empty audio or resume a finished/cancelled session", async () => {
    const empty = startOpenAiAsrSession(config());
    empty.pushPcm(new Int16Array());
    expect(await empty.finish()).toBe("");
    empty.pushPcm(Int16Array.of(1));
    expect(await empty.finish()).toBe("");
    const cancelled = startOpenAiAsrSession(config());
    cancelled.pushPcm(Int16Array.of(1)); cancelled.cancel();
    cancelled.pushPcm(Int16Array.of(2));
    expect(await cancelled.finish()).toBe("");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels a pending body read without publishing provisional or late text", async () => {
    const stalled = stalledResponse(); fetcher.mockResolvedValue(stalled.response);
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    const pending = session.finish();
    await stalled.reading;
    session.cancel();
    await expect(pending).resolves.toBe("");
    expect(await session.finish()).toBe("");
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(stalled.cancel).toHaveBeenCalledTimes(1);
    expect(stalled.body.locked).toBe(false);
  }, 1000);

  it.each([200, 401])("keeps the 15-second probe deadline active while reading an HTTP %i body", async (status) => {
    vi.useFakeTimers();
    const stalled = stalledResponse(status); fetcher.mockResolvedValue(stalled.response);
    let settled = false;
    const pending = testAsr(config()).then((result) => { settled = true; return result; });
    await stalled.reading;
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ ok: false, detail: expect.stringMatching(/timed out/i) });
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(stalled.cancel).toHaveBeenCalledTimes(1);
    expect(stalled.body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  }, 1000);

  it.each([200, 401])("keeps the 60-second finish deadline active while reading an HTTP %i body", async (status) => {
    vi.useFakeTimers();
    const stalled = stalledResponse(status); fetcher.mockResolvedValue(stalled.response);
    const session = startOpenAiAsrSession(config()); session.pushPcm(Int16Array.of(1));
    const pending = session.finish();
    const check = expect(pending).rejects.toThrow("error.asrTimeout");
    expect(session.finish()).toBe(pending);
    await stalled.reading;
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await check;
    expect(session.finish()).toBe(pending);
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(stalled.cancel).toHaveBeenCalledTimes(1);
    expect(stalled.body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  }, 1000);
});

describe("OpenAI multipart regression", () => {
  it.each([
    ["https://api.stepfun.test/v1", "https://api.stepfun.test/v1/audio/transcriptions"],
    ["https://openai.test/v1/audio/transcriptions/?tenant=one#ignored", "https://openai.test/v1/audio/transcriptions?tenant=one"],
    ["https://openai.test/v1?next=/audio/asr/sse", "https://openai.test/v1/audio/transcriptions?next=/audio/asr/sse"],
    ["https://openai.test/v1/audio/asr/sse-extra", "https://openai.test/v1/audio/asr/sse-extra/audio/transcriptions"],
  ])("keeps both paths multipart for %s", async (asrBaseUrl, expected) => {
    fetcher.mockImplementation(async () => Response.json({ text: " multipart final " }));
    const settings = config({ asrBaseUrl, language: "en" });
    expect((await testAsr(settings)).ok).toBe(true);
    const session = startOpenAiAsrSession(settings); session.pushPcm(Int16Array.of(12, -34));
    await expect(session.finish()).resolves.toBe("multipart final");
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetcher.mock.calls) {
      expect(url).toBe(expected);
      expect(options).toMatchObject({ method: "POST", headers: { Authorization: "Bearer test-key" } });
      expect(options!.body).toBeInstanceOf(FormData);
      const form = options!.body as FormData;
      expect(form.get("model")).toBe("stepaudio-3-asr-max");
      expect(form.get("language")).toBe("en");
      const file = form.get("file") as File;
      expect(file.type).toBe("audio/wav");
      const wav = Buffer.from(await file.arrayBuffer());
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    }
    expect(((fetcher.mock.calls[0]![1]!.body as FormData).get("file") as File).name).toBe("connection-test.wav");
    const file = (fetcher.mock.calls[1]![1]!.body as FormData).get("file") as File;
    expect(file.name).toBe("speech.wav");
    const wav = Buffer.from(await file.arrayBuffer());
    expect([wav.readInt16LE(44), wav.readInt16LE(46)]).toEqual([12, -34]);
  });

  it("still omits automatic language and empty auth for an OpenAI session", async () => {
    fetcher.mockResolvedValue(Response.json({ text: "ok" }));
    const session = startOpenAiAsrSession(config({ asrBaseUrl: "http://localhost/v1", asrApiKey: "  " }));
    session.pushPcm(Int16Array.of(1));
    await expect(session.finish()).resolves.toBe("ok");
    expect(fetcher.mock.calls[0]![1]!.headers).toEqual({});
    expect((fetcher.mock.calls[0]![1]!.body as FormData).has("language")).toBe(false);
  });
});
