import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import log from "electron-log/main.js";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { PhoneCaptureSettings, Settings } from "../shared/types";
import { PhoneCaptureReceiver, type PhoneCaptureStart } from "./phone-capture";
import { createConfigImportHandler } from "./config-import";

const fixture = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => {
  const app = {
    getPath: () => {
      if (!fixture.userData) throw new Error("Temporary userData was not initialized");
      return fixture.userData;
    },
    getVersion: () => "0.20.1",
    getLocale: () => "zh-CN",
  };
  const ipcMain = { on: vi.fn() };
  return { app, default: { app, ipcMain } };
});
vi.mock("electron-log/main.js", () => ({ default: { warn: vi.fn(), error: vi.fn() } }));
// electron-store is only an Electron-to-Conf adapter. Use its real persistence engine
// with an explicit temporary cwd so Node tests never depend on a running Electron app.
vi.mock("electron-store", async () => {
  const { default: Conf } = await import("conf");
  return { default: class extends Conf {
    constructor(options: { name: string; defaults: Record<string, unknown>; clearInvalidConfig: boolean }) {
      super({ cwd: fixture.userData, configName: options.name,
        defaults: options.defaults, clearInvalidConfig: options.clearInvalidConfig });
    }
  } };
});

// Deliberately not generated from DEFAULT_SETTINGS: custom values catch accidental resets.
function oldSettings(): Partial<Settings> {
  return {
    hotkeyHold: "F9", hotkeyRewrite: "F10", hotkeyTranslation: "F6", hotkeyQuestion: "F7",
    holdDelayMs: 260, minRecordMs: 750, language: "ja", uiLanguage: "zh-TW", theme: "dark",
    panelPosition: "top", autoPaste: false, launchAtLogin: true, startMinimized: true,
    muteWhileRecording: true, quietMode: true, quietEchoCancellation: false,
    quietProcessing: "highpass-gain", quietFallbackProcessing: "raw",
    phoneCapture: { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      comparisonPreset: "optimized", processing: "highpass-fixed", fixedGainDb: 0 },
    micDeviceId: "saved-microphone", polishEnabled: true, polishBaseUrl: "https://polish.invalid/v1",
    polishApiKey: "fixture-polish-key", polishModel: "custom-polish", hotwords: ["\u8f7b\u8bf4", "\u8fc1\u79fb"],
    doubaoAppKey: "fixture-doubao-key", asrProvider: "seed-asr", seedAsrAuthMode: "legacy",
    seedAsrApiKey: "fixture-seed-key", seedAsrAppId: "fixture-app", seedAsrAccessToken: "fixture-token",
    seedAsrResourceId: "volc.seedasr.sauc.concurrent", asrBaseUrl: "https://asr.invalid/v1",
    asrApiKey: "fixture-asr-key", asrModel: "custom-asr", localModel: "sensevoice-small",
    localSimplified: false, enhancedPunct: true, itn: false, keepFailedAudio: false,
    captionLines: 6, streamingCaptions: true, remoteMicEnabled: true, remoteMicMode: "lan",
    remoteRelayUrl: "https://relay.invalid/relay", remoteRelayRoom: "saved-room",
    autoLearn: false, learnInaccessibleDismissed: true, autoUpdateCheck: false,
  };
}
const emptyStats = { words: 0, durationMs: 0, sessions: 0, savedMs: 0 };
const configFile = () => join(fixture.userData, "qingshuo.json");
const readConfig = () => JSON.parse(readFileSync(configFile(), "utf8")) as { settings: Partial<Settings> };
function seed(settings: Partial<Settings>) {
  writeFileSync(configFile(), JSON.stringify({ settings, history: [], stats: emptyStats,
    doubaoAppKeyCache: "saved-key-cache", mainWindowBounds: { x: 23, y: 45, width: 999, height: 777 } }));
}
async function boot(failWrites = false) {
  vi.resetModules();
  // Keep real Conf disk reads/writes; only the Electron environment adapter is replaced.
  const { default: Store } = await import("electron-store");
  const writes = vi.spyOn(Store.prototype, "set").mockClear();
  const api = await import("./store");
  // Inject failure at the Conf write boundary after construction; all reads and
  // successful writes still use the real Conf engine and the temporary file.
  if (failWrites) writes.mockImplementation(() => { throw new Error("injected read-only config"); });
  const settings = api.getSettings();
  return { ...api, settings, writes };
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.userData = mkdtempSync(join(tmpdir(), "qingshuo-gain-migration-"));
  writeFileSync(join(fixture.userData, "history.json"), JSON.stringify({ history: [], stats: emptyStats }));
});
afterEach(() => {
  vi.restoreAllMocks();
  const directory = resolve(fixture.userData);
  if (dirname(directory) !== resolve(tmpdir()) || !directory.startsWith(join(resolve(tmpdir()), "qingshuo-gain-migration-"))) {
    throw new Error("Refusing to remove a non-test directory");
  }
  rmSync(directory, { recursive: true, force: true });
  fixture.userData = "";
});

