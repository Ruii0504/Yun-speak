/** Shared, dependency-free transport for OpenAI-compatible model endpoints. */
export const MODEL_TEST_TIMEOUT_MS = 15_000;
export const MODEL_PRECONNECT_TIMEOUT_MS = 2_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export function modelEndpoint(baseUrl: string, resource: "audio/transcriptions" | "chat/completions"): string {
  const url = new URL(baseUrl.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid HTTP(S) endpoint URL");
  const base = url.pathname.replace(/\/+$/, "");
  // StepFun supplies a complete JSON/SSE ASR endpoint, not a Whisper base URL.
  const completeAsr = resource === "audio/transcriptions" && base.endsWith("/audio/asr/sse");
  url.pathname = completeAsr || base.endsWith("/" + resource) ? base : base + "/" + resource;
  url.hash = "";
  return url.toString();
}

export function modelHeaders(apiKey: string, json = false): Record<string, string> {
  const headers: Record<string, string> = json ? { "Content-Type": "application/json" } : {};
  if (apiKey.trim()) headers.Authorization = "Bearer " + apiKey.trim();
  return headers;
}

export function throwIfModelAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
}

/** Deadline includes fetch, body consumption and decoding; listeners/timers are released on every exit.
 * The race also bounds a transport which fails to settle after aborting. */
export async function withModelDeadline<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  operation: (requestSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  throwIfModelAborted(signal);
  const controller = new AbortController();
  const onExternalAbort = (): void => controller.abort(new DOMException("Request cancelled", "AbortError"));
  signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("Request timed out after " + timeoutMs + " ms", "TimeoutError")), timeoutMs);
  let onAbort: () => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = (): void => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => { controller.signal.throwIfAborted(); return operation(controller.signal); }),
      aborted,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onExternalAbort);
    controller.signal.removeEventListener("abort", onAbort);
  }
}

/** Read to EOF so fetch can reuse its connection; cap memory on malformed/custom endpoints. */
async function responseText(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Model response exceeds 1 MiB");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export function httpErrorDetail(status: number, body: string): string {
  let message: unknown;
  try {
    const parsed = JSON.parse(body);
    message = parsed?.error?.message ?? parsed?.message;
  } catch { /* non-JSON error body */ }
  return "HTTP " + status + " " + (typeof message === "string" ? message : body).slice(0, 160);
}

export class ModelHttpError extends Error {
  constructor(public readonly status: number, public readonly body: string) {
    super(httpErrorDetail(status, body));
    this.name = "ModelHttpError";
  }
}

export async function readModelJson(response: Response): Promise<unknown> {
  const body = await responseText(response);
  if (!response.ok) throw new ModelHttpError(response.status, body);
  try { return JSON.parse(body); }
  catch { throw new Error("Model endpoint returned invalid JSON"); }
}

export function transcriptionText(data: unknown): string {
  if (!data || typeof data !== "object" || !("text" in data) || typeof data.text !== "string") {
    throw new Error("Invalid transcription response: expected a text string");
  }
  return data.text.trim();
}

export function chatCompletionText(data: unknown): string {
  const parsed = data as { choices?: Array<{ finish_reason?: string; message?: { content?: unknown; refusal?: unknown } }> } | null;
  const choice = Array.isArray(parsed?.choices) ? parsed.choices[0] : undefined;
  if (choice?.finish_reason === "length") throw new Error("Model output was truncated by its token limit");
  if (choice?.finish_reason === "content_filter" || choice?.message?.refusal) throw new Error("Model declined the request");
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("Invalid chat response: expected non-empty message content");
  return content.trim();
}

/** One bounded capability-based retry for modern endpoints rejecting the legacy token parameter. */
export async function requestChatJson(
  url: string, apiKey: string, payload: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal,
): Promise<unknown> {
  return withModelDeadline(timeoutMs, signal, async (requestSignal) => {
    const send = async (body: Record<string, unknown>): Promise<unknown> => readModelJson(await fetch(url, {
      method: "POST", headers: modelHeaders(apiKey, true), body: JSON.stringify(body), signal: requestSignal,
    }));
    try { return await send(payload); }
    catch (error) {
      if (!(error instanceof ModelHttpError) || error.status !== 400 ||
          !/max_tokens/i.test(error.body) || !/max_completion_tokens/i.test(error.body) ||
          typeof payload.max_tokens !== "number") throw error;
      requestSignal.throwIfAborted();
      const { max_tokens, ...rest } = payload;
      return send({ ...rest, max_completion_tokens: max_tokens });
    }
  });
}

const warmedOrigins = new Map<string, number>();
/** Best-effort handshake only: no model invocation, credentials, automatic redirects, or retries.
 * Native fetch owns the shared connection pool. A HEAD response may close its socket;
 * DNS/TLS caches may still warm, so socket reuse and a latency saving are not guaranteed. */
export function preconnectModel(baseUrl: string): void {
  let origin: string;
  try { origin = new URL(modelEndpoint(baseUrl, "chat/completions")).origin; }
  catch { return; }
  const now = Date.now();
  if (now - (warmedOrigins.get(origin) ?? -Infinity) < 15_000) return;
  warmedOrigins.set(origin, now);
  if (warmedOrigins.size > 32) warmedOrigins.delete(warmedOrigins.keys().next().value!);
  void withModelDeadline(MODEL_PRECONNECT_TIMEOUT_MS, undefined, async (signal) => {
    const response = await fetch(origin, { method: "HEAD", redirect: "manual", signal });
    if (response.body) await response.body.cancel();
  }).catch(() => undefined);
}
