import { EventEmitter } from "node:events";
import { gzipSync, gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DoubaoSession } from "./doubao";

interface FakeSocket extends EventEmitter {
  readyState: number;
  bufferedAmount: number;
  holdSends: boolean;
  sendError?: Error;
  sendThrow?: Error;
  sent: Array<{ bytes: Buffer; at: number }>;
  callbacks: Array<(error?: Error) => void>;
  url: string;
  options: { headers: Record<string, string>; followRedirects: boolean; perMessageDeflate: boolean; maxPayload: number };
  terminate: ReturnType<typeof vi.fn>;
  open(): void;
  reply(bytes: Buffer, binary?: boolean): void;
}
const transport = vi.hoisted(() => ({ sockets: [] as FakeSocket[], throwConstruct: false }));
vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class MockWebSocket extends EventEmitter {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    holdSends = false;
    sendError?: Error;
    sendThrow?: Error;
    sent: Array<{ bytes: Buffer; at: number }> = [];
    callbacks: Array<(error?: Error) => void> = [];
    terminate = vi.fn(() => { this.readyState = 3; this.emit("close", 1006); });
    constructor(public url: string, public options: FakeSocket["options"]) {
      super();
      if (transport.throwConstruct) throw new Error("constructor failed");
      transport.sockets.push(this as unknown as FakeSocket);
    }
    open(): void { this.readyState = 1; this.emit("open"); }
    reply(bytes: Buffer, binary = true): void { this.emit("message", bytes, binary); }
    send(bytes: Buffer, options: { binary: boolean }, callback: (error?: Error) => void): void {
      if (this.sendThrow) throw this.sendThrow;
      expect(options.binary).toBe(true);
      this.sent.push({ bytes: Buffer.from(bytes), at: Date.now() });
      if (this.holdSends) this.callbacks.push(callback);
      else queueMicrotask(() => callback(this.sendError));
    }
  }
  return { default: MockWebSocket };
});
import { startSeedAsr, validateSeedAsrCredentials, type SeedAsrOptions } from "./seed-asr";
import { quietFailure, startQuietSession } from "./quiet-audio";

const sessions: DoubaoSession[] = [];
const credentials = { apiKey: "new-secret", appId: "", accessToken: "", resourceId: "" };
function start(overrides: Partial<SeedAsrOptions> = {}): DoubaoSession {
  const session = startSeedAsr({ ...credentials, ...overrides });
  sessions.push(session);
  return session;
}
function ws(): FakeSocket { return transport.sockets.at(-1)!; }
async function flush(): Promise<void> { for (let i = 0; i < 8; i++) await Promise.resolve(); }
async function open(): Promise<void> { ws().open(); await flush(); }
function pcm(ms: number, sample = 1000): Int16Array { return new Int16Array(ms * 16).fill(sample); }
// Independent wire fixtures: tests do not reuse the implementation's frame encoder/decoder.
function response(payload: unknown, { flags = 1, seq = 1, gzip = true, extension = false } = {}): Buffer {
  let body = Buffer.from(JSON.stringify(payload));
  if (gzip) body = gzipSync(body);
  const header = Buffer.from([extension ? 0x12 : 0x11, 0x90 | flags, gzip ? 0x11 : 0x10, 0]);
  const fields = Buffer.alloc((flags & 1) ? 8 : 4);
  if (flags & 1) fields.writeInt32BE(seq, 0);
  fields.writeUInt32BE(body.length, fields.length - 4);
  return Buffer.concat([header, ...(extension ? [Buffer.alloc(4)] : []), fields, body]);
}
function errorFrame(code: number, text: string, gzip = false): Buffer {
  let body = Buffer.from(text);
  if (gzip) body = gzipSync(body);
  const fields = Buffer.alloc(8);
  fields.writeUInt32BE(code, 0); fields.writeUInt32BE(body.length, 4);
  return Buffer.concat([Buffer.from([0x11, 0xf0, gzip ? 0x01 : 0x00, 0]), fields, body]);
}
function decodeClient(bytes: Buffer) {
  const type = bytes[1]! >> 4;
  const flags = bytes[1]! & 15;
  const offset = (bytes[0]! & 15) * 4;
  const hasSeq = Boolean(flags & 1);
  const seq = hasSeq ? bytes.readInt32BE(offset) : undefined;
  const sizeAt = offset + (hasSeq ? 4 : 0);
  const size = bytes.readUInt32BE(sizeAt);
  expect(bytes.length - sizeAt - 4).toBe(size);
  expect(bytes[2]).toBe(type === 1 ? 0x11 : 0x01);
  return { type, flags, seq, body: gunzipSync(bytes.subarray(sizeAt + 4)) };
}
function audioFrames(socket = ws()) { return socket.sent.map((sent) => ({ ...decodeClient(sent.bytes), at: sent.at })).filter((frame) => frame.type === 2); }
function final(text: string, flags = 3): void { ws().reply(response({ result: { text } }, { flags, seq: -20 })); }

