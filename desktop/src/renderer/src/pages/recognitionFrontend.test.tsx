// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { DiagnosisRecord } from "../../../shared/recognition-diagnostics";
import { api } from "../api";
import { formatDictationMs } from "../lib/dictationTiming";
import { readFileSync } from "node:fs";
import { SettingsPage, settingsTarget } from "./settings";
import { TranslationContext } from "../TranslationContext";
import { WORKSPACE_COPY, type WorkspaceKey } from "../workspaceCopy";
import { diagnosisLegacyCopy } from "../../../shared/locales/zh-CN";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../api", () => ({ api: {
  dismissError: vi.fn(), cancelRecord: vi.fn(), retryRecord: vi.fn(),
  localModels: vi.fn(async () => []), micList: async () => [], onLevel: () => () => {}, onStatus: () => () => {},
  updateState: async () => null, onUpdateState: () => () => {}, updateCheck: vi.fn(async () => ({ status: "upToDate" })),
} }));
import { renderToStaticMarkup } from "react-dom/server";
import type { Settings } from "../../../shared/types";
import { createPrototypePreferences, preferencesPatch } from "./settings/prototypeTypes";
import { SeedAsrFields } from "./settings/SeedAsrFields";
import { ModelPreferencesSection } from "./settings/ModelPreferencesSection";
import { ASR_PRESETS, LLM_PRESETS } from "../lib/modelPresets";
import { Diagnosis } from "./Diagnosis";
import { Home, formatAverageSpeed, dictationShortcut, polishStateText } from "./Home";
import { AudioPreferencesSection } from "./settings/AudioPreferencesSection";
import { diagnosisApi, diagnosisPhoneApi, type DiagnosisApi } from "../lib/diagnosisApi";
import { recognitionCredentialError, redactRecognitionError, SEED_RESOURCE_CONCURRENT, SEED_RESOURCE_DURATION } from "../lib/recognitionConfig";
import { panelStageText } from "../lib/voiceStage";
import { VOICE_COPY, type VoiceKey } from "../voiceCopy";
import { getT } from "../i18n";

const settings: Settings = {
  hotkeyHold: "RightCtrl", hotkeyTranslation: "RightAlt", translationTargetLanguage: "en", hotkeyMode: "toggle", hotkeyRewrite: "F8", holdDelayMs: 120, minRecordMs: 300,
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
      update={() => undefined} setPolishEnabled={async () => undefined} remoteMic={<div />} shortcuts={{ dictation: ["ControlRight"], translation: ["AltRight"] }} />);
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
  it("maps recognition language independently and patches only changes", () => {
    const before = createPrototypePreferences(settings);
    expect(before.recognitionLanguage).toBe("zh");
    expect(createPrototypePreferences({ ...settings, language: "" }).recognitionLanguage).toBe("auto");
    expect(before.models.recognition).not.toHaveProperty("language");
    expect(preferencesPatch(before, before)).not.toHaveProperty("language");
    expect(preferencesPatch(before, { ...before, recognitionLanguage: "en" })).toEqual({ language: "en" });
  });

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

describe("voice into type display contracts", () => {
  it("uses the em dash and pending label source when average speed is unavailable", () => {
    expect(formatAverageSpeed(undefined)).toBe("—");
    expect(formatAverageSpeed(null)).toBe("—");
    expect(formatAverageSpeed(185.25)).toBe("185.3");
  });
  it("maps polish to the configured three-state display", () => {
    expect(polishStateText(getT("zh-CN", "en"), { polishEnabled: false, polishBaseUrl: "" })).toBe("未配置服务");
    expect(polishStateText(getT("zh-CN", "en"), { polishEnabled: false, polishBaseUrl: "https://example.test" })).toBe("已关闭");
    expect(polishStateText(getT("zh-CN", "en"), { polishEnabled: true, polishBaseUrl: "https://example.test" })).toBe("已开启");
  });
  it("keeps stage text tied to existing status fields", () => {
    expect(panelStageText(getT("zh-CN", "en"), { state: "connecting", captureSource: "phone" })).toBe("手机正在准备麦克风");
    expect(panelStageText(getT("zh-CN", "en"), { state: "transcribing", loadingModel: true })).toBe("正在加载语音模型");
    expect(panelStageText(getT("zh-CN", "en"), { state: "polishing", rewrite: true })).toBe("正在改写");
  });
});


