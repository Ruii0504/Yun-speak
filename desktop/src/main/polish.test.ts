import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import log from "electron-log/main.js";
import type { Settings } from "../shared/types";
vi.mock("electron-log/main.js", () => ({ default: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("./i18n", () => ({ t: (key: string) => key }));
vi.mock("./hotwords", () => ({ correctHotwords: vi.fn((s: string) => s) }));
vi.mock("./itn", () => ({ applyItn: vi.fn((s: string) => s) }));
vi.mock("./punct", () => ({ punctuate: vi.fn(async () => null) }));
import { applyModelPunctuation, localCleanup, polishText, polishTextStrict, preconnectPolish, rewriteSelection, translateText, testPolish, usesLlmPolish } from "./polish";
import { buildPolishPayload, POLISH_PROBE_TRANSCRIPT } from "./polish-request";
import { correctHotwords } from "./hotwords";
import { applyItn } from "./itn";
import { punctuate } from "./punct";

const config = (overrides: Partial<Settings> = {}): Settings => ({
  polishEnabled: true,
  polishBaseUrl: "http://localhost:1234/v1",
  polishApiKey: "",
  polishModel: "local-chat",
  hotwords: [],
  enhancedPunct: false,
  itn: false,
  ...overrides,
} as Settings);
const chat = (content: unknown, finish_reason = "stop"): Response => Response.json({
  choices: [{ finish_reason, message: { content } }],
});
type RequestOptions = { headers: Record<string, string>; body: string; signal: AbortSignal; method: string };
type ChatPayload = { model: string; max_tokens: number; messages: Array<{ role: string; content: string }>; thinking?: unknown };
let fetcher = vi.fn();
const optionsAt = (index = 0): RequestOptions => fetcher.mock.calls[index]![1] as RequestOptions;
const payloadAt = (index = 0): ChatPayload => JSON.parse(optionsAt(index).body) as ChatPayload;
const stalledBody = (): Response => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode('{"choices":[')); },
}));

// Fresh Response objects keep each test independent of response-body consumption.
const invalidReplies = [
  { name: "HTML", response: () => new Response("<html>login</html>") },
  { name: "malformed JSON", response: () => new Response("bad JSON") },
  { name: "no choices", response: () => Response.json({ data: [] }) },
  { name: "empty choices", response: () => Response.json({ choices: [] }) },
  { name: "missing message", response: () => Response.json({ choices: [{ finish_reason: "stop" }] }) },
  { name: "empty content", response: () => chat("") },
  { name: "whitespace content", response: () => chat(" \n\t ") },
  { name: "null content", response: () => chat(null) },
  { name: "object content", response: () => chat({ text: "wrong" }) },
  { name: "numeric content", response: () => chat(42) },
  { name: "reasoning without final text", response: () => Response.json({ choices: [{ finish_reason: "stop", message: { reasoning_content: "still thinking", content: "" } }] }) },
  { name: "truncated text", response: () => chat("partial", "length") },
  { name: "content filter", response: () => chat("do not paste this", "content_filter") },
  { name: "refusal with content", response: () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "do not paste this", refusal: "declined" } }] }) },
  { name: "HTTP failure", response: () => new Response("offline", { status: 503 }) },
];

