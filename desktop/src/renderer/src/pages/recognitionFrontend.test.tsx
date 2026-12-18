import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../api", () => ({ api: { localModels: vi.fn(async () => []) } }));
import { renderToStaticMarkup } from "react-dom/server";
import type { Settings } from "../../../shared/types";
import { createPrototypePreferences, preferencesPatch } from "./settings/prototypeTypes";
import { SeedAsrFields } from "./settings/SeedAsrFields";
import { Diagnosis } from "./Diagnosis";
import { Home } from "./Home";
import { AudioPreferencesSection } from "./settings/AudioPreferencesSection";
import { diagnosisApi, diagnosisPhoneApi, type DiagnosisApi } from "../lib/diagnosisApi";
import { recognitionCredentialError, redactRecognitionError, SEED_RESOURCE_CONCURRENT, SEED_RESOURCE_DURATION } from "../lib/recognitionConfig";
import { getT } from "../i18n";

const settings: Settings = {
  hotkeyHold: "RightCtrl", hotkeyRewrite: "F8", holdDelayMs: 120, minRecordMs: 300,
  language: "zh", uiLanguage: "zh-CN", theme: "system", panelPosition: "auto", autoPaste: false,
  launchAtLogin: false, startMinimized: false, muteWhileRecording: false, quietMode: true,
  micDeviceId: "", polishEnabled: false, polishBaseUrl: "", polishApiKey: "", polishModel: "",
  hotwords: [], doubaoAppKey: "", asrProvider: "doubao", asrBaseUrl: "https://example.test/v1/audio/transcriptions",
  asrApiKey: "existing-compatible-key", asrModel: "whisper-1", seedAsrAuthMode: "api-key",
  seedAsrApiKey: "", seedAsrAppId: "", seedAsrAccessToken: "", seedAsrResourceId: SEED_RESOURCE_DURATION,
  localModel: "sensevoice-small", localSimplified: true, enhancedPunct: false, itn: true,
  keepFailedAudio: true, captionLines: 3, streamingCaptions: false, remoteMicEnabled: false,
  remoteMicMode: "lan", remoteRelayUrl: "", remoteRelayRoom: "", autoLearn: false,
  learnInaccessibleDismissed: false, autoUpdateCheck: false,
};

afterEach(() => vi.unstubAllGlobals());

describe("fixed adaptive desktop audio UI", () => {
  it("removes the home quiet-mode switch while keeping the polish switch", () => {
    const html = renderToStaticMarkup(<Home t={getT("zh-CN", "zh-CN")} settings={settings} doubaoReady={true}
      stats={{ words: 0, durationMs: 0, sessions: 0, savedMs: 0 }} goSettings={() => undefined} goDiagnosis={() => undefined}
      diagnosisArmed={false} recording={false} goRemoteMic={() => undefined} goModelSettings={() => undefined}
      update={() => undefined} setPolishEnabled={async () => undefined} remoteMic={<div />} shortcuts={{ dictation: ["ControlRight"], translation: ["AltRight"], question: ["AltRight", "ControlRight"] }} />);
    expect(html).not.toContain("\u8f7b\u58f0");
    expect(html).not.toContain("quietMode");
    expect(html).toContain("\u667a\u80fd\u6da6\u8272");
  });

  it("removes the computer quiet capture toggle and processing selector", () => {
    const html = renderToStaticMarkup(<AudioPreferencesSection value={{ quietEchoCancellation: true, deviceId: "", remoteEnabled: false, remoteMode: "lan", relayUrl: "" }} onChange={() => undefined} remoteMic={<div />} />);
    expect(html).not.toContain("\u8f7b\u58f0\u56de\u58f0\u6d88\u9664");
    expect(html).not.toContain("\u5904\u7406\u6a21\u5f0f");
    expect(html).not.toContain("\u8f7b\u58f0\u5904\u7406");
    expect(html).toContain("\u9ea6\u514b\u98ce");
  });
});