describe("Voice into Type localization", () => {
  for (const lang of ["zh-CN", "zh-TW", "en", "ja", "ko"] as const) {
    it(`renders both destinations, keyboard and stage text in ${lang}`, () => {
      const t = getT(lang, "en");
      expect(Object.keys(VOICE_COPY[lang])).toEqual(Object.keys(VOICE_COPY.en));
      for (const key of Object.keys(VOICE_COPY.en) as VoiceKey[]) expect(t(key).trim()).toBeTruthy();
      expect(t("voice.locale")).toBe(lang);
      expect(dictationShortcut(["Mouse1", "KeyQ"], t)).toBe(`${t("voice.Mouse1")} + Q`);
      expect(panelStageText(t, { state: "recording" }, true)).toBe(t("voice.listen"));
      expect(panelStageText(t, { state: "polishing", translating: true }, true)).toBe(t("voice.translating"));
      expect(panelStageText(t, { state: "polishing", translating: true })).toBe(t("voice.translating"));
      for (const key of ["ui.translateHelp", "ui.translationTargetLanguage", "ui.translationTargetLanguageHelp",
        "toast.translateNoModel", "toast.translateNoModelBody", "toast.translateFailed", "toast.translateFailedBody"] as const) {
        expect(t(key)).not.toBe(key);
        expect(t(key)).not.toContain("???");
      }
      expect(panelStageText(t, { state: "polishing", rewrite: true }, true)).toBe(t("panel.rewriting"));
      expect(panelStageText(t, { state: "transcribing", loadingModel: true }, true)).toBe(t("voice.load"));
      expect(panelStageText(t, { state: "error" })).toBe(t("voice.failed"));
      for (const autoPaste of [true, false]) {
        const noop = () => undefined;
        const html = renderToStaticMarkup(<Home t={t} settings={{ ...settings, uiLanguage: lang, autoPaste, remoteMicEnabled: autoPaste }} doubaoReady
          stats={{ words: 12345, durationMs: 60000, sessions: 1, savedMs: 0 }} goSettings={noop} goDiagnosis={noop}
          diagnosisArmed={false} recording={false} goRemoteMic={noop} goModelSettings={noop} update={noop}
          setPolishEnabled={async () => undefined} shortcuts={{ dictation: ["ControlRight"], translation: [] }} />);
        expect(html).toContain(t(autoPaste ? "voice.paste" : "voice.history"));
        expect(html).toContain(t("voice.speak").split("{kbd}")[0]!);
        expect(html).toContain(t(autoPaste ? "voice.view" : "voice.connect"));
        expect(html).toContain(t("voice.right", { name: "Ctrl" }));
        expect(html).toContain(new Intl.NumberFormat(lang).format(12345));
        expect(html).toContain(t("voice.model"));
        expect(html).not.toContain('role="switch"');

        const holdHtml = renderToStaticMarkup(<Home t={t} settings={{ ...settings, hotkeyMode: "hold", uiLanguage: lang, autoPaste, remoteMicEnabled: autoPaste }} doubaoReady
          stats={{ words: 12345, durationMs: 60000, sessions: 1, savedMs: 0 }} goSettings={noop} goDiagnosis={noop}
          diagnosisArmed={false} recording={false} goRemoteMic={noop} goModelSettings={noop} update={noop}
          setPolishEnabled={async () => undefined} shortcuts={{ dictation: ["ControlRight"], translation: [] }} />);
        expect(holdHtml).toContain(t(autoPaste ? "voice.pasteHold" : "voice.historyHold"));
        expect(holdHtml).toContain(t("voice.speakHold").split("{kbd}")[0]!);
      }
      for (const sharedKey of ["toast.phoneRecording", "toast.phoneRecordingBody", "history.emptyHint", "toast.modelReadyBody", "toast.rewriteNoSelectionBody"] as const) {
        expect(t(sharedKey).trim(), sharedKey).not.toBe("");
        expect(t(sharedKey)).not.toBe(sharedKey);
      }
    });
  }
});

