import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { setImmediate } from "node:timers/promises";
import { chatCompletionText, httpErrorDetail, modelEndpoint, modelHeaders, preconnectModel, readModelJson, requestChatJson, transcriptionText, withModelDeadline } from "./model-transport";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("model transport", () => {
  it.each([
    [" https://host.test/v1/// ", "https://host.test/v1/audio/transcriptions"],
    ["http://localhost:8080/v1/audio/transcriptions/?tenant=one#ignored", "http://localhost:8080/v1/audio/transcriptions?tenant=one"],
    ["https://host.test/api/v1?tenant=one", "https://host.test/api/v1/audio/transcriptions?tenant=one"],
  ])("resolves the audio endpoint %s", (input, expected) => {
    expect(modelEndpoint(input, "audio/transcriptions")).toBe(expected);
  });
  it.each([
    ["https://api.stepfun.com/v1/audio/asr/sse", "https://api.stepfun.com/v1/audio/asr/sse"],
    [" https://custom.test/proxy/audio/asr/sse///?tenant=a%2Fb&trace=one#ignored ", "https://custom.test/proxy/audio/asr/sse?tenant=a%2Fb&trace=one"],
    ["http://localhost:8080/audio/asr/sse/?model=stepaudio-3-asr-max", "http://localhost:8080/audio/asr/sse?model=stepaudio-3-asr-max"],
  ])("preserves the complete StepFun ASR endpoint %s", (input, expected) => {
    expect(modelEndpoint(input, "audio/transcriptions")).toBe(expected);
    expect(modelEndpoint(expected, "audio/transcriptions")).toBe(expected);
  });
  it("limits the SSE endpoint exception to the exact audio path and resource", () => {
    expect(modelEndpoint("https://custom.test/v1/audio/asr/sse?tenant=one", "chat/completions"))
      .toBe("https://custom.test/v1/audio/asr/sse/chat/completions?tenant=one");
    for (const suffix of ["sse-extra", "sse/child", "SSE"]) {
      const base = "https://custom.test/v1/audio/asr/" + suffix;
      expect(modelEndpoint(base, "audio/transcriptions")).toBe(base + "/audio/transcriptions");
    }
    expect(modelEndpoint("https://custom.test/v1?next=/audio/asr/sse", "audio/transcriptions"))
      .toBe("https://custom.test/v1/audio/transcriptions?next=/audio/asr/sse");
  });
  it("preserves complete chat endpoints and rejects non-HTTP URLs", () => {
    expect(modelEndpoint("http://localhost:1234/v1/chat/completions/", "chat/completions")).toBe("http://localhost:1234/v1/chat/completions");
    expect(() => modelEndpoint("file:///tmp/audio", "audio/transcriptions")).toThrow();
    expect(() => modelEndpoint("invalid url", "chat/completions")).toThrow();
  });
  it("omits empty credentials and trims non-empty credentials", () => {
    expect(modelHeaders("  ")).toEqual({});
    expect(modelHeaders(" token ", true)).toEqual({ "Content-Type": "application/json", Authorization: "Bearer token" });
  });
  it("bounds an operation that ignores abort and aborts the underlying signal", async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    const promise = withModelDeadline(50, undefined, async (signal) => {
      requestSignal = signal;
      return new Promise<never>(() => undefined);
    });
    const check = expect(promise).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(50);
    await check;
    expect(requestSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cleans deadline timers after success and propagates external cancellation", async () => {
    vi.useFakeTimers();
    expect(await withModelDeadline(100, undefined, async () => "done")).toBe("done");
    expect(vi.getTimerCount()).toBe(0);
    const controller = new AbortController();
    const waiting = withModelDeadline(100, controller.signal, async () => new Promise<never>(() => undefined));
    const check = expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    controller.abort(new Error("custom reason"));
    await check;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not invoke operations for an already-cancelled signal", async () => {
    const controller = new AbortController(); controller.abort();
    const operation = vi.fn();
    await expect(withModelDeadline(100, controller.signal, operation)).rejects.toMatchObject({ name: "AbortError" });
    expect(operation).not.toHaveBeenCalled();
  });
  it("validates JSON, text types, and complete chat output", async () => {
    expect(await readModelJson(Response.json({ text: "good" }))).toEqual({ text: "good" });
    await expect(readModelJson(new Response("<html>login</html>"))).rejects.toThrow("invalid JSON");
    expect(transcriptionText({ text: " " })).toBe("");
    for (const data of [null, {}, { text: 1 }, { data: [] }]) expect(() => transcriptionText(data)).toThrow();
    for (const data of [null, {}, { choices: [{ message: { content: 42 } }] }, { choices: [{ message: { content: " " } }] }]) {
      expect(() => chatCompletionText(data)).toThrow();
    }
    expect(() => chatCompletionText({ choices: [{ finish_reason: "length", message: { content: "cut off" } }] })).toThrow("truncated");
    expect(() => chatCompletionText({ choices: [{ finish_reason: "content_filter", message: { content: "filtered" } }] })).toThrow("declined");
  });
  it("bounds response size and handles non-string error messages safely", async () => {
    await expect(readModelJson(new Response("x".repeat(1024 * 1024 + 1)))).rejects.toThrow("1 MiB");
    expect(httpErrorDetail(400, '{"error":{"message":42}}')).toContain("HTTP 400");
    await expect(readModelJson(Response.json({ error: { message: "bad model" } }, { status: 404 }))).rejects.toThrow("HTTP 404 bad model");
  });
  it("retries token parameter incompatibility once within the same deadline", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { message: "max_tokens is unsupported; use max_completion_tokens" } }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "OK" } }] }));
    vi.stubGlobal("fetch", fetcher);
    await requestChatJson("http://localhost/v1/chat/completions", "", { model: "custom", max_tokens: 64 }, 1000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const second = JSON.parse(fetcher.mock.calls[1]![1].body);
    expect(second).toEqual({ model: "custom", max_completion_tokens: 64 });
    expect(fetcher.mock.calls[0]![1].signal).toBe(fetcher.mock.calls[1]![1].signal);
  });
  it("does not retry authentication or unrelated model failures", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ error: { message: "wrong key" } }, { status: 401 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(requestChatJson("http://localhost/v1/chat/completions", "", { max_tokens: 64 }, 1000)).rejects.toThrow("HTTP 401");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("deduplicates warmup by origin, bounds it, and sends no credentials", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetcher);
    preconnectModel("http://warmup.test:4567/v1/audio/transcriptions");
    preconnectModel("http://warmup.test:4567/v1/chat/completions");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]).toEqual(["http://warmup.test:4567", expect.objectContaining({ method: "HEAD", redirect: "manual" })]);
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toBeUndefined();
    const signal = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal!;
    await vi.advanceTimersByTimeAsync(2000);
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});


describe("native HTTP transport", () => {
  it("consumes responses and reuses a same-origin keep-alive connection", async () => {
    const sockets = new Set<unknown>();
    const bodies: string[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      bodies.push(Buffer.concat(chunks).toString());
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] }));
    });
    server.on("connection", (socket) => sockets.add(socket));
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address() as { port: number };
    const url = "http://127.0.0.1:" + address.port + "/v1/chat/completions";
    try {
      for (let i = 0; i < 2; i++) {
        expect(chatCompletionText(await requestChatJson(url, "", { model: "local", max_tokens: 16 }, 2000))).toBe("OK");
        // Let the native pool mark the consumed socket idle before the next request.
        await setImmediate();
      }
      expect(bodies).toHaveLength(2);
      expect(sockets.size).toBe(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("aborts a real stalled HTTP response body within its deadline", async () => {
    const server = createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"choices":[');
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address() as { port: number };
    try {
      await expect(requestChatJson("http://127.0.0.1:" + address.port + "/v1/chat/completions", "", { max_tokens: 16 }, 100))
        .rejects.toMatchObject({ name: "TimeoutError" });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