describe("recognition provider preferences", () => {
  it.each(["api-key", "legacy"] as const)("saves official %s credentials independently of compatible API and editing preferences", mode => {
    const before = createPrototypePreferences(settings);
    const next = { ...before, models: { ...before.models, recognition: {
      ...before.models.recognition, provider: "seed-asr" as const, seedAsrAuthMode: mode,
      seedAsrApiKey: "official-key", seedAsrAppId: "app-id", seedAsrAccessToken: "official-token",
      seedAsrResourceId: SEED_RESOURCE_CONCURRENT,
    } } };
    const patch = preferencesPatch(before, next);
    expect(patch).toMatchObject({ asrProvider: "seed-asr", seedAsrAuthMode: mode, seedAsrApiKey: "official-key", seedAsrAppId: "app-id", seedAsrAccessToken: "official-token", seedAsrResourceId: SEED_RESOURCE_CONCURRENT, asrApiKey: settings.asrApiKey, asrBaseUrl: settings.asrBaseUrl, asrModel: settings.asrModel });
    expect(patch).not.toHaveProperty("autoPaste");
    expect(patch).not.toHaveProperty("language");
    expect(patch).not.toHaveProperty("polishEnabled");
    expect(createPrototypePreferences({ ...settings, ...patch }).models.recognition).toEqual(next.models.recognition);
  });
  it("does not activate or modify recognition when appearance changes", () => {
    const before = createPrototypePreferences({ ...settings, asrProvider: "seed-asr", seedAsrApiKey: "retained-key" });
    expect(preferencesPatch(before, { ...before, theme: "dark" })).toEqual({ theme: "dark" });
    expect(preferencesPatch(before, before)).toEqual({});
  });
  it("keeps the web login channel distinct and preserves other fields when switching back", () => {
    const before = createPrototypePreferences({ ...settings, asrProvider: "seed-asr", seedAsrApiKey: "retained-key" });
    const patch = preferencesPatch(before, { ...before, models: { ...before.models, recognition: { ...before.models.recognition, provider: "doubao" } } });
    expect(patch.asrProvider).toBe("doubao");
    expect(patch.seedAsrApiKey).toBe("retained-key");
    expect(patch.asrApiKey).toBe(settings.asrApiKey);
  });
  it("requires only credentials for the selected official auth mode", () => {
    const official: Settings = { ...settings, asrProvider: "seed-asr", asrBaseUrl: "", asrModel: "" };
    expect(recognitionCredentialError(official)).toContain("API Key");
    expect(recognitionCredentialError({ ...official, seedAsrApiKey: "local-entry" })).toBe("");
    expect(recognitionCredentialError({ ...official, seedAsrAuthMode: "legacy", seedAsrAppId: "id" })).toContain("Access Token");
    expect(recognitionCredentialError({ ...official, seedAsrAuthMode: "legacy", seedAsrAppId: "id", seedAsrAccessToken: "local-entry" })).toBe("");
  });
  it("masks official and compatible credentials in returned errors", () => {
    const withKeys = { ...settings, seedAsrApiKey: "seed key", seedAsrAccessToken: "token+value", polishApiKey: "polish-secret" };
    const result = redactRecognitionError("seed key seed%20key token+value token%2Bvalue existing-compatible-key polish-secret", withKeys);
    expect(result).not.toMatch(/seed|token|compatible|polish/);
    expect(result).toContain("[已隐藏]");
  });
  it.each(["zh-CN", "zh-TW", "en", "ja", "ko"] as const)("renders an official history label for %s", locale => {
    expect(getT(locale, locale)("history.provider.seed-asr")).toContain("Seed-ASR 2.0");
  });
});

describe("official credential fields", () => {
  it("shows one password field and no endpoint or model field in API Key mode", () => {
    const value = createPrototypePreferences(settings).models.recognition;
    const html = renderToStaticMarkup(<SeedAsrFields id="official" value={value} onChange={() => undefined} />);
    expect(html.match(/type="password"/g)).toHaveLength(1);
    expect(html).not.toMatch(/<input[^>]+type="url"|APP ID<|Access Token<|模型名称/);
    expect(html).toContain(SEED_RESOURCE_DURATION);
    expect(html).toContain(SEED_RESOURCE_CONCURRENT);
    expect(html).toContain("合成探针音频");
    expect(html).toContain("凭证只在本机填写");
  });
  it("shows APP ID and password Access Token in legacy mode", () => {
    const value = { ...createPrototypePreferences(settings).models.recognition, seedAsrAuthMode: "legacy" as const };
    const html = renderToStaticMarkup(<SeedAsrFields id="official" value={value} onChange={() => undefined} />);
    expect(html).toContain('id="official-app-id"');
    expect(html).toContain('type="password"');
    expect(html).not.toContain('id="official-seed-key"');
  });
});

