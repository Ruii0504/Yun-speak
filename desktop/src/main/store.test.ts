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
  it("retains the legacy phone flag locally while excluding it from portable desktop settings", () => {
    setSettings({quietMode:true});expect(getSettings().quietMode).toBe(true);expect(buildConfigExport().settings).not.toHaveProperty("quietMode");
    const imported = parseConfigImport(JSON.stringify({app:"qingshuo",configVersion:1,settings:{quietMode:true,hotkeyToggle:"Alt+Q",enhancedVad:true}}));
    expect(imported!.settings).toEqual({});expect(imported!.ignored).toBe(3);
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


describe("API keys bound to model base URLs", () => {
  beforeEach(() => {
    Object.assign(fixtures.stores.get("qingshuo")!.data.settings, {
      asrBaseUrl: "https://asr.example/v1",
      polishBaseUrl: "https://polish.example/v1",
    });
  });

  it("keeps both local keys when imported URLs differ only in host case and trailing slashes", () => {
    const settings = { asrBaseUrl: "https://ASR.example/v1/", polishBaseUrl: "https://POLISH.example/v1///" };
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings }))!;
    setSettings(parsed.settings);
    expect(getSettings()).toMatchObject({ ...settings, asrApiKey: "local-asr-key", polishApiKey: "local-polish-key" });
  });

  it.each([
    ["https://other.example/v1", "https://other.example/v1"],
    ["https://asr.example/v2", "https://polish.example/v2"],
    ["https://asr.example/v1?region=1", "https://polish.example/v1?region=1"],
  ])("clears only the key for the changed endpoint (%s, %s)", (asrBaseUrl, polishBaseUrl) => {
    const asr = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { asrBaseUrl } }))!;
    setSettings(asr.settings);
    expect(getSettings()).toMatchObject({ asrBaseUrl, asrApiKey: "", polishApiKey: "local-polish-key" });

    setSettings({ asrApiKey: "local-asr-key" });
    const polish = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { polishBaseUrl } }))!;
    setSettings(polish.settings);
    expect(getSettings()).toMatchObject({ polishBaseUrl, polishApiKey: "", asrApiKey: "local-asr-key" });
  });

  it.each([
    ["old keys", "local-asr-key", "local-polish-key"],
    ["padded old keys", "  local-asr-key ", " local-polish-key  "],
    ["undefined keys", undefined, undefined],
  ] as const)("clears %s when saving changed URLs", (_, asrApiKey, polishApiKey) => {
    const urls = { asrBaseUrl: "https://asr.example/v2", polishBaseUrl: "https://polish.example/v2" };
    const saved = setSettings({ ...urls, asrApiKey, polishApiKey });
    const expected = { ...urls, asrApiKey: "", polishApiKey: "" };
    expect(saved).toMatchObject(expected);
    expect(getSettings()).toMatchObject(expected);
  });

  it("keeps local keys for explicit undefined when URLs are omitted or equivalent", () => {
    const keys = { asrApiKey: undefined, polishApiKey: undefined };
    const expected = { asrApiKey: "local-asr-key", polishApiKey: "local-polish-key" };
    expect(setSettings(keys)).toMatchObject(expected);
    expect(setSettings({ ...keys, asrBaseUrl: "https://ASR.example/v1/", polishBaseUrl: "https://POLISH.example/v1/" })).toMatchObject(expected);
    expect(getSettings()).toMatchObject(expected);
  });

  it("saves explicit replacement keys together with new URLs", () => {
    const patch = {
      asrBaseUrl: "https://new-asr.example", asrApiKey: "new-asr-key",
      polishBaseUrl: "https://new-polish.example", polishApiKey: "new-polish-key",
    };
    setSettings(patch);
    expect(getSettings()).toMatchObject(patch);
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


describe("retired phone settings", () => {
  it.each(["legacy", "effects-off", "optimized"])("drops stored %s on read, export and old-window save", comparisonPreset => {
    const phoneCapture = { comparisonPreset, echoCancellation: true, processing: "highpass-fixed", fixedGainDb: 30 };
    fixtures.stores.get("qingshuo")!.data.settings.phoneCapture = phoneCapture;
    expect(getSettings()).not.toHaveProperty("phoneCapture");
    expect(buildConfigExport().settings).not.toHaveProperty("phoneCapture");
    const next = setSettings({ phoneCapture, theme: "dark" } as Partial<Settings>);
    expect(next.theme).toBe("dark"); expect(next).not.toHaveProperty("phoneCapture");
    expect(fixtures.stores.get("qingshuo")!.data.settings).not.toHaveProperty("phoneCapture");
  });
  it.each([null, [], "invalid", { comparisonPreset: "optimized", fixedGainDb: 12 }])("counts a retired profile as a single ignored import: %j", phoneCapture => {
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { phoneCapture, theme: "dark" } }));
    expect(parsed).not.toBeNull();
    expect(parsed!).toEqual({ settings: { theme: "dark" }, ignored: 1 });
    if (!parsed) throw new Error("expected import result");
    expect(setSettings(parsed.settings)).not.toHaveProperty("phoneCapture");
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

describe("hotkeyMode persistence and validation", () => {
  it("defaults to toggle when upgrading a legacy config missing hotkeyMode without reviving hotkeyToggle", () => {
    const stored = fixtures.stores.get("qingshuo")!.data.settings;
    delete stored.hotkeyMode;
    expect(stored).not.toHaveProperty("hotkeyMode");
    const current = getSettings();
    expect(current.hotkeyMode).toBe("toggle");
    expect(current).not.toHaveProperty("hotkeyToggle");
  });

  it("persists, exports, and imports toggle and hold cleanly", () => {
    expect(setSettings({ hotkeyMode: "hold" }).hotkeyMode).toBe("hold");
    expect(getSettings().hotkeyMode).toBe("hold");
    const exported = buildConfigExport();
    expect(exported.settings.hotkeyMode).toBe("hold");
    expect(exported.settings).not.toHaveProperty("hotkeyToggle");

    setSettings({ hotkeyMode: "toggle" });
    const parsed = parseConfigImport(JSON.stringify(exported))!;
    expect(parsed.ignored).toBe(0);
    expect(parsed.settings.hotkeyMode).toBe("hold");
    expect(setSettings(parsed.settings).hotkeyMode).toBe("hold");
  });

  it.each(["double-tap", "", null, 123, true])("falls back to toggle for invalid runtime hotkeyMode %j", invalid => {
    fixtures.stores.get("qingshuo")!.data.settings.hotkeyMode = invalid;
    expect(getSettings().hotkeyMode).toBe("toggle");
    expect(setSettings({ hotkeyMode: invalid as Settings["hotkeyMode"] }).hotkeyMode).toBe("toggle");
  });

  it.each(["double-tap", "", null, 123, false])("ignores invalid imported hotkeyMode %j while keeping valid fields", invalid => {
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { hotkeyMode: invalid, hotkeyToggle: "Alt+Q", theme: "dark" } }))!;
    expect(parsed).toEqual({ settings: { theme: "dark" }, ignored: 2 });
    expect(parsed.settings).not.toHaveProperty("hotkeyMode");
    expect(parsed.settings).not.toHaveProperty("hotkeyToggle");
  });
});