beforeEach(() => { vi.useFakeTimers(); transport.sockets = []; transport.throwConstruct = false; });
afterEach(() => { for (const session of sessions.splice(0)) session.cancel(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("Seed-ASR credentials and official request", () => {
  it("uses only the new API key, fixed endpoint and default 2.0 resource, without redirects", async () => {
    const session = start({ apiKey: " new-secret ", appId: "stale-id", accessToken: "stale-secret", language: "zh-CN", itn: false, hotwords: [" 轻说 ", "Seed", "轻说", " "] });
    expect(ws().url).toBe("wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async");
    expect(ws().options.headers).toMatchObject({ "X-Api-Key": "new-secret", "X-Api-Resource-Id": "volc.seedasr.sauc.duration", "X-Api-Sequence": "-1" });
    expect(ws().options.headers).not.toHaveProperty("X-Api-App-Key");
    expect(ws().options.headers).not.toHaveProperty("X-Api-Access-Key");
    expect(ws().options.headers["X-Api-Request-Id"]).toMatch(/^[\da-f-]{36}$/);
    expect(ws().options.headers["X-Api-Connect-Id"]).toBe(ws().options.headers["X-Api-Request-Id"]);
    expect(ws().options).toMatchObject({ followRedirects: false, perMessageDeflate: false });
    await open();
    expect(ws().sent[0]!.bytes.subarray(0, 4)).toEqual(Buffer.from([0x11, 0x11, 0x11, 0]));
    expect(decodeClient(ws().sent[0]!.bytes).seq).toBe(1);
    const init = JSON.parse(decodeClient(ws().sent[0]!.bytes).body.toString());
    expect(init.audio).toEqual({ format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 });
    expect(init.request).toMatchObject({ model_name: "bigmodel", enable_itn: false, enable_nonstream: true, result_type: "full", enable_punc: true });
    expect(JSON.parse(init.request.corpus.context)).toEqual({ hotwords: [{ word: "轻说" }, { word: "Seed" }] });
    session.cancel();
  });

  it("does not send nostream-only language settings to the fixed async endpoint", async () => {
    const session = start({ language: "ja-JP" });
    await open();
    const init = JSON.parse(decodeClient(ws().sent[0]!.bytes).body.toString());
    expect(init.audio).not.toHaveProperty("language");
    expect(init.request).not.toHaveProperty("enable_auto_lang");
    session.cancel();
  });

  it("supports legacy APP ID + access token and the 2.0 concurrent resource", async () => {
    start({ apiKey: " ", appId: " app-123 ", accessToken: " old-token ", resourceId: "volc.seedasr.sauc.concurrent" });
    expect(ws().options.headers).toMatchObject({ "X-Api-App-Key": "app-123", "X-Api-Access-Key": "old-token", "X-Api-Resource-Id": "volc.seedasr.sauc.concurrent" });
    expect(ws().options.headers).not.toHaveProperty("X-Api-Key");
    await open();
    expect(JSON.parse(decodeClient(ws().sent[0]!.bytes).body.toString()).request).toMatchObject({ enable_itn: true, enable_nonstream: true });
  });

  it.each([
    { apiKey: "", appId: "", accessToken: "" },
    { apiKey: "", appId: "app", accessToken: "" },
    { apiKey: "", appId: "", accessToken: "token" },
    { apiKey: "secret\r\nHeader:bad" },
    { apiKey: "secret key" },
    { resourceId: "volc.bigasr.sauc.duration" },
  ])("rejects invalid credentials/resource locally: %j", (override) => {
    expect(() => validateSeedAsrCredentials({ ...credentials, ...override })).toThrow(/Seed-ASR/);
    expect(() => start(override)).toThrow(/Seed-ASR/);
    expect(transport.sockets).toHaveLength(0);
  });

  it("validates locally without a socket and snapshots configuration before open", async () => {
    expect(validateSeedAsrCredentials(credentials)).toBeUndefined();
    expect(transport.sockets).toHaveLength(0);
    const options: SeedAsrOptions = { ...credentials, hotwords: ["before"], itn: false };
    const session = startSeedAsr(options); sessions.push(session);
    options.hotwords![0] = "after"; options.itn = true;
    await open();
    const request = JSON.parse(decodeClient(ws().sent[0]!.bytes).body.toString()).request;
    expect(request.enable_itn).toBe(false);
    expect(request.corpus.context).toContain("before");
  });
});

describe("Seed-ASR audio pacing and finalization", () => {
  it("buffers before open, copies subarrays, preserves little-endian PCM, and sends exactly one tail", async () => {
    const onPartial = vi.fn();
    const session = start({ onPartial });
    const source = Int16Array.of(0, 123, -456, 32767, -32768, 0);
    session.pushPcm(source.subarray(1, 5));
    source.fill(0);
    const pending = session.finish();
    expect(session.finish()).toBe(pending);
    session.pushPcm(pcm(200));
    expect(ws().sent).toHaveLength(0);
    await open();
    const [tail] = audioFrames();
    expect(tail!.flags).toBe(3); expect(tail!.seq).toBe(-2);
    expect(tail!.body).toEqual(Buffer.from([123, 0, 56, 254, 255, 127, 0, 128]));
    ws().reply(response({ result: { text: "草稿", utterances: [{ definite: true }] } }));
    let resolved = false; void pending.then(() => { resolved = true; });
    await flush(); expect(resolved).toBe(false);
    final(" 最终修正。 ");
    await expect(pending).resolves.toBe("最终修正。");
    expect(onPartial.mock.calls).toEqual([["草稿"], [" 最终修正。 "]]);
    expect(ws().terminate).toHaveBeenCalledOnce();
    session.finish(); session.cancel();
    await vi.advanceTimersByTimeAsync(60000);
    expect(audioFrames()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps recording after second-pass sentence corrections until manual finish and a final response", async () => {
    const onPartial = vi.fn();
    const session = start({ onPartial });
    await open();
    expect(JSON.parse(decodeClient(ws().sent[0]!.bytes).body.toString()).request.enable_nonstream).toBe(true);
    session.pushPcm(pcm(200)); await flush();
    ws().reply(response({ result: { text: "第一句修正。", utterances: [{ text: "第一句修正。", definite: true }] } }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(audioFrames().map((frame) => frame.seq)).toEqual([2]);
    expect(ws().terminate).not.toHaveBeenCalled();

    session.pushPcm(pcm(200)); await flush();
    expect(audioFrames().map((frame) => frame.seq)).toEqual([2, 3]);
    const pending = session.finish();
    let resolved = false; void pending.then(() => { resolved = true; });
    expect(session.finish()).toBe(pending);
    await vi.advanceTimersByTimeAsync(200);
    ws().reply(response({ result: { text: "第一句修正。第二句修正。", utterances: [{ text: "第二句修正。", definite: true }] } }));
    await flush();
    expect(resolved).toBe(false);
    expect(ws().terminate).not.toHaveBeenCalled();
    expect(audioFrames().map((frame) => frame.seq)).toEqual([2, 3, -4]);
    expect(audioFrames().filter((frame) => frame.flags === 3)).toHaveLength(1);
    expect(audioFrames()[2]!.body).toHaveLength(0);

    final("第一句修正。第二句最终修正。");
    await expect(pending).resolves.toBe("第一句修正。第二句最终修正。");
    expect(onPartial.mock.calls).toEqual([["第一句修正。"], ["第一句修正。第二句修正。"], ["第一句修正。第二句最终修正。"]]);
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("paces a fast whole recording into 200 ms packets with ordered sequence numbers", async () => {
    const session = start();
    session.pushPcm(pcm(1050, -123));
    const pending = session.finish();
    await open();
    expect(audioFrames()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(199); expect(audioFrames()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(801);
    const frames = audioFrames();
    expect(frames.map((frame) => frame.seq)).toEqual([2, 3, 4, 5, 6, -7]);
    expect(frames.map((frame) => frame.body.length)).toEqual([6400, 6400, 6400, 6400, 6400, 1600]);
    expect(frames.slice(1).map((frame, i) => frame.at - frames[i]!.at)).toEqual([200, 200, 200, 200, 200]);
    expect(Buffer.concat(frames.map((frame) => frame.body))).toEqual(Buffer.from(pcm(1050, -123).buffer));
    final("done"); await expect(pending).resolves.toBe("done");
  });

  it("buffers short live chunks until 200 ms and uses an empty gzip tail after a full live packet", async () => {
    const session = start(); await open();
    session.pushPcm(pcm(100, 7));
    await vi.advanceTimersByTimeAsync(200); expect(audioFrames()).toHaveLength(0);
    session.pushPcm(pcm(100, 8)); await flush();
    expect(audioFrames()).toHaveLength(1);
    const pending = session.finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(audioFrames().map((frame) => frame.body.length)).toEqual([6400, 0]);
    expect(audioFrames()[1]!.seq).toBe(-3);
    final(""); await expect(pending).resolves.toBe("");
  });

  it("waits for the initial request write before sending cached audio", async () => {
    const session = start(); session.pushPcm(pcm(200));
    ws().holdSends = true; ws().open();
    expect(ws().sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000); expect(ws().sent).toHaveLength(1);
    ws().holdSends = false; ws().callbacks.shift()!(); await flush();
    expect(audioFrames()).toHaveLength(1);
  });

  it("allows 120 seconds of diagnostic audio to drain before starting the final timeout", async () => {
    const session = start(); session.pushPcm(pcm(120000));
    const pending = session.finish(); await open();
    await vi.advanceTimersByTimeAsync(119800);
    const frames = audioFrames();
    expect(frames).toHaveLength(600);
    expect(frames.at(-1)!.seq).toBe(-601);
    let settled = false; void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(14999); expect(settled).toBe(false);
    final("120s diagnostic"); await expect(pending).resolves.toBe("120s diagnostic");
  });

  it("converges after 120 seconds of audio even when the server never sends a response", async () => {
    const session = start(); session.pushPcm(pcm(120000));
    const pending = session.finish();
    const failed = expect(pending).rejects.toThrow(/最终识别结果超时/);
    await open();
    await vi.advanceTimersByTimeAsync(134799);
    expect(audioFrames()).toHaveLength(600);
    expect(ws().terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); await failed;
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["cancel", "abort"])("can %s a 120-second diagnostic queue during paced transmission", async (kind) => {
    const controller = new AbortController();
    const session = start({ signal: controller.signal }); session.pushPcm(pcm(120000));
    const pending = session.finish(); await open();
    await vi.advanceTimersByTimeAsync(60000);
    const count = audioFrames().length;
    expect(count).toBe(301);
    if (kind === "abort") {
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    } else {
      session.cancel();
      await expect(pending).resolves.toBe("");
    }
    await vi.advanceTimersByTimeAsync(180000);
    expect(audioFrames()).toHaveLength(count);
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds total finish time when writes repeatedly resume before their individual timeout", async () => {
    const session = start(); session.pushPcm(pcm(2000));
    const failed = expect(session.finish()).rejects.toThrow(/总等待超时/);
    await open(); ws().holdSends = true;
    await vi.advanceTimersByTimeAsync(200);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(8000);
      ws().callbacks.shift()!();
    }
    expect(ws().terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1800); await failed;
    expect(audioFrames().every((frame) => frame.seq! > 0)).toBe(true);
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not idle-timeout a long backlog that is still being sent before finish", async () => {
    const session = start(); session.pushPcm(pcm(40000)); await open();
    await vi.advanceTimersByTimeAsync(31000);
    expect(ws().terminate).not.toHaveBeenCalled();
    expect(audioFrames()).toHaveLength(156);
    const pending = session.finish();
    await vi.advanceTimersByTimeAsync(9000);
    final("long backlog"); await expect(pending).resolves.toBe("long backlog");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("backs off when the socket is congested and resumes without losing queued PCM", async () => {
    const session = start(); session.pushPcm(pcm(400));
    ws().bufferedAmount = 300000;
    const pending = session.finish(); await open();
    await vi.advanceTimersByTimeAsync(600); expect(audioFrames()).toHaveLength(0);
    ws().bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(400);
    expect(audioFrames().map((frame) => frame.seq)).toEqual([2, -3]);
    final("ok"); await expect(pending).resolves.toBe("ok");
  });
});

describe("Seed-ASR result framing", () => {
  it.each([
    { flags: 3, seq: -2, gzip: true, extension: false },
    { flags: 3, seq: 2, gzip: false, extension: true },
    { flags: 2, seq: 0, gzip: true, extension: false },
    { flags: 1, seq: -2, gzip: false, extension: false },
  ])("accepts official final flags/sequence, gzip and extended headers: %j", async (wire) => {
    const session = start(); const pending = session.finish(); await open();
    ws().reply(response({ result: { text: "最终文本" } }, wire));
    await expect(pending).resolves.toBe("最终文本");
  });

  it("accepts an ack with no result and full cumulative results without appending duplicates", async () => {
    const onPartial = vi.fn(); const session = start({ onPartial }); await open();
    ws().reply(response({ audio_info: { duration: 0 } }, { flags: 0 }));
    ws().reply(response({ result: {} }));
    ws().reply(response({ result: { text: "你" } }));
    ws().reply(response({ result: { text: "你好" } }));
    ws().reply(response({ result: { text: "你好" } }));
    const pending = session.finish(); await flush();
    ws().reply(response({ result: [{ text: "你好，" }, { text: "世界。" }] }, { flags: 3, seq: -4 }));
    await expect(pending).resolves.toBe("你好，世界。");
    expect(onPartial.mock.calls).toEqual([["你"], ["你好"], ["你好，世界。"]]);
  });

  it("does not mistake a definite utterance for the final response or fall back to partial text on close", async () => {
    const session = start(); const pending = session.finish(); const failed = expect(pending).rejects.toThrow(/提前关闭/);
    await open();
    ws().reply(response({ result: { text: "provisional", utterances: [{ text: "provisional", definite: true }] } }));
    ws().emit("close", 1000); await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("accepts an empty final transcript as authoritative and isolates observer exceptions", async () => {
    const session = start({ onPartial: () => { throw new Error("UI observer error"); } });
    const pending = session.finish(); await open();
    ws().reply(response({ result: { text: "partial" } }));
    final(""); await expect(pending).resolves.toBe("");
  });

  it.each([
    { result: { additions: { log_id: "synthetic-log-id" } } },
    { result: {} },
    { result: [] },
    { result: [{ additions: { log_id: "synthetic-log-id" } }] },
  ])("accepts a metadata-only final result as authoritative empty recognition: %j", async ({ result }) => {
    const onPartial = vi.fn(); const session = start({ onPartial }); await open();
    ws().reply(response({ result: { additions: { log_id: "synthetic-log-id" } } }, { flags: 0 }));
    expect(onPartial).not.toHaveBeenCalled();
    ws().reply(response({ result: { text: "provisional" } }));
    const pending = session.finish(); await flush();
    ws().reply(response({ audio_info: { duration: 3000 }, result }, { flags: 3, seq: 1 }));
    await expect(pending).resolves.toBe("");
    expect(onPartial.mock.calls).toEqual([["provisional"], [""]]);
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("accepts final text alongside metadata in a result array", async () => {
    const session = start(); const pending = session.finish(); await open();
    ws().reply(response({ result: [{ additions: { log_id: "synthetic-log-id" } }, { text: "完整文字" }] }, { flags: 3 }));
    await expect(pending).resolves.toBe("完整文字");
  });

  it("classifies a real Seed metadata-only final as quiet empty without another upload", async () => {
    const onAttempt = vi.fn();
    const quiet = startQuietSession(async () => start(), undefined, { autoRetry: false, audioPaced: true, primary: "raw", onAttempt });
    quiet.pushPcm(pcm(400));
    const pending = quiet.finish();
    const failed = pending.catch((error: unknown) => error);
    await flush(); await open();
    ws().reply(response({ result: { additions: { log_id: "synthetic-log-id" } } }, { flags: 0 }));
    await vi.advanceTimersByTimeAsync(400);
    ws().reply(response({ audio_info: { duration: 400 }, result: { additions: { log_id: "synthetic-log-id" } } }, { flags: 3, seq: 1 }));
    expect(quietFailure(await failed)).toBe("empty");
    expect(onAttempt).toHaveBeenCalledWith(expect.objectContaining({ attempt: 1, outcome: "empty" }));
    expect(transport.sockets).toHaveLength(1);
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])("decodes error code and UTF-8 error payload (gzip=%s) and redacts credentials", async (gzip) => {
    const session = start(); const pending = session.finish(); await open();
    ws().reply(errorFrame(45000001, "bad new-secret", gzip));
    const error = await pending.catch((error: Error) => error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/45000001.*请求参数无效/);
    expect((error as Error).message).not.toContain("new-secret");
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a service failure carried in a full JSON response", async () => {
    const session = start(); const pending = session.finish(); await open();
    const failed = expect(pending).rejects.toThrow(/55000031.*服务繁忙/);
    ws().reply(response({ code: 55000031, message: "overload", result: { text: "must not succeed" } }));
    await failed;
  });

  it.each([
    ["truncated header", () => Buffer.from([0x11])],
    ["truncated sequence", () => Buffer.from([0x11, 0x91, 0x11, 0, 0])],
    ["mismatched size", () => { const b = response({}); b.writeUInt32BE(999, 8); return b; }],
    ["unsupported compression", () => { const b = response({}); b[2] = 0x12; return b; }],
    ["unsupported version", () => { const b = response({}); b[0] = 0x21; return b; }],
    ["unknown message", () => { const b = response({}); b[1] = 0xb1; return b; }],
    ["invalid gzip", () => { const b = response({}); b[12] = 0; return b; }],
    ["invalid JSON", () => { const b = response({}, { gzip: false }); b[12] = 33; return b; }],
    ["bad result type", () => response({ result: { text: 12 } })],
    ["null result text", () => response({ result: { text: null } }, { flags: 3 })],
    ["null result", () => response({ result: null }, { flags: 3 })],
    ["string result", () => response({ result: "invalid" }, { flags: 3 })],
    ["null array result", () => response({ result: [{ additions: {} }, null] }, { flags: 3 })],
    ["invalid mixed result", () => response({ result: [{ additions: {} }, { text: 12 }] }, { flags: 3 })],
    ["missing final result", () => response({}, { flags: 3, seq: -1 })],
    ["decompression limit", () => response({ result: { text: "a".repeat(1024 * 1024) } })],
  ] as const)("rejects malformed response: %s", async (_name, make) => {
    const session = start(); const pending = session.finish(); await open();
    const failed = expect(pending).rejects.toThrow();
    ws().reply(make()); await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects non-binary messages and a final response received before the tail", async () => {
    for (const binary of [false, true]) {
      const session = start(); await open();
      ws().reply(response({ result: { text: "premature" } }, { flags: 3 }), binary);
      await expect(session.finish()).rejects.toThrow(binary ? /提前结束/ : /非二进制/);
    }
  });
});

describe("Seed-ASR connection, cancellation and timeouts", () => {
  it("retains a connection error before finish and redacts its message", async () => {
    const session = start(); ws().emit("error", new Error("ECONNREFUSED new-secret"));
    await flush();
    const failed = await session.finish().catch((error: Error) => error);
    expect((failed as Error).message).toContain("ECONNREFUSED");
    expect((failed as Error).message).not.toContain("new-secret");
    ws().emit("error", new Error("late transport error"));
    expect(ws().terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles synchronous constructor failure", async () => {
    transport.throwConstruct = true;
    await expect(start().finish()).rejects.toThrow("constructor failed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([401, 403, 429, 500])("reports HTTP %s handshake failure and destroys the response", async (statusCode) => {
    const session = start(); const destroy = vi.fn();
    ws().emit("unexpected-response", {}, { statusCode, destroy });
    await expect(session.finish()).rejects.toThrow(`HTTP ${statusCode}`);
    expect(destroy).toHaveBeenCalledOnce();
    expect(ws().terminate).toHaveBeenCalledOnce();
  });

  it.each(["connecting", "sending", "final"])("cancel is idempotent during %s and returns empty text", async (stage) => {
    const session = start(); session.pushPcm(pcm(600));
    if (stage !== "connecting") await open();
    const pending = stage === "final" ? session.finish() : undefined;
    if (stage === "final") await vi.advanceTimersByTimeAsync(600);
    session.cancel(); session.cancel();
    await expect(pending ?? session.finish()).resolves.toBe("");
    expect(ws().terminate).toHaveBeenCalledOnce();
    const count = ws().sent.length;
    session.pushPcm(pcm(200)); await vi.advanceTimersByTimeAsync(60000);
    expect(ws().sent).toHaveLength(count); expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["pre-aborted", "connecting", "sending", "final"])("AbortSignal rejects with AbortError during %s", async (stage) => {
    const controller = new AbortController();
    if (stage === "pre-aborted") controller.abort();
    const session = start({ signal: controller.signal });
    if (stage === "pre-aborted") expect(transport.sockets).toHaveLength(0);
    else {
      session.pushPcm(pcm(400));
      if (stage !== "connecting") await open();
      if (stage === "final") { session.finish(); await vi.advanceTimersByTimeAsync(400); }
      controller.abort();
    }
    await expect(session.finish()).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects connection timeout and detaches the abort listener", async () => {
    const controller = new AbortController(); const remove = vi.spyOn(controller.signal, "removeEventListener");
    const session = start({ signal: controller.signal }); const failed = expect(session.finish()).rejects.toThrow(/连接超时/);
    await vi.advanceTimersByTimeAsync(10000); await failed;
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    ws().open(); expect(ws().sent).toHaveLength(0);
  });

  it("rejects final timeout instead of returning provisional text", async () => {
    const session = start(); const failed = expect(session.finish()).rejects.toThrow(/最终识别结果超时/); await open();
    ws().reply(response({ result: { text: "partial" } }));
    await vi.advanceTimersByTimeAsync(15000); await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out a stalled send callback", async () => {
    const session = start(); ws().holdSends = true;
    const failed = expect(session.finish()).rejects.toThrow(/发送音频超时/);
    await open(); await vi.advanceTimersByTimeAsync(10000); await failed;
    ws().callbacks.shift()!(); expect(ws().sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out permanent backpressure", async () => {
    const session = start(); session.pushPcm(pcm(200)); ws().bufferedAmount = 300000;
    const failed = expect(session.finish()).rejects.toThrow(/队列阻塞超时/);
    await open(); await vi.advanceTimersByTimeAsync(10000); await failed;
    expect(audioFrames()).toHaveLength(0); expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["callback", "throw"])("handles a %s send failure", async (kind) => {
    const session = start();
    if (kind === "callback") ws().sendError = new Error("write failed"); else ws().sendThrow = new Error("write failed");
    const failed = expect(session.finish()).rejects.toThrow("write failed");
    await open(); await failed; expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up an idle unfinished recording and bounds queued audio", async () => {
    const session = start(); await open();
    await vi.advanceTimersByTimeAsync(30000);
    await expect(session.finish()).rejects.toThrow(/输入音频超时/);
    const other = start(); other.pushPcm(pcm(600001));
    await expect(other.finish()).rejects.toThrow(/超过 10 分钟/);
    expect(vi.getTimerCount()).toBe(0);
  });
});



describe("stop timing diagnostics", () => {
  it("distinguishes a live stream tail from queued audio and ignores interim responses", async () => {
    const session = start(); await open();
    session.pushPcm(pcm(200)); await flush();
    await vi.advanceTimersByTimeAsync(200);
    expect(session.getDiagnostics?.()).toEqual({});
    const pending = session.finish(); await flush();
    expect(session.getDiagnostics?.()).toEqual({ queuedAudioMs: 0, audioTailMs: 0 });
    await vi.advanceTimersByTimeAsync(70);
    ws().reply(response({ result: { text: "中间结果" } }));
    expect(session.getDiagnostics?.()).not.toHaveProperty("finalResponseMs");
    await vi.advanceTimersByTimeAsync(80); final("最终结果");
    await expect(pending).resolves.toBe("最终结果");
    const snapshot = session.getDiagnostics!();
    expect(snapshot).toEqual({ queuedAudioMs: 0, audioTailMs: 0, finalResponseMs: 150 });
    snapshot.queuedAudioMs = 999;
    session.cancel(); await vi.advanceTimersByTimeAsync(1000);
    expect(session.getDiagnostics?.()).toEqual({ queuedAudioMs: 0, audioTailMs: 0, finalResponseMs: 150 });
  });
  it("records paced backlog separately from the authoritative response wait", async () => {
    const session = start(); session.pushPcm(pcm(1050));
    const pending = session.finish(); await open();
    expect(session.getDiagnostics?.()).toMatchObject({ queuedAudioMs: 1050 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(session.getDiagnostics?.()).toMatchObject({ audioTailMs: 1000 });
    await vi.advanceTimersByTimeAsync(85); final("完成"); await pending;
    expect(session.getDiagnostics?.()).toEqual({ queuedAudioMs: 1050, audioTailMs: 1000, finalResponseMs: 85 });
  });
});
