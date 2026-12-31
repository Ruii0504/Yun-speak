import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import log from "electron-log/main.js";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Settings } from "../shared/types";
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
type StoredSettings = Partial<Settings> & { hotkeyQuestion?: string; phoneCapture?: Record<string, unknown> };
function oldSettings(): StoredSettings {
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
const readConfig = () => JSON.parse(readFileSync(configFile(), "utf8")) as { settings: StoredSettings };
function seed(settings: StoredSettings) {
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

describe("recognition language migration", () => {
  it("skips recursive migration writes during error notifications and retries after recovery", async () => {
    seed({ language: "zh", quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainMigrated: true });
    const app = await boot(true);
    const notify = vi.fn(() => {
      if (notify.mock.calls.length > 3) throw new Error("Recursive migration notification");
      return app.getSettings().language;
    });
    expect(app.writes).toHaveBeenCalledTimes(1);
    app.onPersistError(notify);
    expect(app.writes).toHaveBeenCalledTimes(2);
    expect(app.getSettings().language).toBe("auto");
    expect(app.writes).toHaveBeenCalledTimes(3);
    expect(notify.mock.results.map(result => result.value)).toEqual(["auto", "auto", "auto"]);
    expect(readConfig().settings.language).toBe("zh");

    app.writes.mockRestore();
    expect(app.getSettings().language).toBe("auto");
    expect(readConfig().settings).toMatchObject({ language: "auto", languageAutoMigrated: true });
  });

  it.each([
    ["auto ", "auto"], [" ", "auto"], [" en ", "en"], ["au to", "auto"], ["au\tto", "auto"],
  ])("normalizes stored and imported language %j", async (language, expected) => {
    seed({ language, languageAutoMigrated: true });
    const app = await boot();
    expect(app.settings.language).toBe(expected);
    expect(readConfig().settings.language).toBe(expected);
    const imported = app.parseConfigImport(JSON.stringify({ app: "qingshuo", settings: { language } }));
    expect(imported?.settings.language).toBe(expected);
    expect(app.setSettings({ language }).language).toBe(expected);
  });

  it.each([undefined, "zh"])("migrates %s once and preserves a later zh choice after restart", async language => {
    seed({ ...oldSettings(), language });
    const app = await boot();
    expect(app.DEFAULT_SETTINGS.language).toBe("auto");
    expect(app.settings.language).toBe("auto");
    expect(readConfig().settings).toMatchObject({ language: "auto", languageAutoMigrated: true });
    expect(app.buildConfigExport().settings).not.toHaveProperty("languageAutoMigrated");

    app.setSettings({ language: "zh" });
    expect((await boot()).settings.language).toBe("zh");
    expect(readConfig().settings).toMatchObject({ language: "zh", languageAutoMigrated: true });
  });

  it.each(["ja", "en", "ko", "yue"])("preserves %s and persists the migration marker", async language => {
    seed({ language, quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainMigrated: true });
    expect((await boot()).settings.language).toBe(language);
    expect(readConfig().settings).toMatchObject({ language, languageAutoMigrated: true });
  });
});

describe("desktop adaptive configuration migration", () => {
  it("migrates legacy processing, fallback and fixed gain to adaptive on first read", async () => {
    seed(oldSettings());
    const app = await boot();
    expect(app.settings).toMatchObject({ quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainMigrated: true });
    expect(app.settings.quietFixedGainDb).toBeUndefined();
    expect(readConfig().settings).toMatchObject({ quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainMigrated: true });
    expect(readConfig().settings).not.toHaveProperty("quietFixedGainDb");
  });

  it("uses adaptive when legacy processing is absent and ignores the old stored profile on the existing migration write", async () => {
    const phoneCapture = { ...oldSettings().phoneCapture! };
    seed({ quietMode: false, phoneCapture });
    const app = await boot();
    expect(app.settings.quietProcessing).toBe("adaptive");
    expect(app.settings.quietFallbackProcessing).toBe("adaptive");
    expect(app.settings).not.toHaveProperty("phoneCapture");
    expect(readConfig().settings.phoneCapture).toBeUndefined();
  });

  it("ignores a legacy desktop mode submitted by an old settings page", async () => {
    seed(oldSettings());
    const app = await boot();
    app.setSettings({ quietProcessing: "highpass-fixed", quietFallbackProcessing: "raw", quietFixedGainDb: 8 });
    expect(app.getSettings()).toMatchObject({ quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainMigrated: true });
    expect(app.getSettings().quietFixedGainDb).toBeUndefined();
    expect(readConfig().settings).toMatchObject({ quietProcessing: "adaptive", quietFallbackProcessing: "adaptive" });
  });

  it("keeps adaptive invariant after reset and ordinary preference writes", async () => {
    seed(oldSettings());
    const app = await boot();
    app.setSettings({ theme: "light" });
    expect(app.getSettings()).toMatchObject({ theme: "light", quietProcessing: "adaptive", quietFallbackProcessing: "adaptive" });
    expect(app.resetSettingsToDefaults()).toMatchObject({ quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainMigrated: true });
  });

  it("does not write legacy processing values into portable config exports", async () => {
    seed(oldSettings());
    const app = await boot();
    const exported = app.buildConfigExport();
    expect(exported.settings).not.toHaveProperty("quietMode");
    expect(exported.settings).not.toHaveProperty("quietProcessing");
    expect(exported.settings).not.toHaveProperty("quietFixedGainDb");
    expect(exported.settings).not.toHaveProperty("quietFallbackProcessing");
  });

  it.each(["legacy", "effects-off", "optimized"] as const)(
    "ignores retired %s while preserving unrelated preferences during migration", async comparisonPreset => {
      const phoneCapture = {
        echoCancellation: comparisonPreset === "legacy", noiseSuppression: comparisonPreset === "legacy",
        autoGainControl: false, comparisonPreset, processing: "highpass-fixed", fixedGainDb: 0,
      };
      seed({ ...oldSettings(), phoneCapture });
      const app = await boot();
      expect(app.settings.quietProcessing).toBe("adaptive");
      expect(readConfig().settings.hotkeyQuestion).toBeUndefined();
      expect(app.settings).not.toHaveProperty("hotkeyQuestion");
      expect(readConfig().settings.phoneCapture).toBeUndefined();
      expect(app.settings).not.toHaveProperty("phoneCapture");
      expect(app.buildConfigExport().settings).not.toHaveProperty("phoneCapture");
      expect(app.settings).toMatchObject({ language: "ja", micDeviceId: "saved-microphone", polishModel: "custom-polish", remoteRelayRoom: "saved-room" });
      expect(app.setSettings({ theme: "light" })).not.toHaveProperty("phoneCapture");
      expect(readConfig().settings).not.toHaveProperty("phoneCapture");
    },
  );
});
