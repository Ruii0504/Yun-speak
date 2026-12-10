import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestStepFunAsr } from "./stepfun-asr";

const endpoint = "https://api.stepfun.test/v1/audio/asr/sse?tenant=a%2Fb&trace=one";
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const event = (data: unknown): string => "data: " + JSON.stringify(data) + "\n\n";
const done = (text: string): string => event({ type: "transcript.text.done", text });
const sseResponse = (body: string): Response => new Response(body, { headers: { "Content-Type": "text/event-stream" } });

// A complete PCM16/16 kHz/mono WAV independent of the production WAV encoder.
function wavFixture(): Buffer {
  const wav = Buffer.alloc(52);
  wav.write("RIFF", 0); wav.writeUInt32LE(44, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(8, 40);
  [123, -456, 32767, -32768].forEach((sample, i) => wav.writeInt16LE(sample, 44 + i * 2));
  return wav;
}

function stalledBody(initial = "", status = 200) {
  let markRead!: () => void;
  const reading = new Promise<void>((resolve) => { markRead = resolve; });
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) { if (initial) controller.enqueue(encode(initial)); },
    pull() { markRead(); },
    cancel,
  }, { highWaterMark: 0 });
  return { response: new Response(body, { status }), body, reading, cancel };
}

let fetcher = vi.fn<typeof fetch>();
const request = (overrides: Partial<Parameters<typeof requestStepFunAsr>[0]> = {}): Promise<string> => requestStepFunAsr({
  url: endpoint, apiKey: " test-stepfun-key ", model: "step-asr", wav: wavFixture(),
  signal: new AbortController().signal, ...overrides,
});
beforeEach(() => { fetcher = vi.fn<typeof fetch>(); vi.stubGlobal("fetch", fetcher); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("StepFun ASR JSON request", () => {
  it("posts base64 WAV in the official JSON shape to the exact URL, with SSE/auth headers", async () => {
    fetcher.mockResolvedValue(sseResponse(done("corrected final") + "data: [DONE]\n\n"));
    const signal = new AbortController().signal;
    const wav = wavFixture();
    await expect(request({ wav, language: "en", signal })).resolves.toBe("corrected final");
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe(endpoint);
    expect(options).toMatchObject({ method: "POST", signal });
    const headers = new Headers(options!.headers);
    expect(headers.get("Authorization")).toBe("Bearer test-stepfun-key");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Accept")).toBe("text/event-stream");
    expect(typeof options!.body).toBe("string");
    const payload = JSON.parse(options!.body as string);
    expect(payload).toEqual({ audio: { data: wav.toString("base64"), input: {
      transcription: { model: "step-asr", language: "en", enable_itn: true },
      format: { type: "wav", codec: "pcm_s16le", rate: 16000, bits: 16, channel: 1 },
    } } });
    expect(Buffer.from(payload.audio.data, "base64")).toEqual(wav);
  });
});

describe("StepFun ASR SSE parsing", () => {
  it("decodes fragmented UTF-8, split CRLF, comments, and multiline data", async () => {
    const bytes = encode([
      ": keepalive\r\n\r\n",
      "event: transcript\r\nid: 7\r\n",
      'data: {"type":"transcript.text.delta","delta":"临时𠮷"}\r\n\r\n',
      ": another comment\r\n",
      'data: {"type":"transcript.text.done",\r\n',
      'data: "text":"最终𠮷，完成。"}\r\n\r\n',
      "data: [DONE]\r\n\r\n",
    ].join(""));
    fetcher.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        // One-byte network chunks split both CRLF pairs and 3/4-byte code points.
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    })));
    await expect(request()).resolves.toBe("最终𠮷，完成。");
  });

  it("uses the authoritative final even when it corrects all provisional deltas", async () => {
    fetcher.mockResolvedValue(sseResponse(
      event({ type: "transcript.text.delta", delta: "wrong " }) +
      event({ type: "transcript.text.delta", delta: "words" }) + done("Corrected sentence.") + "data: [DONE]\n\n",
    ));
    await expect(request()).resolves.toBe("Corrected sentence.");
  });

  it("accepts an empty final instead of falling back to provisional text", async () => {
    fetcher.mockResolvedValue(sseResponse(event({ type: "transcript.text.delta", delta: "hallucination" }) + done("")));
    await expect(request()).resolves.toBe("");
  });

  it.each([
    ["EOF after a delta", event({ type: "transcript.text.delta", delta: "unfinished" })],
    ["DONE after a delta", event({ type: "transcript.text.delta", delta: "unfinished" }) + "data: [DONE]\n\n"],
    ["DONE without a transcript", "data: [DONE]\n\n"],
    ["empty stream", ""],
    ["truncated final JSON", 'data: {"type":"transcript.text.done","text":"cut off'],
    ["malformed JSON", "data: {not-json}\n\n"],
    ["invalid event", "data: null\n\n"],
    ["invalid delta", event({ type: "transcript.text.delta", delta: 12 })],
    ["invalid final", event({ type: "transcript.text.done", text: 12 })],
    ["missing final text", event({ type: "transcript.text.done" })],
  ])("rejects %s instead of silently returning speech", async (_name, body) => {
    fetcher.mockResolvedValue(sseResponse(body));
    await expect(request()).rejects.toThrow();
  });

  it("propagates an SSE error after provisional text", async () => {
    fetcher.mockResolvedValue(sseResponse(
      event({ type: "transcript.text.delta", delta: "partial" }) + event({ type: "error", message: "model is unavailable" }),
    ));
    await expect(request()).rejects.toThrow("model is unavailable");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid or truncated UTF-8", async () => {
    const body = Buffer.concat([Buffer.from('data: {"type":"transcript.text.done","text":"'), Buffer.from([0xe4, 0xbd])]);
    fetcher.mockResolvedValue(new Response(body));
    await expect(request()).rejects.toThrow();
  });

  it.each(["unfinished data", "many small events"])("bounds oversized %s responses and cancels the reader", async (kind) => {
    const chunk = kind === "unfinished data" ? "data: " + "x".repeat(8192) : event({ type: "transcript.text.delta", delta: "x".repeat(8192) });
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { for (let i = 0; i < 129; i++) controller.enqueue(encode(chunk)); },
      cancel,
    });
    fetcher.mockResolvedValue(new Response(body));
    await expect(request()).rejects.toThrow(/exceed|too large|limit|size/i);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("preserves an HTTP 401 server message without retrying", async () => {
    fetcher.mockResolvedValue(Response.json({ error: { message: "invalid API key" } }, { status: 401 }));
    await expect(request()).rejects.toThrow(/HTTP 401.*invalid API key/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects a successful HTTP response with no SSE body", async () => {
    fetcher.mockResolvedValue(new Response(null));
    await expect(request()).rejects.toThrow();
  });

  it("propagates a stream read failure and releases its reader", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encode(event({ type: "transcript.text.delta", delta: "partial" })));
      },
      pull(controller) { controller.error(new Error("connection reset")); },
    });
    fetcher.mockResolvedValue(new Response(body));
    await expect(request()).rejects.toThrow("connection reset");
    expect(body.locked).toBe(false);
  });
});

