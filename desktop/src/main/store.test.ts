import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";

const fixtures = vi.hoisted(() => ({ stores: new Map<string, { data: Record<string, any> }>(), failWrites: false }));
vi.mock("electron", () => ({ app: { getPath: () => "unused-test-data", getLocale: () => "zh-CN" } }));
vi.mock("electron-log/main.js", () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("node:fs", () => ({ copyFileSync: vi.fn(), existsSync: () => false, readFileSync: vi.fn(), renameSync: vi.fn(), writeFileSync: vi.fn() }));
vi.mock("electron-store", () => ({ default: class {
  data: Record<string, any>;
  constructor(options: { name: string; defaults: Record<string, any> }) {
    this.data = structuredClone(options.defaults);
    if (options.name === "qingshuo") {
      Object.assign(this.data.settings, { polishEnabled: true, polishBaseUrl: "https://api.deepseek.com", polishModel: "deepseek-flash", polishApiKey: "local-polish-key", asrApiKey: "local-asr-key", hotwords: ["轻说"], personaId: "legacy", personaHotkeysEnabled: true, appPersonas: [{ match: "agent", personaId: "legacy" }], hotkeyToggle: "Alt+Q", doubleTapHandsFree: true, enhancedVad: true, vadAutoStop: true, vadSilenceMs: 1000, handsFreeParagraphs: true, paragraphBreakMs: 4000, voiceCommands: true });
      this.data.personas = [{ id: "legacy", prompt: "obsolete instructions" }];
    } else {
      this.data.history = [{ id: "old", at: 123, text: "保留的输出", raw: "保留的原文", durationMs: 456, personaName: "旧名称", personaId: "legacy" }];
    }
    fixtures.stores.set(options.name, this);
  }
  get store() { return this.data; }
  get(key: string) { return this.data[key]; }
  set(key: string | Record<string, unknown>, value?: unknown) { if (fixtures.failWrites) throw new Error("read-only settings"); if (typeof key === "string") this.data[key] = value; else Object.assign(this.data, key); }
  delete(key: string) { delete this.data[key]; }
} }));

import { buildConfigExport, getHistory, getSettings, parseConfigImport, setSettings } from "./store";
const migrated = new Map(Array.from(fixtures.stores, ([key, value]) => [key, structuredClone(value.data)]));
beforeEach(() => { fixtures.failWrites = false; for (const [key, data] of migrated) fixtures.stores.get(key)!.data = structuredClone(data); });

describe("retired local model ids", () => {
  // 内置 Parakeet 已下线：旧配置里的 id 必须有落点，否则设置页选中项既不在清单、也无下载源
  it("falls back to SenseVoice for a model id that is no longer shipped", () => {
    for (const id of ["parakeet-tdt-0.6b-v3", "parakeet-tdt-0.6b-v3-fp32"]) {
      fixtures.stores.get("qingshuo")!.data.settings.localModel = id;
      expect(getSettings().localModel).toBe("sensevoice-small");
      expect(setSettings({ theme: "system" }).localModel).toBe("sensevoice-small");
    }
  });
});

describe("retired writing-style configuration", () => {
  it("removes only retired metadata and preserves model credentials and history text on startup", () => {
    const saved = fixtures.stores.get("qingshuo")!.data;
    expect(saved).not.toHaveProperty("personas");
    for (const key of ["personaId", "personaHotkeysEnabled", "appPersonas", "hotkeyToggle", "doubleTapHandsFree", "enhancedVad", "vadAutoStop", "vadSilenceMs", "handsFreeParagraphs", "paragraphBreakMs", "voiceCommands"]) expect(saved.settings).not.toHaveProperty(key);
    expect(saved.settings).toMatchObject({ polishApiKey: "local-polish-key", asrApiKey: "local-asr-key", polishModel: "deepseek-flash", hotwords: ["轻说"] });
    expect(getHistory()).toEqual([{ id: "old", at: 123, text: "保留的输出", raw: "保留的原文", durationMs: 456 }]);
  });
  it("does not revive removed settings from stale IPC clients", () => {
    const next = setSettings({ theme: "dark", personaId: "revived", personaHotkeysEnabled: true, appPersonas: [{ match: "agent", personaId: "revived" }] } as Partial<Settings>);
    expect(next.theme).toBe("dark");
    for (const key of ["personaId", "personaHotkeysEnabled", "appPersonas"]) {
      expect(next).not.toHaveProperty(key);
      expect(fixtures.stores.get("qingshuo")!.data.settings).not.toHaveProperty(key);
    }
    expect(next.polishApiKey).toBe("local-polish-key");
  });
  it("ignores removed fields in legacy imports without losing supported preferences", () => {
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { theme: "dark", polishModel: "custom", personaId: "old", personaHotkeysEnabled: true, appPersonas: [] }, personas: [{ id: "old", prompt: "old" }] }));
    expect(parsed).toMatchObject({ settings: { theme: "dark", polishModel: "custom" }, ignored: 3 });
    expect(parsed).not.toHaveProperty("personas");
    expect(parsed!.settings).not.toHaveProperty("personaId");
  });
  it("exports current preferences without retired fields or credentials", () => {
    const data = buildConfigExport();
    expect(data).not.toHaveProperty("personas");
    for (const key of ["personaId", "personaHotkeysEnabled", "appPersonas", "polishApiKey", "asrApiKey"]) expect(data.settings).not.toHaveProperty(key);
    expect(data.settings).toMatchObject({ polishModel: "deepseek-flash", hotwords: ["轻说"] });
    expect(getSettings().polishApiKey).toBe("local-polish-key");
  });
});