beforeEach(() => {
  vi.clearAllMocks();
  fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("sentence endings in mixed dictation", () => {
  it.each(["U.S.", "e.g.", "i.e.", "a.m.", "p.m.", "Ph.D."])("preserves %s next to Chinese text", abbreviation => {
    expect(localCleanup("使用" + abbreviation + "。")).toBe("使用" + abbreviation);
  });

  it.each(["。", "．", ".", "。．"])("removes the final %s without changing Next.js", ending => {
    expect(localCleanup("使用 Next.js" + ending)).toBe("使用 Next.js");
    expect(localCleanup("Use Next.js.")).toBe("Use Next.js.");
  });

  it.each([
    ["完成。.", "完成"], ["今天开会。", "今天开会"], ["用 Next.js.", "用 Next.js"],
    ["使用 U.S.", "使用 U.S."], ["使用 U.S..", "使用 U.S."], ["使用 U.S.．。.", "使用 U.S."],
    ["下午3p.m.", "下午3p.m."], ["下午3p.m..", "下午3p.m."],
    ["比如 e.g.", "比如 e.g."], ["比如 e.g..", "比如 e.g."],
  ])("cleans the sentence ending in %s", (input, expected) => {
    expect(localCleanup(input)).toBe(expected);
  });

  it("preserves abbreviations in the punctuation fallback and model output", async () => {
    const text = "请把这个项目的默认部署目标改成美国地区并在今天下午完成所有服务器和数据库的配置检查以及上线前的准备工作 U.S.";
    vi.mocked(punctuate).mockResolvedValueOnce(null);
    expect(await applyModelPunctuation(text)).toBe(text);
    expect(punctuate).toHaveBeenCalledWith(text);
    vi.mocked(punctuate).mockResolvedValueOnce("例如，e.g.。");
    expect(await applyModelPunctuation("这里有一个很长的例子需要补充标点符号")).toBe("例如，e.g.");
  });
});

describe("strict polish before translation", () => {
  it("uses the dictation payload and strips the model wrapper", async () => {
    fetcher.mockResolvedValue(chat('Here is the text: "Cleaned."'));
    expect(await polishTextStrict(config(), "raw")).toBe("Cleaned.");
    expect(payloadAt()).toEqual(buildPolishPayload(config(), "raw"));
  });

  it("times out after eight seconds", async () => {
    vi.useFakeTimers();
    fetcher.mockResolvedValue(stalledBody());
    const result = polishTextStrict(config(), "raw");
    await vi.advanceTimersByTimeAsync(8000);
    expect(await result).toEqual({ error: "timeout" });
  });

  it("preserves the HTTP status", async () => {
    fetcher.mockResolvedValue(new Response("offline", { status: 503 }));
    expect(await polishTextStrict(config(), "raw")).toEqual({ error: "http", status: 503 });
  });

  it("reports network errors", async () => {
    fetcher.mockRejectedValue(new TypeError("fetch failed"));
    expect(await polishTextStrict(config(), "raw")).toEqual({ error: "network" });
  });

  it.each(["", "  ", "```text\n  \n```"])("rejects empty output %j", async content => {
    fetcher.mockResolvedValue(chat(content));
    expect(await polishTextStrict(config(), "raw")).toEqual({ error: "empty" });
  });

  it.each(invalidReplies.filter(({ name }) => !["empty content", "whitespace content", "HTTP failure"].includes(name)))(
    "rejects $name", async ({ name, response }) => {
      fetcher.mockResolvedValue(response());
      expect(await polishTextStrict(config(), "raw")).toEqual({
        error: name === "reasoning without final text" ? "empty" : "badResponse",
      });
    },
  );

  it("aborts an in-flight request and skips an already cancelled request", async () => {
    const controller = new AbortController();
    fetcher.mockResolvedValue(stalledBody());
    const result = polishTextStrict(config(), "raw", controller.signal);
    await Promise.resolve();
    controller.abort();
    expect(await result).toEqual({ error: "aborted" });
    expect(await polishTextStrict(config(), "raw", controller.signal)).toEqual({ error: "aborted" });
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("custom model polish", () => {
  it("tests the real polish probe at a complete URL, allowing empty credentials", async () => {
    fetcher.mockResolvedValue(chat("明天下午三点开会。"));
    const settings = config({
      polishBaseUrl: "http://localhost:1234/v1/chat/completions/?tenant=one",
      hotwords: ["Yun-speak"],
    });
    expect(await testPolish(settings)).toEqual({ ok: true, detail: "local-chat · chat → text" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0]![0]).toBe("http://localhost:1234/v1/chat/completions?tenant=one");
    expect(optionsAt().method).toBe("POST");
    expect(optionsAt().headers).toEqual({ "Content-Type": "application/json" });
    const body = payloadAt();
    expect(body).toEqual(buildPolishPayload(settings, POLISH_PROBE_TRANSCRIPT));
    expect(JSON.parse(body.messages[1]!.content)).toEqual({
      transcript: POLISH_PROBE_TRANSCRIPT,
      hotwords: ["Yun-speak"],
    });
    expect(body.max_tokens).toBeGreaterThanOrEqual(128);
    expect(body.max_tokens).toBeLessThanOrEqual(4096);
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("stream");
    expect(optionsAt().signal.aborted).toBe(false);
  });

  it.each(invalidReplies)("rejects $name in capability replies", async ({ response }) => {
    fetcher.mockResolvedValue(response());
    expect((await testPolish(config())).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("preserves HTTP failures and refuses invalid URLs without a request", async () => {
    fetcher.mockResolvedValue(Response.json({ error: { message: "missing model" } }, { status: 404 }));
    expect(await testPolish(config())).toEqual({ ok: false, detail: "HTTP 404 missing model" });
    fetcher.mockClear();
    for (const polishBaseUrl of ["file:///tmp", "not a URL", "  "]) {
      expect((await testPolish(config({ polishBaseUrl }))).ok).toBe(false);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the same Agent task for dictation and the settings probe, ignoring legacy config", async () => {
    fetcher.mockImplementation(async () => chat("明天发版本。"));
    const settings = {
      ...config({ hotwords: ["Yun-speak"] }),
      style: "LEGACY_STYLE_INJECTION",
      personaId: "legacy-id",
      personas: [{ id: "legacy-id", prompt: "LEGACY_SAVED_INJECTION" }],
    };
    expect(await polishText(settings, "嗯明天发版本")).toBe("明天发版本。");
    expect((await testPolish(settings)).ok).toBe(true);
    const body = payloadAt();
    expect(body).toEqual(buildPolishPayload(settings, "嗯明天发版本"));
    expect(body.messages[0]!.role).toBe("system");
    expect(body.messages[0]!.content).toMatch(/Agent/u);
    expect(body.messages[0]).toEqual(payloadAt(1).messages[0]);
    expect(JSON.parse(body.messages[1]!.content)).toEqual({
      transcript: "嗯明天发版本", hotwords: ["Yun-speak"],
    });
    for (const payload of [body, payloadAt(1)]) {
      expect(Object.keys(JSON.parse(payload.messages[1]!.content)).sort()).toEqual(["hotwords", "transcript"]);
      expect(JSON.stringify(payload)).not.toMatch(/LEGACY_|legacy-id|"(?:style|personas|personaId)"/u);
    }
    expect(body.max_tokens).toBe(128);
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("stream");
    expect(optionsAt().headers).not.toHaveProperty("Authorization");
  });

  // Model replies here are transport fixtures, not evidence of live-model semantic quality.
  it.each([
    {
      name: "scoped frontend changes and a later cancellation of settings work",
      transcript: "更新星图项目首页的统计卡片，顺便改设置页。等等，设置页这次先别动。本次仅修改前端，不改后端，不提交 Git。请先给方案，等我确认以后再开发。",
      output: "请先提供星图项目首页统计卡片的修改方案，等我确认后再开发。\n\n约束：\n- 设置页暂不修改。\n- 仅修改前端，不改后端。\n- 不提交 Git。",
    },
    {
      name: "a question that must remain a question without execution",
      transcript: "为什么 ASR 测试返回 404？请先分析原因，不要修改代码，也不要执行 npm run build。",
      output: "为什么 ASR 测试返回 404？请先分析原因，不要修改代码，也不要执行 npm run build。",
    },
  ])("preserves the complete input and returned request for $name", async ({ transcript, output }) => {
    fetcher.mockResolvedValue(chat(output));
    const fallback = vi.fn();
    expect(await polishText(config(), "  " + transcript + "  ", fallback)).toBe(output);
    expect(JSON.parse(payloadAt().messages[1]!.content)).toEqual({ transcript, hotwords: [] });
    expect(fallback).not.toHaveBeenCalled();
  });

  it("sends raw trimmed ASR to the model even when local transformations are enabled", async () => {
    const transcript = "嗯我觉得那个变量就叫 model_id，先检查 D:\\star-map\\src\\Home.tsx，接口 https://api.example.test/v1，参数 --dry-run，模型 DeepSeek。三点半再讨论，不要改成确定需求。";
    fetcher.mockResolvedValue(chat(transcript));
    const settings = config({ enhancedPunct: true, itn: true, hotwords: ["DeepSeek", "Home.tsx"] });
    expect(await polishText(settings, "\n  " + transcript + "  \n")).toBe(transcript);
    expect(JSON.parse(payloadAt().messages[1]!.content)).toEqual({
      transcript, hotwords: ["DeepSeek", "Home.tsx"],
    });
    expect(correctHotwords).not.toHaveBeenCalled();
    expect(applyItn).not.toHaveBeenCalled();
    expect(punctuate).not.toHaveBeenCalled();
  });

  it("returns trimmed ASR unchanged on cloud failure, including meaningful words and final punctuation", async () => {
    const transcript = "嗯我觉得那个选项可能先别动。三点半再讨论，不能删除 model_id，也不要执行 npm run build。";
    fetcher.mockRejectedValue(new Error("offline"));
    const fallback = vi.fn();
    expect(await polishText(config({ enhancedPunct: true, itn: true, hotwords: ["model_id"] }), "  " + transcript + "\n", fallback)).toBe(transcript);
    expect(JSON.parse(payloadAt().messages[1]!.content).transcript).toBe(transcript);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(correctHotwords).not.toHaveBeenCalled();
    expect(applyItn).not.toHaveBeenCalled();
    expect(punctuate).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it("keeps local cleanup, ITN, hotwords and punctuation available when the model is disabled", async () => {
    const settings = config({ polishEnabled: false, enhancedPunct: true, itn: true, hotwords: ["星图"] });
    const cleaned = "请保留这段用于本地输入的完整原文";
    expect(await polishText(settings, "嗯" + cleaned)).toBe(cleaned);
    expect(punctuate).toHaveBeenCalledWith(cleaned);
    expect(applyItn).toHaveBeenCalledTimes(1);
    expect(correctHotwords).toHaveBeenCalledWith(cleaned, ["星图"]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it.each([false, true])("logs only aggregate success metadata when changed=%s", async (changed) => {
    const apiKey = "unit-test-success-private-key";
    const transcript = "嗯这是测试输入中的私密内容。";
    const output = changed ? "这是整理后仍需保密的输出。" : transcript;
    fetcher.mockResolvedValue(chat(output));
    expect(await polishText(config({ polishApiKey: apiKey }), "  " + transcript + "  ")).toBe(output);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(vi.mocked(log.info).mock.calls[0]).toEqual([
      expect.any(String),
      { elapsedMs: expect.any(Number), inputChars: transcript.length, outputChars: output.length, changed },
    ]);
    const logged = JSON.stringify([...vi.mocked(log.info).mock.calls, ...vi.mocked(log.warn).mock.calls, ...vi.mocked(log.debug).mock.calls]);
    for (const privateText of [apiKey, transcript, output]) expect(logged).not.toContain(privateText);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("increases the output budget for longer dictation but keeps a hard cap", async () => {
    fetcher.mockResolvedValue(chat("done"));
    await polishText(config(), Array.from({ length: 1000 }, (_, i) => "第" + i + "项保留内容").join("，"));
    expect(payloadAt().max_tokens).toBe(4096);
  });

  it.each(invalidReplies)("falls back once for $name instead of landing invalid output", async ({ response }) => {
    fetcher.mockResolvedValue(response());
    const fallback = vi.fn();
    expect(await polishText(config(), "嗯保留原文", fallback)).toBe("嗯保留原文");
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("rejects output that is empty after removing wrapper quotes", async () => {
    fetcher.mockResolvedValue(chat('""'));
    const fallback = vi.fn();
    expect(await polishText(config(), "嗯保留原文", fallback)).toBe("嗯保留原文");
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it.each(["HTTP", "network"])("logs diagnostic metadata without keys, input or raw %s errors", async (failure) => {
    const apiKey = "unit-test-placeholder-key";
    const transcript = "私密内容只在这段测试里出现";
    const providerDetail = "provider-private-response " + apiKey + " " + transcript;
    if (failure === "HTTP") {
      fetcher.mockResolvedValue(Response.json({ error: { message: providerDetail } }, { status: 401 }));
    } else {
      fetcher.mockRejectedValue(new Error(providerDetail));
    }
    const fallback = vi.fn();
    expect(await polishText(config({ polishApiKey: apiKey }), transcript, fallback)).toBe(transcript);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify([...vi.mocked(log.warn).mock.calls, ...vi.mocked(log.debug).mock.calls, ...vi.mocked(log.info).mock.calls]);
    for (const privateText of [apiKey, transcript, providerDetail]) expect(logged).not.toContain(privateText);
    expect(vi.mocked(log.warn).mock.calls[0]).toEqual([
      expect.any(String),
      expect.objectContaining({
        reason: expect.any(String), elapsedMs: expect.any(Number), inputChars: transcript.length,
      }),
    ]);
  });

  it("does not issue requests when cancelled before start or LLM is disabled", async () => {
    const controller = new AbortController(); controller.abort();
    const fallback = vi.fn();
    expect(await polishText(config(), "嗯原文", fallback, controller.signal)).toBe("嗯原文");
    expect(await polishText(config({ polishEnabled: false }), "嗯原文", fallback)).toBe("原文");
    expect(usesLlmPolish(config({ polishBaseUrl: "  " }))).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("skips model requests for whitespace-only ASR", async () => {
    const fallback = vi.fn();
    expect(await polishText(config(), " \n\t ", fallback)).toBe("");
    expect(fetcher).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });

  it("keeps local continuous-dictation punctuation and existing selection rewrite behavior", async () => {
    expect(await polishText(config({ polishEnabled: false }), "这是原文")).toBe("这是原文");
    fetcher.mockResolvedValue(chat("改写结果"));
    expect(await rewriteSelection(config(), "原文", "把 404 改为 400")).toBe("改写结果");
    expect(payloadAt().messages[0]!.content).toContain("原文");
  });

  it("warms a configured enabled endpoint without invoking a model", async () => {
    fetcher.mockResolvedValue(new Response(null));
    preconnectPolish(config({ polishBaseUrl: "http://polish-warmup.test:4321/v1" }));
    await Promise.resolve();
    expect(optionsAt().method).toBe("HEAD");
    expect(optionsAt().body).toBeUndefined();
  });
});

describe("probe and actual polish provider policy", () => {
  it.each([
    { name: "saved DeepSeek flash root", url: "https://api.deepseek.com", model: "deepseek-flash", thinking: true },
    { name: "DeepSeek v4 pro", url: "https://api.deepseek.com/v1", model: "deepseek-v4-pro", thinking: true },
    { name: "trimmed modern model", url: " https://API.DEEPSEEK.COM/v1 ", model: " deepseek-flash ", thinking: true },
    { name: "HTTP official host", url: "http://api.deepseek.com/v1", model: "deepseek-v4-pro", thinking: true },
    { name: "generic local endpoint", url: "http://localhost:1234/v1", model: "local-chat", thinking: false },
    { name: "modern model on local endpoint", url: "http://localhost:1234/v1", model: "deepseek-flash", thinking: false },
    { name: "another provider", url: "https://api.openai.com/v1", model: "deepseek-v4-pro", thinking: false },
    { name: "hostname suffix spoof", url: "https://api.deepseek.com.evil.example/v1", model: "deepseek-flash", thinking: false },
    { name: "userinfo spoof", url: "https://api.deepseek.com@evil.example/v1", model: "deepseek-v4-pro", thinking: false },
    { name: "path spoof", url: "https://evil.example/api.deepseek.com", model: "deepseek-flash", thinking: false },
    { name: "legacy chat", url: "https://api.deepseek.com", model: "deepseek-chat", thinking: false },
    { name: "legacy reasoner", url: "https://api.deepseek.com", model: "deepseek-reasoner", thinking: false },
    { name: "nonexact modern name", url: "https://api.deepseek.com", model: "DeepSeek-Flash", thinking: false },
  ])("applies $name policy equally to probe and dictation", async ({ url, model, thinking }) => {
    fetcher.mockImplementation(async () => chat("明天三点开会。"));
    const settings = config({ polishBaseUrl: url, polishModel: model, hotwords: ["Yun-speak"] });
    const fallback = vi.fn();
    expect((await testPolish(settings)).ok).toBe(true);
    expect(await polishText(settings, "嗯明天三点开会", fallback)).toBe("明天三点开会。");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(payloadAt()).toEqual(buildPolishPayload(settings, POLISH_PROBE_TRANSCRIPT));
    expect(payloadAt(1)).toEqual(buildPolishPayload(settings, "嗯明天三点开会"));
    expect(payloadAt().messages[0]).toEqual(payloadAt(1).messages[0]);
    for (const body of [payloadAt(), payloadAt(1)]) {
      expect(body.model).toBe(model.trim());
      expect(body.max_tokens).toBeGreaterThanOrEqual(128);
      expect(body.max_tokens).toBeLessThanOrEqual(4096);
      if (thinking) expect(body.thinking).toEqual({ type: "disabled" });
      else expect(body).not.toHaveProperty("thinking");
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("stream");
    }
    expect(fallback).not.toHaveBeenCalled();
  });
});

describe("eight-second polish deadline and cancellation", () => {
  it.each(["probe", "dictation"] as const)("bounds a stalled %s connection or body at exactly eight seconds", async (mode) => {
    vi.useFakeTimers();
    for (const phase of ["connection", "body"] as const) {
      fetcher.mockReset();
      if (phase === "connection") fetcher.mockImplementation(() => new Promise<Response>(() => undefined));
      else fetcher.mockResolvedValue(stalledBody());
      const fallback = vi.fn();
      const started = Date.now();
      let settled = false;
      const pending = mode === "probe"
        ? testPolish(config())
        : polishText(config(), "嗯原始内容", fallback);
      void pending.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(7_999);
      expect(settled).toBe(false);
      expect(optionsAt().signal.aborted).toBe(false);
      expect(fallback).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(settled).toBe(true);
      if (mode === "probe") {
        expect(result).toMatchObject({ ok: false, detail: expect.stringContaining("timed out after 8000 ms") });
        expect(fallback).not.toHaveBeenCalled();
      } else {
        expect(result).toBe("嗯原始内容");
        expect(fallback).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ reason: "timeout", elapsedMs: 8_000 }));
      }
      expect(Date.now() - started).toBe(8_000);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(optionsAt().signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it.each(["probe", "dictation"] as const)("accepts a complete %s response just before the deadline", async (mode) => {
    vi.useFakeTimers();
    fetcher.mockImplementation(() => new Promise<Response>((resolve) => {
      setTimeout(() => resolve(chat("完整结果")), 7_999);
    }));
    const fallback = vi.fn();
    const pending = mode === "probe" ? testPolish(config()) : polishText(config(), "原始内容", fallback);
    await vi.advanceTimersByTimeAsync(7_999);
    if (mode === "probe") expect(await pending).toMatchObject({ ok: true });
    else expect(await pending).toBe("完整结果");
    expect(optionsAt().signal.aborted).toBe(false);
    expect(fallback).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["probe", "dictation"] as const)("keeps a token compatibility retry inside the same %s deadline and policy", async (mode) => {
    vi.useFakeTimers();
    fetcher
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json({ error: { message: "max_tokens is unsupported; use max_completion_tokens" } }, { status: 400 })), 7_000);
      }))
      .mockImplementationOnce(() => new Promise<Response>(() => undefined));
    const settings = config({ polishBaseUrl: "https://api.deepseek.com", polishModel: "deepseek-flash" });
    const fallback = vi.fn();
    let settled = false;
    const pending = mode === "probe" ? testPolish(settings) : polishText(settings, "原始内容", fallback);
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const first = payloadAt();
    const second = JSON.parse(optionsAt(1).body);
    const { max_tokens, ...rest } = first;
    expect(second).toEqual({ ...rest, max_completion_tokens: max_tokens });
    expect(second.thinking).toEqual({ type: "disabled" });
    expect(optionsAt(1).signal).toBe(optionsAt().signal);
    await vi.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    if (mode === "probe") expect(await pending).toMatchObject({ ok: false, detail: expect.stringContaining("8000 ms") });
    else {
      expect(await pending).toBe("原始内容");
      expect(fallback).toHaveBeenCalledTimes(1);
    }
    expect(optionsAt(1).signal.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["connection", "body"] as const)("cancels a stalled %s promptly without a fallback or private logging", async (phase) => {
    vi.useFakeTimers();
    if (phase === "connection") fetcher.mockImplementation(() => new Promise<Response>(() => undefined));
    else fetcher.mockResolvedValue(stalledBody());
    const controller = new AbortController();
    const fallback = vi.fn();
    const transcript = "  嗯原始内容。  ";
    const pending = polishText(config(), transcript, fallback, controller.signal);
    await vi.advanceTimersByTimeAsync(100);
    expect(JSON.parse(payloadAt().messages[1]!.content).transcript).toBe("嗯原始内容。");
    controller.abort(new Error("cancelled by caller"));
    expect(await pending).toBe(transcript);
    expect(optionsAt().signal.aborted).toBe(true);
    expect(fallback).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fallback).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("discards a late complete response after explicit cancellation", async () => {
    vi.useFakeTimers();
    let complete: (response: Response) => void = () => { throw new Error("fetch has not started"); };
    fetcher.mockImplementation(() => new Promise<Response>((resolve) => { complete = resolve; }));
    const controller = new AbortController();
    const fallback = vi.fn();
    const pending = polishText(config(), "嗯原始内容", fallback, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await pending).toBe("嗯原始内容");
    complete(chat("迟到的结果不能粘贴"));
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await pending).toBe("嗯原始内容");
    expect(fallback).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("voice translation", () => {
  it.each(["```\nHello\n```", "```text\r\nTranslation: Hello\r\n```"])(
    "removes a whole Markdown fence from %j", async content => {
      fetcher.mockResolvedValue(chat(content));
      expect(await translateText(config(), "source", "en")).toBe("Hello");
    },
  );

  it("rejects an empty translation model without making a request", async () => {
    expect(await translateText(config({ polishModel: "  " }), "source", "en")).toEqual({ error: "empty" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["```\n  \t\n```", "```text\r\n \r\n```", "```\n```"])(
    "rejects blank fenced output for translation and rewrite from %j", async content => {
      fetcher.mockResolvedValueOnce(chat(content)).mockResolvedValueOnce(chat(content));
      expect(await translateText(config(), "source", "en")).toEqual({ error: "empty" });
      expect(await rewriteSelection(config(), "source", "rewrite")).toEqual({ error: "empty" });
    },
  );

  it("uses corrected source text and the target language even with polish disabled", async () => {
    const settings = config({ polishEnabled: false, polishBaseUrl: "https://api.deepseek.com/v1", polishModel: "deepseek-flash", polishApiKey: "key", hotwords: ["Orca"] });
    vi.mocked(correctHotwords).mockReturnValueOnce("Orca 2?");
    fetcher.mockResolvedValue(chat("Here is the translation: “Orca 2？”"));
    expect(await translateText(settings, "Orka 2?", "ja")).toBe("Orca 2？");
    expect(correctHotwords).toHaveBeenCalledWith("Orka 2?", ["Orca"]);
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(optionsAt().headers.Authorization).toBe("Bearer key");
    expect(payloadAt()).toMatchObject({
      model: "deepseek-flash", thinking: { type: "disabled" },
      messages: [{ role: "system", content: expect.stringContaining("Japanese") }, { role: "user", content: "Orca 2?" }],
    });
    expect(payloadAt().messages[0]!.content).toContain("answer questions");
  });

  it.each([
    [() => chat(" "), "empty"], [() => chat("partial", "length"), "badResponse"],
    [() => new Response("invalid"), "badResponse"], [() => Response.json({}), "badResponse"],
    [() => new Response("offline", { status: 503 }), "http"],
  ] as const)("classifies invalid responses without returning the source", async (response, error) => {
    fetcher.mockResolvedValue(response());
    expect(await translateText(config(), "source", "en")).toMatchObject({ error });
  });

  it("strips a translated heading and surrounding quotes", async () => {
    fetcher.mockResolvedValue(chat("翻译结果如下：“你好”"));
    expect(await translateText(config(), "Hello", "zh-CN")).toBe("你好");
  });

  it("reports a network failure", async () => {
    fetcher.mockRejectedValue(new TypeError("fetch failed"));
    expect(await translateText(config(), "source", "en")).toEqual({ error: "network" });
  });

  it.each(["aborted", "timeout"])("stops a stalled request on %s", async error => {
    vi.useFakeTimers();
    const controller = new AbortController();
    fetcher.mockImplementation(() => new Promise<Response>(() => undefined));
    const result = translateText(config(), "source", "fr", controller.signal);
    await vi.advanceTimersByTimeAsync(29999);
    expect(optionsAt().signal.aborted).toBe(false);
    if (error === "aborted") controller.abort();
    else await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ error });
    expect(optionsAt().signal.aborted).toBe(true);
  });
});