describe("StepFun ASR cancellation and cleanup", () => {
  it("does not fetch when already aborted", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(request({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("settles cancellation while fetch ignores the signal and cleans up a late body", async () => {
    let resolveFetch!: (response: Response) => void;
    fetcher.mockImplementation(() => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
    const controller = new AbortController();
    const pending = request({ signal: controller.signal });
    const check = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort(); await check;
    const late = stalledBody();
    resolveFetch(late.response);
    await Promise.resolve(); await Promise.resolve();
    expect(late.cancel).toHaveBeenCalledTimes(1);
    expect(late.body.locked).toBe(false);
  }, 1000);

  it.each([200, 401])("aborts a pending HTTP %i body read even when the stream ignores the signal", async (status) => {
    const stalled = stalledBody(status === 200 ? event({ type: "transcript.text.delta", delta: "partial" }) : '{"error":', status);
    fetcher.mockResolvedValue(stalled.response);
    const controller = new AbortController();
    const pending = request({ signal: controller.signal });
    const check = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await stalled.reading;
    controller.abort(); await check;
    expect(stalled.cancel).toHaveBeenCalledTimes(1);
    expect(stalled.body.locked).toBe(false);
  }, 1000);

  it("returns the final without waiting for EOF or a stalled cancel hook", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(encode(done("finished"))); }, cancel });
    fetcher.mockResolvedValue(new Response(body));
    await expect(request()).resolves.toBe("finished");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  }, 1000);
});