describe("quiet setting persistence", () => {
  it("persists and exports the new preference, rejecting removed fields on import", () => {
    setSettings({quietMode:true});expect(getSettings().quietMode).toBe(true);expect(buildConfigExport().settings.quietMode).toBe(true);
    const imported = parseConfigImport(JSON.stringify({app:"qingshuo",configVersion:1,settings:{quietMode:true,hotkeyToggle:"Alt+Q",enhancedVad:true}}));
    expect(imported!.settings).toMatchObject({quietMode:true});expect(imported!.ignored).toBe(2);
  });
  it("reports failed quiet preference writes instead of returning an unsaved on state", () => {
    fixtures.failWrites=true;expect(()=>setSettings({quietMode:true})).toThrow("轻声设置未能保存");expect(getSettings().quietMode).toBe(false);
  });
});

describe("private phone relay configuration",()=>{
 it("does not silently redirect an empty address to the upstream service",()=>{setSettings({remoteRelayUrl:""});expect(getSettings().remoteRelayUrl).toBe("");});
 it("preserves a user-owned service",()=>{setSettings({remoteRelayUrl:"https://relay.example/relay"});expect(getSettings().remoteRelayUrl).toBe("https://relay.example/relay");});
});


describe("smart polish setting persistence", () => {
  it("persists off and on without clearing the model configuration or changing quiet mode", () => {
    const original = getSettings();
    for (const enabled of [false, true]) {
      const saved = setSettings({ polishEnabled: enabled });
      expect(getSettings().polishEnabled).toBe(enabled);
      expect(fixtures.stores.get("qingshuo")!.data.settings.polishEnabled).toBe(enabled);
      expect(saved).toMatchObject({
        polishBaseUrl: original.polishBaseUrl,
        polishApiKey: original.polishApiKey,
        polishModel: original.polishModel,
        quietMode: original.quietMode,
      });
    }
  });
  it.each([true, false])("keeps the saved value when a change to %s cannot be written", (enabled) => {
    setSettings({ polishEnabled: !enabled });
    fixtures.failWrites = true;
    expect(() => setSettings({ polishEnabled: enabled })).toThrow("智能润色设置未能保存");
    expect(getSettings().polishEnabled).toBe(!enabled);
  });
});


