import { ModelHttpError } from "./model-transport";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse SSE framing separately from UTF-8 decoding, including CRLF split across reads. */
class StepFunSseParser {
  constructor(private onDone?: (stats: { done: true; inputTokens?: number; outputTokens?: number; totalTokens?: number }) => void) {}
  private line = "";
  private skipLf = false;
  private data: string[] = [];

  push(text: string): string | undefined {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (this.skipLf) {
        this.skipLf = false;
        if (char === "\n") {
          start = i + 1;
          continue;
        }
      }
      if (char !== "\r" && char !== "\n") continue;
      const line = this.line + text.slice(start, i);
      this.line = "";
      this.skipLf = char === "\r";
      start = i + 1;
      const finalText = this.consumeLine(line);
      if (finalText !== undefined) return finalText;
    }
    this.line += text.slice(start);
    return undefined;
  }

  finish(): string | undefined {
    // Some endpoints close immediately after their last data line, without a blank line.
    if (this.line) {
      const finalText = this.consumeLine(this.line);
      this.line = "";
      if (finalText !== undefined) return finalText;
    }
    return this.dispatch();
  }

  private consumeLine(line: string): string | undefined {
    if (!line) return this.dispatch();
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    if (field !== "data") return undefined;
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    this.data.push(value);
    return undefined;
  }

  private dispatch(): string | undefined {
    if (!this.data.length) return undefined;
    const payload = this.data.join("\n");
    this.data = [];
    if (payload.trim() === "[DONE]") {
      throw new Error("StepFun ASR stream ended before transcript.text.done");
    }
    let event: unknown;
    try { event = JSON.parse(payload); }
    catch { throw new Error("StepFun ASR returned invalid SSE JSON"); }
    if (!isRecord(event)) throw new Error("Invalid StepFun ASR event: expected an object");
    switch (event.type) {
      case "transcript.text.delta":
        if (typeof event.delta !== "string") throw new Error("Invalid StepFun ASR delta: expected a string");
        // Deltas are provisional; only the done event can supply the authoritative result.
        return undefined;
      case "transcript.text.done":
        if (typeof event.text !== "string") throw new Error("Invalid StepFun ASR done event: expected a text string");
        if (event.usage !== undefined && !isRecord(event.usage)) {
          throw new Error("Invalid StepFun ASR done event: expected a usage object");
        }
        const usage = isRecord(event.usage) ? event.usage : {};
        const count = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
        this.onDone?.({ done: true, inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens), totalTokens: count(usage.total_tokens) });
        return event.text;
      case "error":
        if (typeof event.message !== "string") throw new Error("Invalid StepFun ASR error: expected a message string");
        throw new Error("StepFun ASR error: " + event.message.slice(0, 160));
      default:
        throw new Error("Invalid StepFun ASR event: unsupported or missing type");
    }
  }
}

/** Cancellation can itself stall or reject; release the lock without awaiting it. */
function cancelAndRelease(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  try { void reader.cancel().catch(() => undefined); }
  catch { /* A custom transport may throw synchronously during cancellation. */ }
  finally {
    try { reader.releaseLock(); }
    catch { /* Cleanup must not replace the request's result or error. */ }
  }
}

type ReadChunk = () => Promise<ReadableStreamReadResult<Uint8Array>>;

async function readErrorBody(read: ReadChunk): Promise<string> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (bytes < MAX_ERROR_BODY_BYTES) {
    const chunk = await read();
    if (chunk.done) break;
    const value = chunk.value.subarray(0, MAX_ERROR_BODY_BYTES - bytes);
    bytes += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** The caller supplies the complete endpoint and owns the deadline through signal. */
export async function requestStepFunAsr(options: {
  url: string;
  apiKey: string;
  model: string;
  wav: Buffer;
  language?: string;
  hotwords?: string[];
  enableTimestamp?: boolean;
  onDiagnostic?: (stats: { done: true; inputTokens?: number; outputTokens?: number; totalTokens?: number }) => void;
  signal: AbortSignal;
}): Promise<string> {
  const { url, apiKey, model, wav, language, signal } = options;
  signal.throwIfAborted();
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = (): void => reject(signal.reason ?? new DOMException("Request cancelled", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  // Keep a rejected abort observed even when no read/fetch race is currently pending.
  void aborted.catch(() => undefined);
  let responsePromise: Promise<Response> | undefined;
  let responseClaimed = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    signal.throwIfAborted();
    responsePromise = fetch(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey.trim(),
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        audio: {
          data: wav.toString("base64"),
          input: {
            transcription: {
              model,
              ...(language && language !== "auto" ? { language } : {}),
              ...(options.hotwords?.length ? { hotwords: options.hotwords } : {}),
              ...(options.enableTimestamp ? { enable_timestamp: true } : {}),
              enable_itn: true,
            },
            format: { type: "wav", codec: "pcm_s16le", rate: 16000, bits: 16, channel: 1 },
          },
        },
      }),
      signal,
    });
    const response = await Promise.race([responsePromise, aborted]);
    responseClaimed = true;
    reader = response.body?.getReader();
    signal.throwIfAborted();
    if (!reader) {
      if (!response.ok) throw new ModelHttpError(response.status, "");
      throw new Error("StepFun ASR response has no SSE body");
    }
    const bodyReader = reader;
    const read: ReadChunk = async () => {
      signal.throwIfAborted();
      const chunk = await Promise.race([bodyReader.read(), aborted]);
      signal.throwIfAborted();
      return chunk;
    };
    if (!response.ok) throw new ModelHttpError(response.status, await readErrorBody(read));

    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parser = new StepFunSseParser(options.onDiagnostic);
    let bytes = 0;
    while (true) {
      const chunk = await read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error("StepFun ASR response exceeds 1 MiB");
      const finalText = parser.push(decoder.decode(chunk.value, { stream: true }));
      if (finalText !== undefined) return finalText;
    }
    const flushed = parser.push(decoder.decode());
    if (flushed !== undefined) return flushed;
    const finalText = parser.finish();
    if (finalText !== undefined) return finalText;
    throw new Error("StepFun ASR stream ended before transcript.text.done");
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (reader) cancelAndRelease(reader);
    if (!responseClaimed && responsePromise) {
      // A fetch implementation may ignore abort and deliver its body after we return.
      void responsePromise.then((response) => {
        const lateReader = response.body?.getReader();
        if (lateReader) cancelAndRelease(lateReader);
      }, () => undefined).catch(() => undefined);
    }
  }
}
