import { randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import WebSocket, { type RawData } from "ws";
import type { DoubaoSession } from "./doubao";

// Official protocol and parameter reference (read 2026-11-09):
// https://docs.volcengine.com/docs/doubao-voice/bidirectional-streaming-automatic-speech-recognition-websocket?lang=zh
const ENDPOINT = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async";
const DEFAULT_RESOURCE = "volc.seedasr.sauc.duration";
const PACKET_MS = 200;
const PACKET_BYTES = 16000 * 2 * PACKET_MS / 1000;
const CONNECT_TIMEOUT_MS = 10000;
const SEND_TIMEOUT_MS = 10000;
const FINAL_TIMEOUT_MS = 15000;
// Total finish budget: remaining PCM duration + connect/write/final allowances + timer slack.
const FINISH_OVERHEAD_MS = CONNECT_TIMEOUT_MS + SEND_TIMEOUT_MS + FINAL_TIMEOUT_MS + 5000;
const IDLE_TIMEOUT_MS = 30000;
const MAX_QUEUE_BYTES = 16000 * 2 * 60 * 10;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_BUFFERED_BYTES = 256 * 1024;

export interface SeedAsrOptions {
  apiKey: string;
  appId: string;
  accessToken: string;
  resourceId: string;
  /** Reserved for caller compatibility. bigmodel_async does not support audio.language. */
  language?: string;
  itn?: boolean;
  hotwords?: string[];
  onPartial?: (text: string) => void;
  signal?: AbortSignal;
}

type Credentials = Pick<SeedAsrOptions, "apiKey" | "appId" | "accessToken" | "resourceId">;

function credentialHeaders(options: Credentials): Record<string, string> {
  const apiKey = options.apiKey.trim();
  const appId = options.appId.trim();
  const accessToken = options.accessToken.trim();
  const resourceId = options.resourceId.trim() || DEFAULT_RESOURCE;
  if (resourceId !== DEFAULT_RESOURCE && resourceId !== "volc.seedasr.sauc.concurrent") {
    throw new Error("Seed-ASR 2.0 资源 ID 必须为 volc.seedasr.sauc.duration 或 volc.seedasr.sauc.concurrent");
  }
  const auth = apiKey ? { "X-Api-Key": apiKey } : (() => {
    if (!appId || !accessToken) throw new Error("Seed-ASR 缺少凭据：请填写 API Key，或同时填写 APP ID 和 Access Token");
    return { "X-Api-App-Key": appId, "X-Api-Access-Key": accessToken };
  })();
  if (Object.values(auth).some((value) => /[^\x21-\x7e]/.test(value))) {
    throw new Error("Seed-ASR 凭据格式无效：请检查空白、换行或非 ASCII 字符");
  }
  return { ...auth, "X-Api-Resource-Id": resourceId };
}

/** Local validation only; never connects or submits audio. Throws a credential-free error. */
export function validateSeedAsrCredentials(options: Credentials): void {
  credentialHeaders(options);
}

function clientFrame(type: 1 | 2, data: Buffer, sequence?: number): Buffer {
  const payload = gzipSync(data);
  const header = Buffer.from([0x11, (type << 4) | (sequence === undefined ? 0 : sequence < 0 ? 3 : 1), type === 1 ? 0x11 : 0x01, 0]);
  const fields = Buffer.alloc(sequence === undefined ? 4 : 8);
  if (sequence !== undefined) fields.writeInt32BE(sequence, 0);
  fields.writeUInt32BE(payload.length, fields.length - 4);
  return Buffer.concat([header, fields, payload]);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function serverFrame(frame: Buffer): { final: boolean; payload: Record<string, unknown>; errorCode?: number; errorText?: string } {
  if (frame.length > MAX_RESPONSE_BYTES || frame.length < 4) throw new Error("Seed-ASR 响应帧长度无效");
  const version = frame[0]! >> 4;
  const headerBytes = (frame[0]! & 15) * 4;
  const type = frame[1]! >> 4;
  const flags = frame[1]! & 15;
  const serialization = frame[2]! >> 4;
  const compression = frame[2]! & 15;
  if (version !== 1 || headerBytes < 4 || headerBytes > frame.length || flags > 3 || ![9, 15].includes(type)
      || ![0, 1].includes(compression) || (type === 9 ? serialization !== 1 : ![0, 1].includes(serialization))) {
    throw new Error("Seed-ASR 响应协议头无效或不受支持");
  }
  let offset = headerBytes;
  const read = (): number => {
    if (offset + 4 > frame.length) throw new Error("Seed-ASR 响应帧被截断");
    const value = frame.readUInt32BE(offset);
    offset += 4;
    return value;
  };
  // Error frames contain an unsigned error code, not a sequence field.
  const errorCode = type === 15 ? read() : undefined;
  const sequence = type === 9 && (flags & 1) ? read() | 0 : undefined;
  const size = read();
  if (size !== frame.length - offset) throw new Error("Seed-ASR 响应负载长度不匹配");
  const encoded = frame.subarray(offset);
  const payload = compression === 1 ? gunzipSync(encoded, { maxOutputLength: MAX_RESPONSE_BYTES }) : encoded;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
  if (type === 15) return { final: true, payload: {}, errorCode, errorText: text };
  const decoded: unknown = JSON.parse(text);
  if (!object(decoded)) throw new Error("Seed-ASR 响应 JSON 必须为对象");
  // The documented final example uses a positive sequence with flag 3: trust the final flag.
  return { final: Boolean(flags & 2) || (sequence !== undefined && sequence < 0), payload: decoded };
}

function resultText(payload: Record<string, unknown>, final: boolean): string | undefined {
  if (payload.result === undefined) return undefined; // Initial acknowledgement / metadata.
  const results = Array.isArray(payload.result) ? payload.result : [payload.result];
  if (!results.length) return "";
  if (results.some((result) => !object(result) || (result.text !== undefined && typeof result.text !== "string"))) {
    throw new Error("Seed-ASR 识别结果缺少有效的 text 字段");
  }
  // The service can end with additions/log_id only when no speech was recognized.
  // Interim metadata is an acknowledgement; a final result is authoritative even
  // when empty and must never fall back to an earlier partial transcript.
  if (!final && results.some((result) => (result as Record<string, unknown>).text === undefined)) return undefined;
  return results.map((result) => (result as { text?: string }).text ?? "").join("");
}

function serviceError(code: unknown, detail = ""): Error {
  const meanings: Record<string, string> = {
    "45000001": "请求参数无效，请检查资源权限和识别配置",
    "45000002": "音频为空",
    "45000081": "服务端等待音频超时",
    "45000151": "音频格式错误，需要 16kHz 单声道 PCM16",
    "55000031": "服务繁忙，请稍后重试",
  };
  return new Error(`Seed-ASR 服务错误 ${String(code)}：${meanings[String(code)] ?? "识别请求失败"}${detail ? `（${detail}）` : ""}`);
}

/**
 * Returns immediately so capture can queue PCM during the asynchronous handshake.
 * Input is mono PCM16 at 16 kHz. finish() is idempotent and resolves only on a final
 * response. Its total budget is remaining PCM duration + 40 seconds; a separate
 * 15-second final timeout starts at the tail. cancel() resolves "" like the existing callers.
 */
export function startSeedAsr(options: SeedAsrOptions): DoubaoSession {
  const headers = credentialHeaders(options);
  // Snapshot everything used asynchronously: callers may replace their settings object.
  const onPartial = options.onPartial;
  const signal = options.signal;
  const secrets = [options.apiKey, options.appId, options.accessToken].map((s) => s.trim()).filter(Boolean);
  const safeError = (error: unknown): Error => {
    let message = error instanceof Error ? error.message : String(error);
    for (const secret of secrets) message = message.split(secret).join("[已隐藏]");
    const safe = new Error(message.slice(0, 600));
    if (error instanceof Error) safe.name = error.name;
    return safe;
  };
  const hotwords = [...new Set((options.hotwords ?? []).map((word) => word.trim()).filter(Boolean))];
  const initial = clientFrame(1, Buffer.from(JSON.stringify({
    user: { uid: randomUUID() },
    audio: { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 },
    // audio.language is documented only for bigmodel_nostream, not this endpoint.
    request: {
      model_name: "bigmodel", enable_itn: options.itn ?? true, enable_punc: true,
      // Second-pass sentence corrections keep recording active; only finish() sends the tail.
      enable_nonstream: true, result_type: "full", show_utterances: true,
      ...(hotwords.length ? { corpus: { context: JSON.stringify({ hotwords: hotwords.map((word) => ({ word })) }) } } : {}),
    },
  })), 1);

  let socket: WebSocket | undefined;
  let settled = false;
  let finishing = false;
  let tailSent = false;
  let ready = false;
  let sending = false;
  // Configuration is request #1; audio packets continue the same sequence.
  let sequence = 2;
  let finishAt: number | undefined;
  let tailAt: number | undefined;
  const diagnostics: { queuedAudioMs?: number; audioTailMs?: number; finalResponseMs?: number } = {};
  let lastAudioAt: number | undefined;
  let lastText: string | undefined;
  let queue: Buffer[] = [];
  let head = 0;
  let headOffset = 0;
  let queuedBytes = 0;
  let blockedAt: number | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let sendTimer: ReturnType<typeof setTimeout> | undefined;
  let finalTimer: ReturnType<typeof setTimeout> | undefined;
  let finishTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let pumpTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveResult!: (text: string) => void;
  let rejectResult!: (error: Error) => void;
  const result = new Promise<string>((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
  // A network failure may precede the caller's first finish(). Retain it without an unhandled rejection.
  void result.catch(() => undefined);

  function cleanup(): void {
    for (const timer of [connectTimer, sendTimer, finalTimer, finishTimer, idleTimer, pumpTimer]) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    queue = [];
    queuedBytes = 0;
    if (!socket) return;
    socket.removeListener("open", onOpen);
    socket.removeListener("message", onMessage);
    socket.removeListener("unexpected-response", onUnexpectedResponse);
    // Keep the guarded error/close listeners: ws can emit a late error after terminate().
    if (socket.readyState !== WebSocket.CLOSED) socket.terminate();
  }
  function complete(text: string, error?: unknown): void {
    if (settled) return;
    settled = true;
    cleanup();
    if (error !== undefined) rejectResult(safeError(error));
    else resolveResult(text);
  }
  function fail(error: unknown): void { complete("", error); }
  function onAbort(): void {
    const error = new Error("Seed-ASR 识别已取消");
    error.name = "AbortError";
    fail(error);
  }
  function armIdle(): void {
    clearTimeout(idleTimer);
    if (!finishing) idleTimer = setTimeout(() => fail(new Error("Seed-ASR 等待输入音频超时（30 秒）")), IDLE_TIMEOUT_MS);
  }
  function send(frame: Buffer, next: () => void): void {
    if (settled) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) { fail(new Error("Seed-ASR 连接未就绪或已关闭")); return; }
    sending = true;
    sendTimer = setTimeout(() => fail(new Error("Seed-ASR 发送音频超时，请检查网络")), SEND_TIMEOUT_MS);
    try {
      socket.send(frame, { binary: true }, (error?: Error) => {
        clearTimeout(sendTimer);
        sending = false;
        if (settled) return;
        if (error) { fail(new Error(`Seed-ASR 发送失败：${error.message}`)); return; }
        next();
      });
    } catch (error) { fail(error); }
  }
  function take(size: number): Buffer {
    const out = Buffer.allocUnsafe(size);
    let written = 0;
    while (written < size) {
      const chunk = queue[head]!;
      const length = Math.min(size - written, chunk.length - headOffset);
      chunk.copy(out, written, headOffset, headOffset + length);
      written += length;
      headOffset += length;
      if (headOffset === chunk.length) { head++; headOffset = 0; }
    }
    queuedBytes -= size;
    if (head > 128 || !queuedBytes) { queue = queue.slice(head); head = 0; }
    return out;
  }
  function schedulePump(delay: number): void {
    clearTimeout(pumpTimer);
    pumpTimer = setTimeout(pump, delay);
  }
  function pump(): void {
    if (settled || !ready || sending || tailSent) return;
    if (!finishing && queuedBytes < PACKET_BYTES) return;
    const delay = lastAudioAt === undefined ? 0 : PACKET_MS - (Date.now() - lastAudioAt);
    if (delay > 0) { schedulePump(delay); return; }
    if (socket!.bufferedAmount > MAX_BUFFERED_BYTES) {
      blockedAt ??= Date.now();
      if (Date.now() - blockedAt >= SEND_TIMEOUT_MS) { fail(new Error("Seed-ASR 发送队列阻塞超时")); return; }
      schedulePump(PACKET_MS);
      return;
    }
    blockedAt = undefined;
    const final = finishing && queuedBytes <= PACKET_BYTES;
    const audio = take(Math.min(queuedBytes, PACKET_BYTES));
    const frame = clientFrame(2, audio, final ? -sequence++ : sequence++);
    lastAudioAt = Date.now();
    armIdle(); // A paced backlog is still active audio input, even if capture has stopped pushing.
    if (final) {
      // Mark before send(): synchronous callbacks/reentrant finish() cannot send a second tail.
      tailSent = true;
      tailAt = performance.now();
      if (finishAt !== undefined) diagnostics.audioTailMs = Math.max(0, Math.round(tailAt - finishAt));
      finalTimer = setTimeout(() => fail(new Error("Seed-ASR 等待最终识别结果超时（15 秒）")), FINAL_TIMEOUT_MS);
    }
    send(frame, () => { if (!final) pump(); });
  }
  function onOpen(): void {
    if (settled) return;
    clearTimeout(connectTimer);
    send(initial, () => { ready = true; armIdle(); pump(); });
  }
  function onMessage(data: RawData, binary: boolean): void {
    if (settled) return;
    try {
      if (!binary) throw new Error("Seed-ASR 返回了非二进制响应");
      const bytes = Array.isArray(data) ? Buffer.concat(data) : data instanceof ArrayBuffer ? Buffer.from(data) : data;
      const frame = serverFrame(bytes);
      if (frame.errorCode !== undefined) throw serviceError(frame.errorCode, frame.errorText);
      if (frame.payload.code !== undefined && frame.payload.code !== 0 && frame.payload.code !== 20000000) {
        throw serviceError(frame.payload.code, typeof frame.payload.message === "string" ? frame.payload.message : "");
      }
      if (frame.final && !tailSent) throw new Error("Seed-ASR 在音频发送完成前提前结束识别");
      const text = resultText(frame.payload, frame.final);
      if (frame.final && text === undefined) throw new Error("Seed-ASR 最终响应缺少识别结果");
      if (text !== undefined && text !== lastText) {
        lastText = text;
        try { onPartial?.(text); } catch { /* A UI observer must not break the transport. */ }
      }
      if (frame.final) {
        if (tailAt !== undefined) diagnostics.finalResponseMs = Math.max(0, Math.round(performance.now() - tailAt));
        complete(text!.trim());
      }
    } catch (error) { fail(error); }
  }
  function onUnexpectedResponse(_request: unknown, response: { statusCode?: number; destroy(): void }): void {
    const status = response.statusCode;
    response.destroy();
    fail(new Error(`Seed-ASR WebSocket 握手失败（HTTP ${status ?? "未知"}）${status === 401 || status === 403 ? "：请检查 API 凭据、资源权限和服务开通状态" : ""}`));
  }

  const session: DoubaoSession = {
    pushPcm(frame): void {
      if (settled || finishing || !frame.length) return;
      if (queuedBytes + frame.byteLength > MAX_QUEUE_BYTES) { fail(new Error("Seed-ASR 待发送音频超过 10 分钟，请缩短录音或检查网络")); return; }
      // Explicit LE encoding also copies subarray inputs before the recorder reuses them.
      const bytes = Buffer.allocUnsafe(frame.byteLength);
      for (let i = 0; i < frame.length; i++) bytes.writeInt16LE(frame[i]!, i * 2);
      queue.push(bytes);
      queuedBytes += bytes.length;
      armIdle();
      pump();
    },
    finish(): Promise<string> {
      if (!settled && !finishing) {
        finishing = true;
        finishAt = performance.now();
        diagnostics.queuedAudioMs = Math.round(queuedBytes / 32);
        clearTimeout(idleTimer);
        const finishBudget = Math.ceil(queuedBytes / (16000 * 2) * 1000) + FINISH_OVERHEAD_MS;
        finishTimer = setTimeout(() => fail(new Error("Seed-ASR 完成识别总等待超时，请检查网络或缩短录音")), finishBudget);
        pump();
      }
      return result;
    },
    cancel(): void { complete(""); },
    getDiagnostics() { return { ...diagnostics }; },
  };
  if (signal?.aborted) { onAbort(); return session; }
  signal?.addEventListener("abort", onAbort, { once: true });
  const requestId = randomUUID();
  try {
    socket = new WebSocket(ENDPOINT, {
      headers: { ...headers, "X-Api-Request-Id": requestId, "X-Api-Connect-Id": requestId, "X-Api-Sequence": "-1" },
      handshakeTimeout: CONNECT_TIMEOUT_MS, maxPayload: MAX_RESPONSE_BYTES,
      perMessageDeflate: false, followRedirects: false,
    });
    socket.on("open", onOpen);
    socket.on("message", onMessage);
    socket.on("error", (error) => { if (!settled) fail(new Error(`Seed-ASR 连接失败：${error.message}`)); });
    socket.on("close", (code) => { if (!settled) fail(new Error(`Seed-ASR 连接提前关闭（${code}），未收到最终识别结果`)); });
    socket.on("unexpected-response", onUnexpectedResponse);
    connectTimer = setTimeout(() => fail(new Error("Seed-ASR WebSocket 连接超时（10 秒）")), CONNECT_TIMEOUT_MS);
  } catch (error) { fail(error); }
  return session;
}


