import { describe, expect, it } from "vitest";
import { ASR_PRESETS, LLM_PRESETS, isModelInPreset, matchPresetByUrl, normalizePresetBaseUrl, shouldClearApiKeyOnUrlChange } from "./modelPresets";

describe("model presets", () => {
  it("keeps the language and transcription catalogs separate", () => {
    expect(LLM_PRESETS.map(preset => preset.id)).toEqual([
      "deepseek", "volcengine_ark", "stepfun", "moonshot", "aliyun_bailian", "zhipu", "tencent_hunyuan",
      "tencent_token_plan", "minimax", "siliconflow", "openai", "openrouter", "groq", "mistral", "custom_openai",
    ]);
    expect(ASR_PRESETS.map(preset => preset.id)).toEqual([
      "openai", "siliconflow", "groq", "fireworks", "mistral", "local_compat", "custom_openai",
    ]);
    expect(ASR_PRESETS.flatMap(preset => preset.models)).not.toContain("qwen3-asr-flash");
  });

  it.each([LLM_PRESETS, ASR_PRESETS].map(presets => ({ presets })))("matches each address and falls back to custom", ({ presets }) => {
    for (const preset of presets) {
      if (preset.isCustom) continue;
      expect(matchPresetByUrl(presets, preset.url + "///")).toBe(preset);
      expect(preset.models.length).toBeGreaterThan(0);
      expect(isModelInPreset(preset, preset.models[0]!)).toBe(true);
      expect(isModelInPreset(preset, "private-model")).toBe(false);
    }
    for (const url of ["", "invalid", "https://example.test/v1"]) {
      expect(matchPresetByUrl(presets, url)).toMatchObject({ id: "custom_openai", isCustom: true, url: "", models: [] });
    }
  });

  it("normalizes the origin and trailing slashes while preserving the path and query", () => {
    expect(normalizePresetBaseUrl("https://API.EXAMPLE.TEST:443/V1///?a=1#part")).toBe("https://api.example.test/V1?a=1");
    expect(normalizePresetBaseUrl("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000");
  });

  it("clears only the saved key when the normalized address changes", () => {
    const url = "https://api.example.test/v1";
    expect(shouldClearApiKeyOnUrlChange(url, "key", url + "/", "key")).toBe(false);
    expect(shouldClearApiKeyOnUrlChange(url, "key", url + "/other", "key")).toBe(true);
    expect(shouldClearApiKeyOnUrlChange(url + "?a=1", " key ", url + "?a=2", " key ")).toBe(true);
    expect(shouldClearApiKeyOnUrlChange(url, "  ", url + "/other", "")).toBe(false);
    expect(shouldClearApiKeyOnUrlChange(url, "key", "https://other.test/v1", "key")).toBe(true);
    expect(shouldClearApiKeyOnUrlChange(url, "key", "https://other.test/v1", "new-key")).toBe(false);
    expect(shouldClearApiKeyOnUrlChange(url, "", "https://other.test/v1", "")).toBe(false);
  });
});