describe("Voice into Type workspaces", () => {
  for (const lang of ["zh-CN", "zh-TW", "en", "ja", "ko"] as const) {
    const t = getT(lang, lang);
    it(`resolves workspace and diagnostic labels and preserves placeholders in ${lang}`, () => {
      for (const key of Object.keys(WORKSPACE_COPY) as WorkspaceKey[]) {
        const text = t(key);
        expect(text.trim(), key).not.toBe("");
        expect(text).not.toBe(key);
        expect(text.match(/\{\w+\}/g)?.sort()).toEqual(WORKSPACE_COPY[key][0].match(/\{\w+\}/g)?.sort());
      }
      for (const key of Object.keys(diagnosisLegacyCopy) as Array<keyof typeof diagnosisLegacyCopy>) {
        expect(t(key).trim(), key).not.toBe("");
        expect(t(key)).not.toBe(key);
      }
      expect(formatDictationMs(undefined, t)).toBe(t("diagnosis.legacy.notRecorded"));
      expect(t("diagnosis.legacy.retentionSuffix", { size: 100 })).toContain("100 MiB");
      if (lang !== "zh-CN") expect(t("diagnosis.legacy.capturePrivacy")).not.toBe(diagnosisLegacyCopy["diagnosis.legacy.capturePrivacy"]);
    });
    it(`offers updates in General without eagerly mounting About in ${lang}`, () => {
      const html = renderToStaticMarkup(<TranslationContext.Provider value={t}>
        <SettingsPage about={{ t, version: "1.0.0", commit: "fixture", autoUpdateCheck: true }}
          value={createPrototypePreferences(settings)} onChange={() => undefined} jumpTab={null} clearJump={() => undefined}
          onTest={async () => ({ ok: false, detail: "" })} onCaptureChange={() => undefined} remoteMic={null} error="" />
      </TranslationContext.Provider>);
      const section = html.split('id="settings-general"')[1]?.split("</section>")[0];
      expect(section).toContain('id="settings-updates"');
      expect(section).toContain(t("ui.updates"));
      const message = t("toast.updateAvailableBody", { version: "1.0.0" });
      expect(message).toContain(t("ui.general"));
      expect(message).toContain(t("ui.updates"));
      expect(section).toContain("v1.0.0");
      expect(html).not.toContain(t("settings.about.checkUpdate"));
      for (const key of ["ui.shortcuts", "ui.audio", "ui.models", "ui.general"] as const) expect(html).toContain(t(key));
    });
  }
  it("routes the update notification to the version entry, preserving old links and the phone jump", () => {
    const main = readFileSync("src/main/index.ts", "utf8");
    const target = main.match(/toast\.updateGoDownload[\s\S]{0,600}?tab: "([^"]+)"/)?.[1];
    expect(target).toBe("general#updates");
    expect(settingsTarget(target!)).toBe("settings-updates");
    expect(settingsTarget("about")).toBe("settings-updates");
    expect(settingsTarget("voice#remote-mic")).toBe("settings-phone");
    expect(settingsTarget("model")).toBe("settings-models");
  });
});