describe("Seed configuration persistence and portability", () => {
  const localCredentials = { seedAsrApiKey: "local-seed-key", seedAsrAppId: "local-seed-app", seedAsrAccessToken: "local-seed-token" };

  it("defaults to explicit API-key auth, the Seed 2.0 duration resource and empty credentials", () => {
    expect(getSettings()).toMatchObject({ seedAsrAuthMode: "api-key", seedAsrResourceId: "volc.seedasr.sauc.duration", seedAsrApiKey: "", seedAsrAppId: "", seedAsrAccessToken: "" });
  });

  it.each(["api-key", "legacy"] as const)("persists %s mode and all local credential fields without changing other provider configuration", (seedAsrAuthMode) => {
    const previous = getSettings();
    const patch = { asrProvider: "seed-asr" as const, seedAsrAuthMode, seedAsrResourceId: "volc.seedasr.sauc.concurrent", ...localCredentials };
    expect(setSettings(patch)).toMatchObject(patch);
    expect(getSettings()).toMatchObject({ ...patch, asrModel: previous.asrModel, asrApiKey: previous.asrApiKey, quietMode: previous.quietMode });
    expect(fixtures.stores.get("qingshuo")!.data.settings).toMatchObject(patch);
  });

  it("exports portable Seed preferences while omitting all three active/inactive credentials", () => {
    setSettings({ asrProvider: "seed-asr", seedAsrAuthMode: "legacy", seedAsrResourceId: "volc.seedasr.sauc.concurrent", ...localCredentials });
    const exported = buildConfigExport();
    expect(exported.settings).toMatchObject({ asrProvider: "seed-asr", seedAsrAuthMode: "legacy", seedAsrResourceId: "volc.seedasr.sauc.concurrent" });
    for (const [key, value] of Object.entries(localCredentials)) {
      expect(exported.settings).not.toHaveProperty(key);
      expect(JSON.stringify(exported)).not.toContain(value);
    }
    expect(getSettings()).toMatchObject(localCredentials);
  });

  it("imports Seed preferences without overwriting existing local credentials", () => {
    setSettings(localCredentials);
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: {
      asrProvider: "seed-asr", seedAsrAuthMode: "legacy", seedAsrResourceId: "volc.seedasr.sauc.concurrent",
      seedAsrApiKey: "foreign-key", seedAsrAppId: "foreign-app", seedAsrAccessToken: "foreign-token", theme: "dark",
    } }));
    expect(parsed).toMatchObject({ ignored: 3, settings: { asrProvider: "seed-asr", seedAsrAuthMode: "legacy", seedAsrResourceId: "volc.seedasr.sauc.concurrent", theme: "dark" } });
    for (const key of Object.keys(localCredentials)) expect(parsed!.settings).not.toHaveProperty(key);
    setSettings(parsed!.settings);
    expect(getSettings()).toMatchObject({ ...localCredentials, asrProvider: "seed-asr", seedAsrAuthMode: "legacy", theme: "dark" });
  });

  it("round-trips portable configuration without erasing a destination's local keys", () => {
    setSettings({ asrProvider: "seed-asr", seedAsrAuthMode: "api-key", ...localCredentials });
    const portable = JSON.stringify(buildConfigExport());
    const destination = { seedAsrApiKey: "destination-key", seedAsrAppId: "destination-app", seedAsrAccessToken: "destination-token" };
    setSettings({ ...destination, asrProvider: "local" });
    const parsed = parseConfigImport(portable)!;
    expect(parsed.ignored).toBe(0);
    setSettings(parsed.settings);
    expect(getSettings()).toMatchObject({ ...destination, asrProvider: "seed-asr", seedAsrAuthMode: "api-key" });
  });

  it.each([
    ["asrProvider", "unknown-provider"], ["asrProvider", null],
    ["seedAsrAuthMode", "automatic"], ["seedAsrAuthMode", false],
    ["seedAsrResourceId", "volc.bigasr.sauc.duration"], ["seedAsrResourceId", ""],
    ["seedAsrApiKey", 123], ["seedAsrAppId", null], ["seedAsrAccessToken", "token\nheader"],
  ])("rejects invalid %s before persisting any part of a settings patch", (key, value) => {
    const previous = structuredClone(getSettings());
    const persisted = structuredClone(fixtures.stores.get("qingshuo")!.data.settings);
    expect(() => setSettings({ theme: "dark", [key]: value } as Partial<Settings>)).toThrow();
    expect(getSettings()).toEqual(previous);
    expect(fixtures.stores.get("qingshuo")!.data.settings).toEqual(persisted);
  });

  it("discards invalid imported Seed enums and unknown fields while retaining valid preferences", () => {
    setSettings(localCredentials);
    const before = getSettings();
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: {
      asrProvider: "unknown-provider", seedAsrAuthMode: "automatic", seedAsrResourceId: "volc.bigasr.sauc.duration",
      seedAsrEndpoint: "wss://untrusted.invalid", seedAsrApiKey: null, seedAsrAppId: 12, seedAsrAccessToken: {}, theme: "dark",
    } }))!;
    expect(parsed).toEqual({ settings: { theme: "dark" }, ignored: 7 });
    setSettings(parsed.settings);
    expect(getSettings()).toMatchObject({ ...localCredentials, asrProvider: before.asrProvider, seedAsrAuthMode: before.seedAsrAuthMode, seedAsrResourceId: before.seedAsrResourceId, theme: "dark" });
  });
});


