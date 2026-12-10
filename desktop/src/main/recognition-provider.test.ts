import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";

const providers = vi.hoisted(() => {
  const session = { pushPcm: vi.fn(), finish: vi.fn(async () => "recognized"), cancel: vi.fn() };
  return {
    session, seed: vi.fn((_options: import("./seed-asr").SeedAsrOptions) => session),
    doubao: vi.fn(async (_language: string, _onPartial: (text: string) => void) => session),
    openai: vi.fn(() => session), chunked: vi.fn(() => session),
    chatgpt: vi.fn(() => session), local: vi.fn(() => session),
  };
});
vi.mock("./asr", () => ({ startOpenAiAsrSession: providers.openai, startChatgptAsrSession: providers.chatgpt, startLocalAsrSession: providers.local }));
vi.mock("./chunked-asr", () => ({ startChunkedOpenAiSession: providers.chunked }));
vi.mock("./doubao", () => ({ startDoubaoSession: providers.doubao }));
vi.mock("./seed-asr", () => ({ startSeedAsr: providers.seed }));
import { startConfiguredAsr } from "./recognition-provider";

function settings(patch: Partial<Settings> = {}): Settings {
  return {
    asrProvider: "seed-asr", seedAsrAuthMode: "api-key", seedAsrApiKey: "new-key",
    seedAsrAppId: "legacy-app", seedAsrAccessToken: "legacy-token", seedAsrResourceId: "volc.seedasr.sauc.duration",
    language: "zh", itn: false, hotwords: ["轻说"], quietMode: false,
    asrBaseUrl: "https://unrelated.invalid", asrModel: "unrelated-model", ...patch,
  } as Settings;
}
const factories = () => [providers.seed, providers.doubao, providers.openai, providers.chunked, providers.chatgpt, providers.local];
beforeEach(() => { vi.clearAllMocks(); });

describe("configured ASR provider routing", () => {
  it.each(["api-key", "legacy"] as const)("passes only %s credentials, the selected resource, observer and abort signal to Seed", async (seedAsrAuthMode) => {
    const config = settings({ seedAsrAuthMode, seedAsrResourceId: "volc.seedasr.sauc.concurrent" });
    const before = structuredClone(config);
    const onPartial = vi.fn(); const signal = new AbortController().signal;
    expect(await startConfiguredAsr(config, onPartial, true, signal)).toBe(providers.session);
    expect(providers.seed).toHaveBeenCalledExactlyOnceWith({
      apiKey: seedAsrAuthMode === "api-key" ? "new-key" : "",
      appId: seedAsrAuthMode === "legacy" ? "legacy-app" : "",
      accessToken: seedAsrAuthMode === "legacy" ? "legacy-token" : "",
      resourceId: "volc.seedasr.sauc.concurrent", language: "zh", itn: false,
      hotwords: ["轻说"], onPartial, signal,
    });
    expect(config).toEqual(before);
    for (const factory of factories().slice(1)) expect(factory).not.toHaveBeenCalled();
  });

  it.each([true, false])("routes Seed with quietMode=%s directly for diagnostic/non-streaming calls", async (quietMode) => {
    await startConfiguredAsr(settings({ quietMode }), undefined, false);
    expect(providers.seed).toHaveBeenCalledOnce();
    expect(providers.seed.mock.calls[0]![0]).not.toHaveProperty("baseUrl");
    expect(providers.seed.mock.calls[0]![0]).not.toHaveProperty("model");
    expect(providers.chunked).not.toHaveBeenCalled();
    expect(providers.openai).not.toHaveBeenCalled();
  });

  it.each(["unknown", "", null])("rejects unknown provider %j without starting any session", async (asrProvider) => {
    await expect(startConfiguredAsr(settings({ asrProvider } as Partial<Settings>))).rejects.toThrow(/配置无效/);
    for (const factory of factories()) expect(factory).not.toHaveBeenCalled();
  });

  it("propagates a Seed validation failure without falling back to another provider", async () => {
    const error = new Error("Seed credentials invalid");
    providers.seed.mockImplementationOnce(() => { throw error; });
    await expect(startConfiguredAsr(settings())).rejects.toBe(error);
    for (const factory of factories().slice(1)) expect(factory).not.toHaveBeenCalled();
  });

  it("keeps the OpenAI streaming versus quiet/non-streaming selection", async () => {
    const onPartial = vi.fn(); const config = settings({ asrProvider: "openai" });
    await startConfiguredAsr(config, onPartial);
    expect(providers.chunked).toHaveBeenCalledExactlyOnceWith(config, onPartial);
    for (const [quietMode, streaming] of [[true, true], [false, false]] as const) {
      const buffered = settings({ asrProvider: "openai", quietMode });
      await startConfiguredAsr(buffered, onPartial, streaming);
      expect(providers.openai).toHaveBeenLastCalledWith(buffered);
    }
    expect(providers.openai).toHaveBeenCalledTimes(2);
    expect(providers.seed).not.toHaveBeenCalled();
  });

  it("preserves local, ChatGPT and legacy Doubao routing", async () => {
    const onPartial = vi.fn();
    const local = settings({ asrProvider: "local" }); await startConfiguredAsr(local, onPartial);
    expect(providers.local).toHaveBeenCalledExactlyOnceWith(local, onPartial);
    const chatgpt = settings({ asrProvider: "chatgpt" }); await startConfiguredAsr(chatgpt, onPartial);
    expect(providers.chatgpt).toHaveBeenCalledExactlyOnceWith(chatgpt);
    await startConfiguredAsr(settings({ asrProvider: "doubao" }), onPartial);
    expect(providers.doubao).toHaveBeenLastCalledWith("zh", onPartial);
    await startConfiguredAsr(settings({ asrProvider: "doubao" }));
    const fallbackObserver = providers.doubao.mock.calls.at(-1)![1];
    expect(fallbackObserver).toBeTypeOf("function");
    expect(() => fallbackObserver!("partial")).not.toThrow();
    expect(providers.seed).not.toHaveBeenCalled();
  });
});
