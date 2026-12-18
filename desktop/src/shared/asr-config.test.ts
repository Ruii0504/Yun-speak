import { describe, expect, it } from "vitest";
import type { Settings } from "./types";
import { ASR_PROVIDERS, SEED_ASR_RESOURCES, recognitionModel, seedAsrConfigured, validateAsrSettingsPatch } from "./asr-config";

function settings(patch: Partial<Settings> = {}): Settings {
  return {
    asrProvider: "seed-asr", seedAsrAuthMode: "api-key", seedAsrApiKey: "api-key",
    seedAsrAppId: "app-id", seedAsrAccessToken: "token", seedAsrResourceId: "volc.seedasr.sauc.duration",
    asrModel: "unrelated-openai-model", localModel: "sensevoice-small", ...patch,
  } as Settings;
}

// Exercise IPC/import input with runtime-invalid values as well as typed callers.
const invalidPatches: Array<[string, unknown]> = [
  ["asrProvider", "unknown-provider"], ["asrProvider", ""], ["asrProvider", null],
  ["seedAsrAuthMode", "automatic"], ["seedAsrAuthMode", ""], ["seedAsrAuthMode", false],
  ["seedAsrResourceId", "volc.bigasr.sauc.duration"], ["seedAsrResourceId", ""],
  ["seedAsrResourceId", "wss://example.invalid"], ["seedAsrResourceId", null],
];

describe("ASR provider and Seed configuration", () => {
  it("accepts each known provider and only the two Seed 2.0 resource IDs", () => {
    for (const asrProvider of ASR_PROVIDERS) expect(() => validateAsrSettingsPatch({ asrProvider })).not.toThrow();
    expect(SEED_ASR_RESOURCES).toEqual(["volc.seedasr.sauc.duration", "volc.seedasr.sauc.concurrent"]);
    for (const seedAsrResourceId of SEED_ASR_RESOURCES) {
      for (const seedAsrAuthMode of ["api-key", "legacy"] as const) {
        expect(() => validateAsrSettingsPatch({ seedAsrResourceId, seedAsrAuthMode })).not.toThrow();
        expect(seedAsrConfigured(settings({ seedAsrResourceId, seedAsrAuthMode }))).toBe(true);
      }
    }
    expect(() => validateAsrSettingsPatch({})).not.toThrow();
  });

  it.each(invalidPatches)("rejects invalid %s = %j", (key, value) => {
    expect(() => validateAsrSettingsPatch({ [key]: value } as Partial<Settings>)).toThrow();
  });

  it.each(["seedAsrApiKey", "seedAsrAppId", "seedAsrAccessToken"] as const)("validates runtime type, length and line breaks in %s", (key) => {
    for (const value of [undefined, null, 12, {}, "x".repeat(8193), "secret\nheader", "secret\rheader"]) {
      expect(() => validateAsrSettingsPatch({ [key]: value } as Partial<Settings>)).toThrow(/凭证/);
    }
    for (const value of ["", "valid-value", "x".repeat(8192)]) {
      expect(() => validateAsrSettingsPatch({ [key]: value })).not.toThrow();
    }
  });

  it("uses only the selected authentication mode to decide whether Seed is configured", () => {
    expect(seedAsrConfigured(settings({ seedAsrAuthMode: "api-key", seedAsrAppId: "", seedAsrAccessToken: "" }))).toBe(true);
    expect(seedAsrConfigured(settings({ seedAsrAuthMode: "api-key", seedAsrApiKey: "  " }))).toBe(false);
    expect(seedAsrConfigured(settings({ seedAsrAuthMode: "legacy", seedAsrApiKey: "" }))).toBe(true);
    expect(seedAsrConfigured(settings({ seedAsrAuthMode: "legacy", seedAsrAppId: "  " }))).toBe(false);
    expect(seedAsrConfigured(settings({ seedAsrAuthMode: "legacy", seedAsrAccessToken: "  " }))).toBe(false);
    expect(seedAsrConfigured(settings({ seedAsrResourceId: "volc.bigasr.sauc.duration" }))).toBe(false);
  });

  it("does not treat an unknown authentication mode as configured", () => {
    const corrupted = settings({ seedAsrAuthMode: "unknown" as Settings["seedAsrAuthMode"] });
    expect(seedAsrConfigured(corrupted)).toBe(false);
  });

  it.each([
    ["api-key", "seedAsrApiKey"],
    ["legacy", "seedAsrAppId"],
    ["legacy", "seedAsrAccessToken"],
  ] as const)("returns false without throwing when %s mode is missing %s", (seedAsrAuthMode, key) => {
    for (const value of [undefined, null]) {
      const incomplete = settings({ seedAsrAuthMode });
      Object.assign(incomplete, { [key]: value });
      expect(seedAsrConfigured(incomplete)).toBe(false);
    }
    const old = settings({ seedAsrAuthMode });
    Reflect.deleteProperty(old, key);
    expect(seedAsrConfigured(old)).toBe(false);
  });

  it.each(["seedAsrAuthMode", "seedAsrResourceId"] as const)("does not infer configuration when %s is absent", (key) => {
    for (const value of [undefined, null]) {
      const incomplete = settings();
      Object.assign(incomplete, { [key]: value });
      expect(seedAsrConfigured(incomplete)).toBe(false);
    }
    const old = settings();
    Reflect.deleteProperty(old, key);
    expect(seedAsrConfigured(old)).toBe(false);
  });

  it("handles an older configuration without any Seed fields", () => {
    const old = settings({ asrProvider: "doubao" });
    for (const key of ["seedAsrAuthMode", "seedAsrResourceId", "seedAsrApiKey", "seedAsrAppId", "seedAsrAccessToken"]) {
      Reflect.deleteProperty(old, key);
    }
    expect(seedAsrConfigured(old)).toBe(false);
  });

  it.each(["api-key", "legacy"] as const)("ignores absent inactive credentials in %s mode", (seedAsrAuthMode) => {
    const activeOnly = settings({ seedAsrAuthMode });
    const inactive = seedAsrAuthMode === "api-key" ? ["seedAsrAppId", "seedAsrAccessToken"] : ["seedAsrApiKey"];
    for (const key of inactive) Reflect.deleteProperty(activeOnly, key);
    expect(seedAsrConfigured(activeOnly)).toBe(true);
  });

  it("reports the fixed Seed model regardless of OpenAI/local model settings or resource billing mode", () => {
    for (const seedAsrResourceId of SEED_ASR_RESOURCES) {
      expect(recognitionModel(settings({ seedAsrResourceId, asrModel: "custom-model", localModel: "custom-local" }))).toBe("Seed-ASR 2.0");
    }
    expect(recognitionModel(settings({ asrProvider: "openai" }))).toBe("unrelated-openai-model");
    expect(recognitionModel(settings({ asrProvider: "local" }))).toBe("sensevoice-small");
    expect(recognitionModel(settings({ asrProvider: "chatgpt" }))).toBe("ChatGPT");
    expect(recognitionModel(settings({ asrProvider: "doubao" }))).toBe("豆包网页");
  });
});