async function withRenderer(run: (host: HTMLElement, render: (node: ReactNode) => Promise<void>) => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await run(host, async node => { await act(async () => root.render(node)); });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

describe("model preferences", () => {
  it.each([false, true])("preserves the polish switch when saving a language model (%s)", polishEnabled => {
    const before = createPrototypePreferences({ ...settings, polishEnabled });
    const language = { url: "https://api.deepseek.com/v1", apiKey: "key", model: "deepseek-chat" };
    const patch = preferencesPatch(before, { ...before, models: { ...before.models, language } });
    expect(patch).toEqual({ polishBaseUrl: language.url, polishApiKey: language.apiKey, polishModel: language.model });
  });

  const models = createPrototypePreferences({
    ...settings, asrProvider: "openai", asrBaseUrl: "https://api.openai.com/v1/",
    polishBaseUrl: "https://api.deepseek.com/v1", polishApiKey: "saved-key", polishModel: "private-model",
  }).models;

  async function edit(
    kind: "language" | "recognition",
    run: (host: HTMLElement, onTest: ReturnType<typeof vi.fn>, onChange: ReturnType<typeof vi.fn>) => void | Promise<void>,
    value = models,
    localModel = settings.localModel,
    recognitionLanguage = settings.language,
  ) {
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    const onTest = vi.fn(async () => ({ ok: true, detail: "" }));
    const onChange = vi.fn();
    try {
      await withRenderer(async (host, render) => {
        await render(<ModelPreferencesSection value={value} localModel={localModel} recognitionLanguage={recognitionLanguage} onChange={onChange} onTest={onTest} />);
        act(() => host.querySelectorAll("button")[kind === "language" ? 1 : 0]!.click());
        await run(host, onTest, onChange);
      });
    } finally {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    }
  }

  function change(control: HTMLInputElement | HTMLSelectElement, value: string) {
    act(() => {
      const prototype = control instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(control, value);
      control.dispatchEvent(new Event(control instanceof HTMLInputElement ? "input" : "change", { bubbles: true }));
    });
  }

  it.each(["local", "openai", "chatgpt", "doubao"] as const)("saves only the changed recognition language for %s", async provider => {
    const before = createPrototypePreferences({ ...settings, asrProvider: provider, asrBaseUrl: models.recognition.url, language: "" });
    await edit("recognition", async (host, _, onChange) => {
      const select = host.querySelector<HTMLSelectElement>('select[id$="-recognition-language"]')!;
      expect(select.value).toBe("auto");
      expect([...select.options].map(option => option.value)).toEqual(["auto", "zh", "en", "ja", "ko", "yue"]);
      expect([...select.options].every(option => !option.disabled)).toBe(true);
      change(select, "en");
      expect(onChange).not.toHaveBeenCalled();
      await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
      const [savedModels, recognitionLanguage] = onChange.mock.calls[0]!;
      expect(preferencesPatch(before, { ...before, models: savedModels, recognitionLanguage })).toEqual({ language: "en" });
    }, before.models, before.localModel, before.recognitionLanguage);
  });

  it.each([
    { case: "missing model", asrModel: "" },
    { case: "untrimmed fields", asrModel: " whisper-1 ", asrApiKey: " saved-key ", asrBaseUrl: " https://api.openai.com/v1/ " },
  ])("saves only language for existing OpenAI with $case", async overrides => {
    const before = createPrototypePreferences({ ...settings, asrProvider: "openai", ...overrides });
    await edit("recognition", async (host, _, onChange) => {
      change(host.querySelector<HTMLSelectElement>('select[id$="-recognition-language"]')!, "en");
      await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
      expect(onChange).toHaveBeenCalledOnce();
      const [savedModels, recognitionLanguage] = onChange.mock.calls[0]!;
      expect(preferencesPatch(before, { ...before, models: savedModels, recognitionLanguage })).toEqual({ language: "en" });
    }, before.models);
  });

  it("validates missing model and URL when switching to OpenAI and changing language", async () => {
    const before = createPrototypePreferences({ ...settings, asrProvider: "local", asrModel: "", asrBaseUrl: "" });
    await edit("recognition", async (host, _, onChange) => {
      change(host.querySelector<HTMLSelectElement>('select[id$="-provider"]')!, "openai");
      change(host.querySelector<HTMLSelectElement>('select[id$="-recognition-language"]')!, "en");
      await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
      expect(onChange).not.toHaveBeenCalled();
      expect(host.querySelector('input[id$="-model"]')?.getAttribute("aria-invalid")).toBe("true");
      expect(host.querySelector('input[type="url"]')?.getAttribute("aria-invalid")).toBe("true");
    }, before.models);
  });

  it.each(["false", "rejection"])("retains recognition drafts after a save %s and retries", async failure => {
    await edit("recognition", async (host, _, onChange) => {
      const language = host.querySelector<HTMLSelectElement>('select[id$="-recognition-language"]')!;
      const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
      change(language, "en");
      change(key, "new-key");
      if (failure === "false") onChange.mockResolvedValueOnce(false);
      else onChange.mockRejectedValueOnce(new Error("Write failed"));
      onChange.mockResolvedValueOnce(true);
      const save = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => save.click());
      expect(host.querySelector("dialog")?.open).toBe(true);
      expect(language.value).toBe("en");
      expect(key.value).toBe("new-key");
      expect(host.textContent).not.toContain(getT("zh-CN", "zh-CN")("ui.modelSaved"));
      await act(async () => save.click());
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(onChange.mock.calls[1]).toEqual(onChange.mock.calls[0]);
      expect(host.querySelector("dialog")).toBeNull();
    });
  });

  it("shows Seed-ASR confirmation only after a successful retry", async () => {
    const saved = getT("zh-CN", "zh-CN")("ui.modelSaved");
    await edit("recognition", async (host, _, onChange) => {
      change(host.querySelector<HTMLSelectElement>('select[id$="-provider"]')!, "seed-asr");
      const key = host.querySelector<HTMLInputElement>('input[id$="-seed-key"]')!;
      change(key, "new-seed-key");
      onChange.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      const save = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => save.click());
      expect(host.querySelector("dialog")?.open).toBe(true);
      expect(key.value).toBe("new-seed-key");
      expect(host.textContent).not.toContain(saved);
      await act(async () => save.click());
      expect(onChange).toHaveBeenCalledTimes(2);
      expect(host.textContent).toContain(saved);
    });
  });

  it("hides the recognition language when switching to Seed-ASR", async () => {
    await edit("recognition", host => {
      expect(host.querySelector('select[id$="-recognition-language"]')).not.toBeNull();
      change(host.querySelector<HTMLSelectElement>('select[id$="-provider"]')!, "seed-asr");
      expect(host.querySelector('select[id$="-recognition-language"]')).toBeNull();
    });
  });

  it.each(["fire-red-asr2-ctc-zh-en-int8", "base-q5_1"])("applies local language restrictions for %s", async localModel => {
    const t = getT("zh-CN", "zh-CN");
    await edit("recognition", host => {
      change(host.querySelector<HTMLSelectElement>('select[id$="-provider"]')!, "local");
      const select = host.querySelector<HTMLSelectElement>('select[id$="-recognition-language"]')!;
      if (localModel === "fire-red-asr2-ctc-zh-en-int8") {
        expect(select.disabled).toBe(true);
        expect(select.selectedOptions[0]!.textContent).toBe(t("settings.asrLanguageFireRedAuto"));
        expect(host.textContent).toContain(t("settings.asrLanguageFireRedHint"));
      } else {
        expect(select.disabled).toBe(false);
        expect(select.querySelector<HTMLOptionElement>('option[value="yue"]')!.disabled).toBe(true);
        expect(host.textContent).toContain(t("settings.asrLanguageYueWhisperHint"));
      }
    }, models, localModel);
  });

  it.each([["language", LLM_PRESETS], ["recognition", ASR_PRESETS]] as const)("selects every %s preset and its default model", async (kind, presets) => {
    await edit(kind, host => {
      const provider = host.querySelector<HTMLSelectElement>('select[id$="-preset"]')!;
      const model = host.querySelector<HTMLSelectElement>('select[id$="-model-select"]')!;
      expect(provider.value).toBe(kind === "language" ? "deepseek" : "openai");
      expect(Array.from(provider.options, option => option.value)).toEqual(presets.map(preset => preset.id));
      for (const preset of presets) {
        change(provider, preset.id);
        expect(Array.from(model.options, option => option.value)).toEqual([...preset.models, "__custom__"]);
        expect(model.value).toBe(preset.models[0] ?? "__custom__");
        const toggle = host.querySelector<HTMLButtonElement>("[aria-expanded]");
        if (preset.isCustom) {
          expect(toggle).toBeNull();
          expect(host.querySelector('input[id$="-model"]')).toBeTruthy();
        } else {
          act(() => toggle!.click());
          expect(host.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe(preset.url);
        }
      }
    });
  });

  it("restores a custom ID and retains the saved key when changing only the model", async () => {
    await edit("language", host => {
      const model = host.querySelector<HTMLSelectElement>('select[id$="-model-select"]')!;
      expect(model.value).toBe("__custom__");
      expect(host.querySelector<HTMLInputElement>('input[id$="-model"]')!.value).toBe("private-model");
      change(model, "deepseek-reasoner");
      expect(host.querySelector('input[id$="-model"]')).toBeNull();
      change(model, "__custom__");
      change(host.querySelector<HTMLInputElement>('input[id$="-model"]')!, "other-model");
      expect(host.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("saved-key");
    });
  });

  it("keeps the custom model input focused through exact preset matches", async () => {
    await edit("language", host => {
      change(host.querySelector<HTMLSelectElement>('select[id$="-preset"]')!, "openai");
      const model = host.querySelector<HTMLSelectElement>('select[id$="-model-select"]')!;
      change(model, "__custom__");
      const input = host.querySelector<HTMLInputElement>('input[id$="-model"]')!;
      expect(document.activeElement).toBe(input);
      const id = "gpt-4o-mini-2024";
      for (let length = 1; length <= id.length; length++) {
        change(input, id.slice(0, length));
        expect(document.activeElement).toBe(input);
        expect(model.value).toBe("__custom__");
      }
      expect(input.value).toBe(id);
    });
  });

  it.each(["groq", "deepseek"])("clears the draft key when switching from OpenAI to %s", async destination => {
    await edit("language", host => {
      const provider = host.querySelector<HTMLSelectElement>('select[id$="-preset"]')!;
      const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
      change(provider, "openai");
      change(key, "new-key");
      change(provider, destination);
      expect(key.value).toBe("");
      expect(host.textContent).toContain("地址已变更，请重新填写该服务的 API Key");
    });
  });

  it.each([".qs-model-test", 'button[type="submit"]'])("blocks a re-entered saved key on %s", async action => {
    await edit("language", (host, onTest, onChange) => {
      const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
      change(host.querySelector<HTMLSelectElement>('select[id$="-preset"]')!, "openai");
      expect(key.value).toBe("");
      expect(host.textContent).toContain("地址已变更，请重新填写该服务的 API Key");
      change(key, " saved-key ");
      act(() => host.querySelector<HTMLButtonElement>(action)!.click());
      expect(onTest).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      expect(key.value).toBe("");
    });
  });

  it("prevents saving an old ASR key for a new address through the local channel", async () => {
    let stored: Settings = { ...settings, asrProvider: "openai", asrBaseUrl: models.recognition.url };
    const newUrl = "https://api.groq.com/openai/v1";
    for (const channel of ["local", "openai"] as const) {
      const before = createPrototypePreferences(stored);
      await edit("recognition", async (host, _, onChange) => {
        if (channel === "local") {
          change(host.querySelector<HTMLSelectElement>('select[id$="-preset"]')!, "groq");
          change(host.querySelector<HTMLInputElement>('input[type="password"]')!, settings.asrApiKey);
        }
        change(host.querySelector<HTMLSelectElement>('select[id$="-provider"]')!, channel);
        await act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
        expect(onChange).toHaveBeenCalledOnce();
        stored = { ...stored, ...preferencesPatch(before, { ...before, models: onChange.mock.calls[0]![0] }) };
        expect(stored).toMatchObject({ asrProvider: channel, asrBaseUrl: newUrl, asrApiKey: "" });
      }, before.models);
    }
    await edit("recognition", async (host, onTest) => {
      await act(async () => host.querySelector<HTMLButtonElement>(".qs-model-test")!.click());
      expect(onTest).toHaveBeenCalledWith("recognition", expect.objectContaining({ url: newUrl, apiKey: "" }));
    }, createPrototypePreferences(stored).models);
  });

  it("clears the key on address changes and expands and focuses an invalid hidden address", async () => {
    await edit("recognition", (host, onTest) => {
      const toggle = host.querySelector<HTMLButtonElement>("[aria-expanded]")!;
      const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      act(() => toggle.click());
      const url = host.querySelector<HTMLInputElement>('input[type="url"]')!;
      change(url, "https://api.openai.com/v1///");
      expect(key.value).toBe(settings.asrApiKey);
      change(url, "https://api.openai.com/v1?tenant=one");
      expect(key.value).toBe("");
      change(key, "new-key");
      change(url, "https://api.openai.com/v1?tenant=two");
      expect(key.value).toBe("");
      change(key, "another-key");
      change(url, "https://other.test/v1");
      expect(key.value).toBe("");
      change(url, "invalid");
      act(() => toggle.click());
      expect(host.querySelector('input[type="url"]')).toBeNull();
      act(() => host.querySelector<HTMLButtonElement>(".qs-model-test")!.click());
      expect(onTest).not.toHaveBeenCalled();
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(host.querySelector('input[type="url"]'));
      expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true");
    });
  });
});

it("dismisses a Home error without cancelling a recording", async () => {
  const t = getT("en", "en");
  const noop = () => undefined;
  await withRenderer(async (host, render) => {
    await render(<Home t={t} settings={settings} doubaoReady
      status={{ state: "error", hotkeyHold: settings.hotkeyHold, canRetry: true }}
      stats={{ words: 0, durationMs: 0, sessions: 0, savedMs: 0 }} goSettings={noop} goDiagnosis={noop}
      diagnosisArmed={false} recording={false} goRemoteMic={noop} goModelSettings={noop} update={noop}
      setPolishEnabled={async () => undefined} shortcuts={{ dictation: ["ControlRight"], translation: [] }} />);
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="alert"] button'));
    expect(buttons.map(button => button.textContent)).toEqual([t("voice.retry"), t("ui.dismissError")]);
    buttons[1]!.click();
    expect(api.dismissError).toHaveBeenCalledOnce();
    expect(api.cancelRecord).not.toHaveBeenCalled();
  });
});