describe("write failure consistency for autoLearn and hotkeyMode", () => {
  it("returns the actual persisted state instead of an unsaved value when writing fails", () => {
    setSettings({ autoLearn: true, hotkeyMode: "toggle" });
    fixtures.failWrites = true;
    expect(setSettings({ autoLearn: false }).autoLearn).toBe(true);
    expect(getSettings().autoLearn).toBe(true);
    expect(setSettings({ hotkeyMode: "hold" }).hotkeyMode).toBe("toggle");
    expect(getSettings().hotkeyMode).toBe("toggle");
  });
});

describe("translation preferences", () => {
  it.each([
    ["darwin", "RightAlt", "RightAlt", "RightCtrl"],
    ["darwin", "F8", "RightAlt", "RightAlt"],
    ["darwin", "RightAlt", "F8", "F8"],
    ["darwin", "RightAlt", "Off", "Off"],
    ["win32", "RightAlt", "RightAlt", "RightAlt"],
  ])("reads %s shortcuts %s and %s with translation %s", (platform, hotkeyHold, hotkeyTranslation, expected) => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: platform } }));
    try {
      const data = fixtures.stores.get("qingshuo")!.data;
      Object.assign(data.settings, { hotkeyHold, hotkeyTranslation });
      expect(getSettings()).toMatchObject({ hotkeyHold, hotkeyTranslation: expected });
      expect(data.settings.hotkeyTranslation).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns and persists the migrated macOS shortcuts immediately on import", () => {
    vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
    try {
      const settings = { hotkeyHold: "RightAlt", hotkeyTranslation: "RightAlt" };
      const imported = parseConfigImport(JSON.stringify({ ...buildConfigExport(), settings }));
      const expected = { hotkeyHold: "RightAlt", hotkeyTranslation: "RightCtrl" };
      expect(setSettings(imported!.settings)).toMatchObject(expected);
      expect(fixtures.stores.get("qingshuo")!.data.settings).toMatchObject(expected);
      expect(setSettings({ hotkeyTranslation: "Off" }).hotkeyTranslation).toBe("Off");
      expect(setSettings({ hotkeyTranslation: "RightAlt" })).toMatchObject(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses distinct platform defaults and preserves a valid target and binding", () => {
    expect(getSettings()).toMatchObject({
      translationTargetLanguage: "en",
      hotkeyTranslation: process.platform === "darwin" ? "RightCtrl" : "RightAlt",
    });
    setSettings({ translationTargetLanguage: "zh-TW", hotkeyTranslation: "Off" });
    expect(getSettings()).toMatchObject({ translationTargetLanguage: "zh-TW", hotkeyTranslation: "Off" });
    expect(parseConfigImport(JSON.stringify(buildConfigExport()))?.settings.translationTargetLanguage).toBe("zh-TW");
  });

  it.each(["EN", " en", "zh", "", null, 1, ["en"]])("rejects invalid target %j", invalid => {
    fixtures.stores.get("qingshuo")!.data.settings.translationTargetLanguage = invalid;
    expect(getSettings().translationTargetLanguage).toBe("en");
    setSettings({ translationTargetLanguage: "ko" });
    expect(setSettings({ translationTargetLanguage: invalid as Settings["translationTargetLanguage"] }).translationTargetLanguage).toBe("en");
    const parsed = parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { translationTargetLanguage: invalid, hotkeyQuestion: "F7" } }));
    expect(parsed).toEqual({ settings: {}, ignored: 2 });
  });
});