describe("desktop quiet processing patch boundary", () => {
  it.each(["raw", "gain", "highpass", "highpass-gain", "highpass-fixed", "adaptive"] as const)("accepts existing quietProcessing mode %s", quietProcessing => {
    expect(() => validateAsrSettingsPatch({ quietProcessing })).not.toThrow();
  });
  it("accepts omitted or undefined quietProcessing", () => {
    expect(() => validateAsrSettingsPatch({})).not.toThrow();
    expect(() => validateAsrSettingsPatch({ quietProcessing: undefined })).not.toThrow();
  });
  it.each([null, "invalid-processing", false, 0, {}, []].map(value => [value]))("rejects invalid quietProcessing %j", quietProcessing => {
    expect(() => validateAsrSettingsPatch({ quietProcessing } as unknown as Partial<Settings>)).toThrow(/桌面音频处理/);
  });
});


describe("desktop-only fixed gain validation", () => {
  it.each([0, 8, 16, 30, undefined])("accepts gain %s", quietFixedGainDb => {
    expect(() => validateAsrSettingsPatch({ quietFixedGainDb })).not.toThrow();
  });
  it.each([-1, 31, Infinity, NaN, null, "16"])('rejects gain %s', quietFixedGainDb => {
    expect(() => validateAsrSettingsPatch({ quietFixedGainDb } as unknown as Partial<Settings>)).toThrow();
  });
});