describe("settings and diagnosis interactions", () => {
  it.each(["General button", "general#updates", "about"])("opens the original, working check button via %s", async entry => {
    const t = getT("en", "en");
    // jsdom has no layout or native modal implementation; keep the real click,
    // component effects, dialog children, and update callback in the test.
    const scroll = vi.fn();
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    const clear = vi.fn();
    vi.mocked(api.updateCheck).mockClear();
    try {
      await withRenderer(async (host, render) => {
        const page = (tab: string | null) => <TranslationContext.Provider value={t}>
          <SettingsPage about={{ t, version: "1.0.0", commit: "fixture", autoUpdateCheck: false }}
            value={createPrototypePreferences(settings)} onChange={() => undefined} jumpTab={tab} clearJump={clear}
            onTest={async () => ({ ok: false, detail: "" })} onCaptureChange={() => undefined} remoteMic={null} error="" />
        </TranslationContext.Provider>;
        await render(page(null));
        expect(host.querySelector(".qs-about")).toBeNull();
        const target = host.querySelector("#settings-general #settings-updates")!;
        target.scrollIntoView = scroll;
        if (entry !== "General button") {
          await render(page(entry));
          expect(scroll.mock.contexts).toContain(target);
          expect(clear).toHaveBeenCalledOnce();
          await render(page(null));
        } else {
          await act(async () => target.querySelector("button")!.click());
        }
        const dialog = host.querySelector("dialog[open] .qs-about")!;
        expect(dialog.textContent).toContain("1.0.0");
        const check = [...dialog.querySelectorAll("button")].find(button => button.textContent === t("settings.about.checkUpdate"))!;
        expect(api.updateCheck).not.toHaveBeenCalled();
        await act(async () => check.click());
        expect(api.updateCheck).toHaveBeenCalledOnce();
        expect(dialog.textContent).toContain(t("settings.about.upToDate", { version: "1.0.0" }));
      });
    } finally {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    }
  });

  it("retranslates an existing expired-record notice without remounting or another selection", async () => {
    const current = bridge();
    const levels = { peak: 0, rms: 0, gainDb: 0, clippedSamples: 0 };
    const record: DiagnosisRecord = {
      schemaVersion: 1, id: "expired", createdAt: "2026-12-20T09:12:34Z", source: "desktop", durationMs: 1000,
      sampleRate: 16000, bitsPerSample: 16, channels: 1, sampleCount: 16000, totalBytes: 32000,
      settings: { quietMode: false, echoCancellation: false, processing: "raw", provider: "local", model: "fixture" },
      capture: {}, levels: { raw: levels, gain: levels, "highpass-gain": levels }, transcripts: {}, expectedText: "",
    };
    current.diagnosisStatus.mockResolvedValue({ armed: false });
    current.diagnosisList.mockResolvedValue([record]);
    current.diagnosisGet.mockResolvedValue(record);
    vi.stubGlobal("qingshuo", { ...current, history: async () => [] });
    const noop = () => undefined;
    await withRenderer(async (host, render) => {
      const page = (uiLanguage: Settings["uiLanguage"]) => <Diagnosis active recording={false} settings={{ ...settings, uiLanguage }}
        goHome={noop} goSettings={noop} onBusyChange={noop} onCaptureStatus={noop} />;
      await render(page("zh-TW"));
      await act(async () => host.querySelector<HTMLButtonElement>(".qs-diagnosis-record")!.click());
      expect(host.querySelector("#diagnosis-expected")).not.toBeNull();
      current.diagnosisList.mockResolvedValue([]);
      await act(async () => host.querySelector<HTMLButtonElement>(".qs-diagnosis-actions button:last-child")!.click());
      const live = host.querySelector('[aria-live="polite"][aria-atomic="true"]')!;
      for (const lang of ["zh-TW", "en", "ja", "ko", "zh-CN"] as const) {
        await render(page(lang));
        expect(live.textContent).toBe(getT(lang, lang)("diagnosis.legacy.recordExpired"));
      }
      expect(current.diagnosisGet).toHaveBeenCalledOnce();
    });
  });

  it("switches hotkeyMode in ShortcutSection without adding a rewrite row and persists only hotkeyMode", async () => {
    const before = createPrototypePreferences(settings);
    expect(before.hotkeyMode).toBe("toggle");
    expect(preferencesPatch(before, { ...before, hotkeyMode: "hold" })).toEqual({ hotkeyMode: "hold" });

    const t = getT("zh-CN", "zh-CN");
    const onChange = vi.fn();
    await withRenderer(async (host, render) => {
      const renderSettings = (mode: Settings["hotkeyMode"]) => render(
        <TranslationContext.Provider value={t}>
          <SettingsPage about={{ t, version: "1.0.0", commit: "fixture", autoUpdateCheck: false }}
            value={createPrototypePreferences({ ...settings, hotkeyMode: mode })} onChange={onChange} jumpTab={null} clearJump={() => undefined}
            onTest={async () => ({ ok: false, detail: "" })} onCaptureChange={() => undefined} remoteMic={null} error="" />
        </TranslationContext.Provider>,
      );
      await renderSettings("toggle");
      const section = host.querySelector("#settings-shortcuts")!;
      const radios = [...section.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      expect(radios.map(el => [el.textContent, el.getAttribute("aria-checked")])).toEqual([
        [t("ui.hotkeyModeToggle"), "true"],
        [t("ui.hotkeyModeHold"), "false"],
      ]);
      expect(section.textContent).toContain(t("ui.dictateHelp"));
      expect(section.querySelectorAll(".qs-shortcut-keybox")).toHaveLength(2);

      await act(async () => radios[1]!.click());
      expect(onChange).toHaveBeenCalledOnce();
      expect(preferencesPatch(before, onChange.mock.calls[0]![0])).toEqual({ hotkeyMode: "hold" });

      const target = section.querySelector<HTMLSelectElement>("#qs-translation-language")!;
      expect(target.value).toBe("en");
      expect([...target.options].map(option => option.value)).toEqual(["en", "zh-CN", "zh-TW", "ja", "ko", "fr", "de", "es"]);
      await act(async () => {
        target.value = "fr";
        target.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      expect(preferencesPatch(before, onChange.mock.calls[1]![0])).toEqual({ translationTargetLanguage: "fr" });

      await renderSettings("hold");
      expect(section.textContent).toContain(t("ui.dictateHoldHelp"));
    });
  });

  it("renews hotkey suspension past 20s while editing a shortcut and releases cleanly on cancel or unmount", async () => {
    vi.useFakeTimers();
    try {
      const t = getT("zh-CN", "zh-CN");
      let suspended = false;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const calls: boolean[] = [];
      const onCaptureChange = (active: boolean) => {
        calls.push(active);
        clearTimeout(watchdog);
        suspended = active;
        if (active) watchdog = setTimeout(() => { suspended = false; }, 20_000);
      };

      await withRenderer(async (host, render) => {
        const page = () => (
          <TranslationContext.Provider value={t}>
            <SettingsPage about={{ t, version: "1.0.0", commit: "fixture", autoUpdateCheck: false }}
              value={createPrototypePreferences(settings)} onChange={() => undefined} jumpTab={null} clearJump={() => undefined}
              onTest={async () => ({ ok: false, detail: "" })} onCaptureChange={onCaptureChange} remoteMic={null} error="" />
          </TranslationContext.Provider>
        );
        await render(page());

        const keybox = host.querySelector<HTMLButtonElement>("#settings-shortcuts .qs-shortcut-keybox")!;
        await act(async () => keybox.click());
        expect(suspended).toBe(true);
        expect(calls).toEqual([true]);

        // Stay in capture mode past the 20s main-process watchdog; 10s keepalives prevent premature resume.
        await act(async () => { vi.advanceTimersByTime(25_000); });
        expect(suspended).toBe(true);
        expect(calls).toEqual([true, true, true]);

        // Exiting capture clears the keepalive interval and unsuspends immediately.
        const cancel = host.querySelector<HTMLButtonElement>("#settings-shortcuts .qs-shortcut-cancel")!;
        await act(async () => cancel.click());
        expect(suspended).toBe(false);
        expect(calls).toEqual([true, true, true, false]);
        await act(async () => { vi.advanceTimersByTime(30_000); });
        expect(calls).toEqual([true, true, true, false]);

        // Re-entering capture and unmounting the section also unsuspends and clears timers.
        await act(async () => keybox.click());
        expect(suspended).toBe(true);
      });

      expect(suspended).toBe(false);
      expect(calls.at(-1)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
