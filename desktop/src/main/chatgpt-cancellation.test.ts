import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state: { loaded?: () => void } = {};
  const executeJavaScript = vi.fn<(code: string) => Promise<unknown>>();
  const window = {
    isDestroyed: vi.fn(() => false),
    webContents: {
      on: vi.fn((event: string, handler: () => void) => {
        if (event === "did-finish-load") state.loaded = handler;
      }),
      executeJavaScript,
    },
    on: vi.fn(),
  };
  return {
    state, window, executeJavaScript,
    existsSync: vi.fn(), readFileSync: vi.fn(),
    fetch: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(),
  };
});

vi.mock("node:fs", () => ({ existsSync: mocks.existsSync, readFileSync: mocks.readFileSync }));
vi.mock("electron", () => ({ session: { defaultSession: { fetch: mocks.fetch } } }));
vi.mock("./windows", () => ({ createChatgptWindow: () => mocks.window }));
vi.mock("./i18n", () => ({ t: (key: string) => key }));

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const login = { accessToken: "test-login-token", account: { id: "test-login-account" } };
const wav = Buffer.from("test WAV audio");
let chatgpt: typeof import("./chatgpt");

beforeEach(async () => {
  vi.resetModules();
  mocks.fetch.mockReset();
  mocks.executeJavaScript.mockReset().mockResolvedValue(login);
  mocks.existsSync.mockReset().mockReturnValue(false);
  mocks.readFileSync.mockReset();
  mocks.window.isDestroyed.mockReturnValue(false);
  mocks.state.loaded = undefined;
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected real network boundary"); }));
  chatgpt = await import("./chatgpt");
  chatgpt.ensureChatgptBridge();
  mocks.state.loaded!();
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function enableCodexAuth(): void {
  mocks.existsSync.mockReturnValue(true);
  mocks.readFileSync.mockReturnValue(JSON.stringify({
    tokens: { access_token: "test-codex-token", account_id: "test-codex-account" },
  }));
}

describe("ChatGPT transcription cancellation", () => {
  it("rejects an already cancelled call before auth lookup or any POST", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(chatgpt.transcribeViaChatgpt(wav, "", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.existsSync).not.toHaveBeenCalled();
    expect(mocks.executeJavaScript).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("cancels during delayed auth immediately and never uploads after auth resolves", async () => {
    enableCodexAuth();
    const auth = deferred<unknown>();
    mocks.executeJavaScript.mockReturnValue(auth.promise);
    const controller = new AbortController();
    const pending = chatgpt.transcribeViaChatgpt(wav, "zh", controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.executeJavaScript).toHaveBeenCalledOnce();
    controller.abort();
    await rejected;
    expect(mocks.fetch).not.toHaveBeenCalled();
    auth.resolve(login);
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("cancels while waiting for the login window to load without querying auth or uploading", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    chatgpt = await import("./chatgpt");
    chatgpt.ensureChatgptBridge();
    const controller = new AbortController();
    const pending = chatgpt.transcribeViaChatgpt(wav, "", controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    // Even a late page-load event must not resume the cancelled transcription.
    mocks.state.loaded!();
    await vi.advanceTimersByTimeAsync(100);
    expect(mocks.executeJavaScript).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("aborts the actual in-flight upload using the caller's signal", async () => {
    const started = deferred<void>();
    const aborted = vi.fn();
    mocks.fetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => {
        aborted();
        reject(init.signal!.reason);
      }, { once: true });
      started.resolve();
    }));
    const controller = new AbortController();
    const pending = chatgpt.transcribeViaChatgpt(wav, "", controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    const [url, init] = mocks.fetch.mock.calls[0]!;
    expect(url).toBe("https://chatgpt.com/backend-api/transcribe");
    expect(init.method).toBe("POST");
    expect(init.signal).toBe(controller.signal);
    expect(init.signal!.aborted).toBe(false);
    expect(Buffer.from(init.body as Uint8Array).includes(wav)).toBe(true);
    controller.abort();
    await rejected;
    expect(aborted).toHaveBeenCalledOnce();
    expect(init.signal!.aborted).toBe(true);
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("does not retry another account after cancellation even if an upload later returns 401", async () => {
    enableCodexAuth();
    const started = deferred<void>();
    const response = deferred<Response>();
    mocks.fetch.mockImplementation(() => { started.resolve(); return response.promise; });
    const controller = new AbortController();
    const pending = chatgpt.transcribeViaChatgpt(wav, "", controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await started.promise;
    controller.abort();
    await rejected;
    response.resolve(new Response(null, { status: 401 }));
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("checks cancellation at the 401 fallback boundary before a second POST", async () => {
    enableCodexAuth();
    const controller = new AbortController();
    mocks.fetch.mockResolvedValue({
      get status() { controller.abort(); return 401; },
    } as Response);
    await expect(chatgpt.transcribeViaChatgpt(wav, "", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it.each([true, false])("cancels a stalled %s response body even if the body reader ignores abort", async ok => {
    const reading = deferred<void>();
    const body = deferred<unknown>();
    mocks.fetch.mockResolvedValue({
      ok, status: ok ? 200 : 500,
      json: () => { reading.resolve(); return body.promise; },
      text: () => { reading.resolve(); return body.promise; },
    } as Response);
    const controller = new AbortController();
    const pending = chatgpt.transcribeViaChatgpt(wav, "", controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await reading.promise;
    controller.abort();
    await rejected;
    body.resolve(ok ? { text: "late transcription" } : "late HTTP error");
    await Promise.resolve();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0]![1].signal!.aborted).toBe(true);
  });

  it("keeps the existing two-argument API and 401 account fallback working", async () => {
    enableCodexAuth();
    mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ text: "  recognized text  " }));
    expect(await chatgpt.transcribeViaChatgpt(wav, "zh")).toBe("recognized text");
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.fetch.mock.calls[0]![1].headers).toMatchObject({
      Authorization: "Bearer test-codex-token", "ChatGPT-Account-Id": "test-codex-account",
    });
    expect(mocks.fetch.mock.calls[1]![1].headers).toMatchObject({
      Authorization: "Bearer test-login-token", "ChatGPT-Account-Id": "test-login-account",
    });
    expect(Buffer.from(mocks.fetch.mock.calls[1]![1].body as Uint8Array).includes(wav)).toBe(true);
  });

  it("preserves uncancelled failures and does not retry a forbidden upload", async () => {
    enableCodexAuth();
    mocks.fetch.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(chatgpt.transcribeViaChatgpt(wav, "")).rejects.toThrow("error.chatgptBlocked");
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });
});