describe("one-time desktop fixed-gain configuration migration", () => {

  it("returns a failed import result for a legacy processing choice when real Conf cannot save", async () => {
    seed({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    const before = readFileSync(configFile(), "utf8");
    const app = await boot(true);
    const importPath = join(fixture.userData, "legacy-import.json");
    writeFileSync(importPath, JSON.stringify({ app: "qingshuo", configVersion: 1, settings: { quietProcessing: "highpass-gain" } }));
    const onError = vi.fn();
    const handler = createConfigImportHandler({
      chooseFile: async () => ({ canceled: false, filePaths: [importPath] }),
      readFile: async path => readFileSync(path, "utf8"),
      parse: app.parseConfigImport,
      applySettingsPatch: async patch => app.setSettings(patch),
      onError,
    });
    await expect(handler()).resolves.toEqual({ ok: false, error: expect.stringContaining("桌面处理设置未能保存") });
    expect(onError).toHaveBeenCalledOnce();
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    expect(readFileSync(configFile(), "utf8")).toBe(before);
    expect(app.writes).toHaveBeenCalledTimes(1);
  });

  it("completes a failed migration on successful reset but not on a failed reset", async () => {
    seed(oldSettings());
    const before = readFileSync(configFile(), "utf8");
    const app = await boot(true);
    expect(() => app.resetSettingsToDefaults()).toThrow(/设置未能保存/);
    expect(app.getSettings().quietFixedGainMigrated).toBe(false);
    expect(readFileSync(configFile(), "utf8")).toBe(before);
    app.writes.mockRestore();
    const { default: Store } = await import("electron-store");
    const writes = vi.spyOn(Store.prototype, "set");
    expect(app.resetSettingsToDefaults()).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    expect(readConfig().settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    for (let i = 0; i < 5; i++) expect(app.getSettings().quietFixedGainMigrated).toBe(true);
    expect(writes).toHaveBeenCalledTimes(1);
    expect((await boot()).writes).not.toHaveBeenCalled();
  });

  it("does not treat undefined quietProcessing as a failed explicit choice", async () => {
    seed({ quietProcessing: "highpass", quietFixedGainMigrated: false });
    const before = readFileSync(configFile(), "utf8");
    const app = await boot(true);
    expect(() => app.setSettings({ quietProcessing: undefined })).not.toThrow();
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass", quietFixedGainMigrated: false });
    expect(readFileSync(configFile(), "utf8")).toBe(before);
  });


  it("completes a failed migration in the next successful ordinary save without repeated writes", async () => {
    seed(oldSettings());
    const before = readFileSync(configFile(), "utf8");
    const app = await boot(true);
    expect(app.setSettings({ theme: "light" }).quietFixedGainMigrated).toBe(false);
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    expect(readFileSync(configFile(), "utf8")).toBe(before);
    app.writes.mockRestore();
    const { default: Store } = await import("electron-store");
    const writes = vi.spyOn(Store.prototype, "set");
    expect(app.setSettings({ theme: "dark" })).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    expect(readConfig().settings).toMatchObject({ theme: "dark", quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    for (let i = 0; i < 5; i++) expect(app.getSettings().quietFixedGainMigrated).toBe(true);
    expect(writes).toHaveBeenCalledTimes(1);
    const restarted = await boot();
    expect(restarted.settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    expect(restarted.writes).not.toHaveBeenCalled();
  });

  it("treats undefined quietProcessing as omitted without overriding or marking the saved choice", async () => {
    seed({ quietProcessing: "highpass", quietFixedGainMigrated: false });
    const app = await boot();
    expect(app.setSettings({ theme: "dark", quietProcessing: undefined })).toMatchObject({
      theme: "dark", quietProcessing: "highpass", quietFixedGainMigrated: false,
    });
    expect(readConfig().settings).toMatchObject({ quietProcessing: "highpass", quietFixedGainMigrated: false });
    expect(app.writes).toHaveBeenCalledTimes(1);
  });

  it.each([null, "invalid-processing"])("rejects quietProcessing %j before migration or persistence", async value => {
    seed(oldSettings());
    const before = readFileSync(configFile(), "utf8");
    vi.resetModules();
    const { default: Store } = await import("electron-store");
    const writes = vi.spyOn(Store.prototype, "set").mockClear();
    const api = await import("./store");
    expect(() => api.setSettings({ quietProcessing: value } as unknown as Partial<Settings>)).toThrow(/桌面音频处理/);
    expect(writes).not.toHaveBeenCalled();
    expect(readFileSync(configFile(), "utf8")).toBe(before);
  });

  it.each([null, "invalid-processing"])("rejects imported quietProcessing %j before applying other fields", async value => {
    seed({});
    const app = await boot();
    expect(() => app.parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { theme: "dark", quietProcessing: value } }))).toThrow(/桌面音频处理/);
    expect(app.writes).not.toHaveBeenCalled();
    expect(readConfig().settings).toEqual({});
  });

  it("migrates an unmarked legacy config on first boot and preserves every other persisted field", async () => {
    const original = oldSettings();
    seed(original);
    const before = readConfig();
    const app = await boot();
    expect(app.settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    const after = readConfig();
    expect(after).toEqual({ ...before, settings: { ...original,
      quietProcessing: "highpass-fixed", quietFixedGainMigrated: true } });
    for (const [key, value] of Object.entries(original)) {
      if (key !== "quietProcessing") {
        expect(after.settings[key as keyof Settings], key).toEqual(value);
        expect(app.settings[key as keyof Settings], key).toEqual(value);
      }
    }
    expect(app.writes).toHaveBeenCalledTimes(1);
    app.getSettings();
    expect(app.writes).toHaveBeenCalledTimes(1);
    // A user can select the legacy mode again; neither reads nor another boot undo it.
    app.setSettings({ quietProcessing: "highpass-gain" });
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    const changedByUser = readFileSync(configFile(), "utf8");
    const restarted = await boot();
    expect(restarted.settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    expect(restarted.writes).not.toHaveBeenCalled();
    expect(readFileSync(configFile(), "utf8")).toBe(changedByUser);
  });

  it("migrates an explicitly false marker without filling unrelated missing fields", async () => {
    seed({ quietMode: false, quietProcessing: "highpass-gain", quietFixedGainMigrated: false,
      quietFallbackProcessing: "raw" });
    const before = readConfig();
    const app = await boot();
    expect(readConfig()).toEqual({ ...before, settings: { ...before.settings,
      quietProcessing: "highpass-fixed", quietFixedGainMigrated: true } });
    expect(app.settings).toMatchObject({ quietMode: false, quietProcessing: "highpass-fixed", quietFallbackProcessing: "raw" });
    expect(app.writes).toHaveBeenCalledTimes(1);
  });

  it("retains the migration marker across preference reset and a later user-selected legacy mode", async () => {
    seed(oldSettings());
    const app = await boot();
    app.resetSettingsToDefaults();
    app.setSettings({ quietProcessing: "highpass-gain" });
    const before = readFileSync(configFile(), "utf8");
    const restarted = await boot();
    expect(restarted.settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    expect(restarted.writes).not.toHaveBeenCalled();
    expect(readFileSync(configFile(), "utf8")).toBe(before);
  });

  it("keeps a marked highpass-gain config unchanged on boot without writing", async () => {
    seed({ ...oldSettings(), quietFixedGainMigrated: true });
    const before = readFileSync(configFile(), "utf8");
    const app = await boot();
    expect(app.settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    expect(app.writes).not.toHaveBeenCalled();
    expect(readFileSync(configFile(), "utf8")).toBe(before);
  });

  it("keeps a marked highpass-fixed config unchanged on boot without writing", async () => {
    seed({ ...oldSettings(), quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    const before = readFileSync(configFile(), "utf8");
    const app = await boot();
    expect(app.settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    expect(app.writes).not.toHaveBeenCalled();
    expect(readFileSync(configFile(), "utf8")).toBe(before);
  });

  it("uses the fixed-gain default when quietProcessing is absent without an extra write", async () => {
    seed({});
    const before = readFileSync(configFile(), "utf8");
    const app = await boot();
    expect(app.settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    expect(app.writes).not.toHaveBeenCalled();
    expect(readFileSync(configFile(), "utf8")).toBe(before);
    expect(readConfig().settings).not.toHaveProperty("quietProcessing");
    expect(readConfig().settings).not.toHaveProperty("quietFixedGainMigrated");
  });

  it.each(["highpass-fixed", undefined] as const)(
    "preserves an explicit legacy choice after skipped migration (%s), including restart", async processing => {
      seed(processing === undefined ? {} : { quietProcessing: processing });
      const before = readFileSync(configFile(), "utf8");
      const app = await boot();
      expect(app.writes).not.toHaveBeenCalled();
      expect(readFileSync(configFile(), "utf8")).toBe(before);
      app.setSettings({ quietProcessing: "highpass-gain" });
      expect(readConfig().settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
      expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
      const restarted = await boot();
      expect(restarted.settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
      expect(restarted.writes).not.toHaveBeenCalled();
    },
  );

  it.each(["raw", "gain", "highpass"] as const)(
    "skips migration for %s without writing or changing any disk fields", async quietProcessing => {
      seed({ ...oldSettings(), quietProcessing });
      const before = readFileSync(configFile(), "utf8");
      const app = await boot();
      expect(app.settings).toMatchObject({ quietProcessing, quietFixedGainMigrated: false });
      expect(app.writes).not.toHaveBeenCalled();
      expect(readFileSync(configFile(), "utf8")).toBe(before);
      app.setSettings({ quietProcessing: "highpass-gain" });
      expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
      expect((await boot()).settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    },
  );

  it("keeps failed migration runtime-only, logs once, replays the early error and retries only after restart", async () => {
    seed(oldSettings());
    const before = readFileSync(configFile(), "utf8");
    const app = await boot(true);
    expect(app.settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    for (let i = 0; i < 5; i++) {
      expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    }
    expect(app.writes).toHaveBeenCalledTimes(1);
    expect(readFileSync(configFile(), "utf8")).toBe(before);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(expect.stringMatching(/runtime.*highpass-fixed.*not persisted.*restart/i), expect.any(Error));
    const notify = vi.fn();
    app.onPersistError(notify);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "injected read-only config" }));
    app.onPersistError(notify);
    expect(notify).toHaveBeenCalledTimes(1);
    app.writes.mockRestore();
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    expect(readFileSync(configFile(), "utf8")).toBe(before);
    const restarted = await boot();
    expect(restarted.settings).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
    expect(restarted.writes).toHaveBeenCalledTimes(1);
    expect(readConfig().settings).toEqual({ ...oldSettings(), quietProcessing: "highpass-fixed", quietFixedGainMigrated: true });
  });

  it("allows an explicit legacy choice after a failed migration once writing is restored", async () => {
    seed(oldSettings());
    const app = await boot(true);
    app.writes.mockRestore();
    app.setSettings({ quietProcessing: "highpass-gain" });
    expect(readConfig().settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    expect((await boot()).settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
  });

  it("rejects an unsaved explicit processing choice without claiming migration completion", async () => {
    seed({ quietProcessing: "highpass-fixed" });
    const app = await boot(true);
    expect(() => app.setSettings({ quietProcessing: "highpass-gain" })).toThrow("\u684c\u9762\u5904\u7406\u8bbe\u7f6e\u672a\u80fd\u4fdd\u5b58");
    expect(app.getSettings()).toMatchObject({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: false });
    expect(readConfig().settings).toEqual({ quietProcessing: "highpass-fixed" });
  });

  it("ignores a false migration marker in old imports and excludes internal state from exports", async () => {
    seed({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    const app = await boot();
    const imported = app.parseConfigImport(JSON.stringify({ app: "qingshuo", configVersion: 1,
      settings: { theme: "dark", quietFixedGainMigrated: false } }));
    expect(imported).toEqual({ settings: { theme: "dark" }, ignored: 1 });
    app.setSettings(imported!.settings);
    expect(readConfig().settings).toMatchObject({ theme: "dark", quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
    expect(app.buildConfigExport().settings).not.toHaveProperty("quietFixedGainMigrated");
    expect((await boot()).settings).toMatchObject({ quietProcessing: "highpass-gain", quietFixedGainMigrated: true });
  });

  it.each([false, true])("does not let a plain settings patch replace internal marker %s", async marker => {
    seed({ quietProcessing: "highpass-fixed", quietFixedGainMigrated: marker });
    const app = await boot();
    app.setSettings({ theme: "dark", quietFixedGainMigrated: !marker });
    expect(readConfig().settings).toMatchObject({ theme: "dark", quietFixedGainMigrated: marker });
    expect((await boot()).settings.quietFixedGainMigrated).toBe(marker);
  });

  it.each(["legacy", "effects-off", "optimized"] as const)(
    "preserves all phone fields and accepts the %s phone capture preset after desktop migration", async comparisonPreset => {
      const phoneCapture: PhoneCaptureSettings = {
        echoCancellation: comparisonPreset === "legacy", noiseSuppression: comparisonPreset === "legacy",
        autoGainControl: false, comparisonPreset, processing: "highpass-fixed", fixedGainDb: 0,
      };
      seed({ ...oldSettings(), phoneCapture });
      const app = await boot();
      expect(app.settings.quietProcessing).toBe("highpass-fixed");
      expect(readConfig().settings.phoneCapture).toEqual(phoneCapture);
      expect(app.settings.phoneCapture).toEqual(phoneCapture);
      const start = vi.fn(async (_capture: PhoneCaptureStart) => {});
      const send = vi.fn();
      const receiver = new PhoneCaptureReceiver({
        isBusy: () => false, settings: () => ({ quietMode: app.getSettings().quietMode, ...app.getSettings().phoneCapture! }),
        start, send, pcm: vi.fn(), drained: vi.fn(), stop: vi.fn(async () => {}), cancel: vi.fn(),
      });
      receiver.message(Buffer.from(JSON.stringify({ type: "start", protocol: 2, id: 1,
        sampleRate: 16000, contextSampleRate: comparisonPreset === "optimized" ? 48000 : 16000,
        quietMode: true, ...phoneCapture })), false);
      expect(send).toHaveBeenCalledWith({ type: "accepted", id: 1 });
      expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ profile: phoneCapture }));
      expect(readConfig().settings.phoneCapture).toEqual(phoneCapture);
    },
  );
});