describe("phone capture settings whitelist", () => {
  const defaults = {
    echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    processing: "highpass-fixed", fixedGainDb: 0, comparisonPreset: "optimized",
  } as const;

  it("sanitizes old stored profiles on read and export without exposing nested credentials", () => {
    const persisted = fixtures.stores.get("qingshuo")!.data.settings;
    delete persisted.phoneCapture;
    expect(getSettings().phoneCapture).toEqual(defaults);
    persisted.phoneCapture = {
      noiseSuppression: true, echoCancellation: "true", autoGainControl: 1,
      processing: "gain", comparisonPreset: "unknown", fixedGainDb: "24",
      asrApiKey: "nested-api-key", relayCertificate: "nested-private-certificate",
    };
    const expected = { ...defaults, noiseSuppression: true };
    expect(getSettings().phoneCapture).toEqual(expected);
    expect(buildConfigExport().settings.phoneCapture).toEqual(expected);
    expect(getSettings().asrApiKey).toBe("local-asr-key");
  });

  it("merges only valid nested fields and leaves the other settings intact", () => {
    setSettings({ phoneCapture: { ...defaults, echoCancellation: true, autoGainControl: true, fixedGainDb: 30, processing: "highpass", comparisonPreset: "legacy" } });
    const expected = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, fixedGainDb: 30, processing: "highpass", comparisonPreset: "legacy" };
    for (const fixedGainDb of [-1, 31, Infinity, NaN, "12"]) {
      const next = setSettings({ phoneCapture: { noiseSuppression: true, echoCancellation: 0, processing: "gain", comparisonPreset: "invalid", fixedGainDb, token: "nested-secret" } } as unknown as Partial<Settings>);
      expect(next.phoneCapture).toEqual(expected);
      expect(fixtures.stores.get("qingshuo")!.data.settings.phoneCapture).toEqual(expected);
    }
    expect(getSettings().polishApiKey).toBe("local-polish-key");
  });

  it("counts rejected nested import fields individually and merges valid fields with local values", () => {
    setSettings({ phoneCapture: { ...defaults, echoCancellation: true, fixedGainDb: 7.5 } });
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: {
      theme: "dark", asrApiKey: "top-level-secret", phoneCapture: {
        noiseSuppression: true, comparisonPreset: "effects-off",
        fixedGainDb: 31, autoGainControl: "off", processing: "gain", privateKey: "nested-secret",
      },
    } }));
    const expected = { ...defaults, echoCancellation: true, noiseSuppression: true, fixedGainDb: 7.5, comparisonPreset: "effects-off" };
    expect(parsed).toEqual({ settings: { theme: "dark", phoneCapture: expected }, ignored: 5 });
    expect(getSettings().phoneCapture).toMatchObject({ noiseSuppression: false, comparisonPreset: "optimized" });
    setSettings(parsed!.settings);
    expect(buildConfigExport().settings.phoneCapture).toEqual(expected);
    expect(getSettings().asrApiKey).toBe("local-asr-key");
  });

  it.each([null, [], "invalid"])("rejects a malformed nested profile: %j", phoneCapture => {
    const oldSettings = getSettings().phoneCapture;
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { phoneCapture } }));
    expect(parsed).toEqual({ settings: {}, ignored: 1 });
    expect(setSettings({ phoneCapture } as unknown as Partial<Settings>).phoneCapture).toEqual(oldSettings);
  });
});

describe("diagnostics export preference", () => {
  it("persists the optional fixed directory and retains it in subsequent reads", () => {
    expect(setSettings({ diagnosticsExportDir: "C:\\Users\\Test\\Documents\\exports" }).diagnosticsExportDir).toBe("C:\\Users\\Test\\Documents\\exports");
    expect(getSettings().diagnosticsExportDir).toBe("C:\\Users\\Test\\Documents\\exports");
  });
  it("reports persistence failure instead of claiming a successful directory change", () => {
    fixtures.failWrites = true;
    expect(() => setSettings({ diagnosticsExportDir: "C:\\exports" })).toThrow("could not be saved");
  });
});