function bridge() {
  return {
    diagnosisStatus: vi.fn<DiagnosisApi["diagnosisStatus"]>().mockResolvedValue({ armed: true }),
    diagnosisArm: vi.fn<DiagnosisApi["diagnosisArm"]>().mockResolvedValue({ armed: true }),
    diagnosisDisarm: vi.fn<DiagnosisApi["diagnosisDisarm"]>().mockResolvedValue({ armed: false }),
    diagnosisList: vi.fn<DiagnosisApi["diagnosisList"]>().mockResolvedValue([]),
    diagnosisGet: vi.fn<DiagnosisApi["diagnosisGet"]>(),
    diagnosisAudio: vi.fn<DiagnosisApi["diagnosisAudio"]>().mockResolvedValue("data:audio/wav;base64,AAAA"),
    diagnosisRecognize: vi.fn<DiagnosisApi["diagnosisRecognize"]>(),
    diagnosisExpected: vi.fn<DiagnosisApi["diagnosisExpected"]>(),
    diagnosisDelete: vi.fn<DiagnosisApi["diagnosisDelete"]>().mockResolvedValue(undefined),
  } satisfies DiagnosisApi;
}
describe("diagnosis bridge and capture entry", () => {
  it("uses window.api without invoking recognition, and forwards only the selected audio version", async () => {
    const official = bridge(); const compatible = bridge();
    vi.stubGlobal("window", { api: official, qingshuo: compatible });
    const api = diagnosisApi();
    expect(api).toBe(official);
    expect(official.diagnosisRecognize).not.toHaveBeenCalled();
    await api.diagnosisAudio("record-id", "highpass-gain");
    expect(official.diagnosisAudio).toHaveBeenCalledExactlyOnceWith("record-id", "highpass-gain");
    expect(official.diagnosisRecognize).not.toHaveBeenCalled();
    expect(compatible.diagnosisAudio).not.toHaveBeenCalled();
  });
  it("supports the existing qingshuo bridge and reports an unavailable bridge clearly", () => {
    const api = bridge();
    vi.stubGlobal("window", { api: {}, qingshuo: api });
    expect(diagnosisApi()).toBe(api);
    vi.stubGlobal("window", {});
    expect(() => diagnosisApi()).toThrow("诊断接口尚未就绪");
  });
  it("uses the same production bridge for new S1 methods and only calls them on demand", async () => {
    const current = { ...bridge(), diagnosisStageAudio: vi.fn(async () => new ArrayBuffer(44)), diagnosisExport: vi.fn(async () => false) };
    vi.stubGlobal("window", { qingshuo: current });
    const phone = diagnosisPhoneApi();
    expect(phone).toBe(current);
    expect(current.diagnosisStageAudio).not.toHaveBeenCalled();
    expect(current.diagnosisExport).not.toHaveBeenCalled();
    await phone?.diagnosisArm(true);
    await phone?.diagnosisStageAudio("record-id", "stage3");
    expect(await phone?.diagnosisExport("record-id")).toBe(false);
    expect(current.diagnosisArm).toHaveBeenCalledWith(true);
    expect(current.diagnosisStageAudio).toHaveBeenCalledWith("record-id", "stage3");
    expect(current.diagnosisExport).toHaveBeenCalledWith("record-id");
    expect(current.diagnosisRecognize).not.toHaveBeenCalled();
    vi.stubGlobal("window", { qingshuo: bridge() });
    expect(diagnosisPhoneApi()).toBeUndefined();
  });

  it("shows a local capture entry without model credentials and explains 120 seconds and normal hotkeys", () => {
    const html = renderToStaticMarkup(<Diagnosis active recording={false} settings={{ ...settings, asrProvider: "seed-asr" }} goHome={() => undefined} goSettings={() => undefined} onBusyChange={() => undefined} onCaptureStatus={() => undefined} />);
    expect(html).toContain("采集不需要模型凭证");
    expect(html).toContain("默认不保存");
    expect(html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0]).not.toContain("checked");
    expect(html).toContain("120 秒");
    expect(html).toContain("请勿使用改写热键");
    expect(html).toContain("不联网识别、不润色、不向光标输出");
    expect(html).not.toContain("existing-compatible-key");
  });
});
