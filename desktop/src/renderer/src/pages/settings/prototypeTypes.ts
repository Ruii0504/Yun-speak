import { getT, type Translator } from "../../i18n";
import type { HotkeyMode, Settings, TranslationTargetLanguage } from "../../../../shared/types";
import { SEED_RESOURCE_DURATION, type RecognitionProvider, type SeedAsrSettings } from "../../lib/recognitionConfig";

export type ShortcutAction = "dictation" | "translation";
export type ShortcutMap = Record<ShortcutAction, string[]>;
export interface ModelConfig extends SeedAsrSettings { url: string; apiKey: string; model: string; provider?: RecognitionProvider }
export interface PrototypeAudioState { quietEchoCancellation?: boolean; deviceId: string; remoteEnabled: boolean; remoteMode: "lan" | "relay"; relayUrl: string }
export interface PrototypePreferences {
  shortcuts: ShortcutMap;
  hotkeyMode: HotkeyMode;
  translationTargetLanguage: TranslationTargetLanguage;
  recognitionLanguage: string;
  localModel: string;
  audio: PrototypeAudioState;
  models: { recognition: ModelConfig; language: ModelConfig };
  theme: Settings["theme"];
}
const KEY_LABELS: Record<string, string> = {
  ControlRight: "Right Ctrl", ControlLeft: "Left Ctrl", AltRight: "Right Alt", AltLeft: "Left Alt",
  ShiftRight: "Right Shift", ShiftLeft: "Left Shift", MetaLeft: "Left Win", MetaRight: "Right Win",
  Space: "Space", CapsLock: "Caps Lock", Enter: "Enter", Tab: "Tab", Backspace: "Backspace",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
};
export function shortcutKeyLabel(code: string, t: Translator = getT("zh-CN", "zh-CN")): string {
  if (code === "Mouse0" || code === "Mouse1" || code === "Mouse2" || code === "Mouse3" || code === "Mouse4") return t(`voice.${code}`);
  const label = KEY_LABELS[code] ?? code.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad/, "Num ");
  const side = /^(Left|Right) (.+)$/.exec(label);
  return side ? t(side[1] === "Left" ? "voice.left" : "voice.right", { name: side[2] ?? label }) : label;
}
export function shortcutLabel(codes: string[], t: Translator): string {
  return codes.map(code => shortcutKeyLabel(code, t)).join(" + ");
}
const LEGACY_KEYS: Record<string, string> = {
  RightCtrl: "ControlRight", LeftCtrl: "ControlLeft", Ctrl: "ControlLeft", Control: "ControlLeft",
  RightAlt: "AltRight", LeftAlt: "AltLeft", Alt: "AltLeft", RightShift: "ShiftRight", LeftShift: "ShiftLeft",
  Shift: "ShiftLeft", Win: "MetaLeft", Super: "MetaLeft", LeftMeta: "MetaLeft", RightMeta: "MetaRight",
  MouseLeft: "Mouse0", MouseMiddle: "Mouse1", MouseRight: "Mouse2", MouseBack: "Mouse3", MouseForward: "Mouse4",
};
const NATIVE_KEYS: Record<string, string> = Object.fromEntries(Object.entries(LEGACY_KEYS).map(([native, dom]) => [dom, native]));
Object.assign(NATIVE_KEYS, { ControlLeft: "LeftCtrl", AltLeft: "LeftAlt", ShiftLeft: "LeftShift", MetaLeft: "LeftMeta" });
function fromBinding(binding: string): string[] { return binding.split("+").map(key => { const k=key.trim(); return LEGACY_KEYS[k] ?? (/^[a-z]$/i.test(k) ? "Key"+k.toUpperCase() : /^[0-9]$/.test(k) ? "Digit"+k : k); }); }
export function toNativeBinding(codes: string[]): string { return codes.map(code => NATIVE_KEYS[code] ?? code.replace(/^Key/, "").replace(/^Digit/, "")).join("+"); }
export function createPrototypePreferences(settings: Settings): PrototypePreferences {
  return {
    shortcuts: { dictation: fromBinding(settings.hotkeyHold), translation: fromBinding(settings.hotkeyTranslation) },
    translationTargetLanguage: settings.translationTargetLanguage,
    recognitionLanguage: settings.language || "auto",
    localModel: settings.localModel,
    hotkeyMode: settings.hotkeyMode === "hold" ? "hold" : "toggle",
    audio: { quietEchoCancellation: settings.quietEchoCancellation !== false, deviceId: settings.micDeviceId, remoteEnabled: settings.remoteMicEnabled, remoteMode: "lan", relayUrl: settings.remoteRelayUrl },
    models: { recognition: { url: settings.asrBaseUrl, apiKey: settings.asrApiKey, model: settings.asrModel, provider: settings.asrProvider, seedAsrAuthMode: settings.seedAsrAuthMode ?? "api-key", seedAsrApiKey: settings.seedAsrApiKey ?? "", seedAsrAppId: settings.seedAsrAppId ?? "", seedAsrAccessToken: settings.seedAsrAccessToken ?? "", seedAsrResourceId: settings.seedAsrResourceId || SEED_RESOURCE_DURATION }, language: { url: settings.polishBaseUrl, apiKey: settings.polishApiKey, model: settings.polishModel } },
    theme: settings.theme,
  };
}
/** Persist only changed fields, so editing appearance never activates a cloud model. */
export function preferencesPatch(before: PrototypePreferences, after: PrototypePreferences): Partial<Settings> {
  const patch: Partial<Settings> = {};
  for (const [action, field] of [["dictation","hotkeyHold"],["translation","hotkeyTranslation"]] as const) {
    if (toNativeBinding(before.shortcuts[action]) !== toNativeBinding(after.shortcuts[action])) patch[field] = toNativeBinding(after.shortcuts[action]);
  }
  if (before.translationTargetLanguage !== after.translationTargetLanguage) patch.translationTargetLanguage = after.translationTargetLanguage;
  if (before.recognitionLanguage !== after.recognitionLanguage) patch.language = after.recognitionLanguage;
  if (before.hotkeyMode !== after.hotkeyMode) patch.hotkeyMode = after.hotkeyMode;
  if ((before.audio.quietEchoCancellation ?? true) !== (after.audio.quietEchoCancellation ?? true)) patch.quietEchoCancellation = after.audio.quietEchoCancellation ?? true;
  if (before.audio.remoteEnabled !== after.audio.remoteEnabled) Object.assign(patch, { remoteMicEnabled: after.audio.remoteEnabled, remoteMicMode: "lan" });
  if (before.audio.deviceId !== after.audio.deviceId) patch.micDeviceId = after.audio.deviceId;
  if (before.theme !== after.theme) patch.theme = after.theme;
  if (JSON.stringify(before.models.recognition) !== JSON.stringify(after.models.recognition)) {
    const config = after.models.recognition;
    Object.assign(patch, {
      asrProvider: config.provider ?? "openai",
      asrBaseUrl: config.url, asrApiKey: config.apiKey, asrModel: config.model,
      seedAsrAuthMode: config.seedAsrAuthMode ?? "api-key", seedAsrApiKey: config.seedAsrApiKey ?? "",
      seedAsrAppId: config.seedAsrAppId ?? "", seedAsrAccessToken: config.seedAsrAccessToken ?? "",
      seedAsrResourceId: config.seedAsrResourceId || SEED_RESOURCE_DURATION,
    });
  }
  if (JSON.stringify(before.models.language) !== JSON.stringify(after.models.language)) Object.assign(patch, { polishBaseUrl: after.models.language.url, polishApiKey: after.models.language.apiKey, polishModel: after.models.language.model });
  return patch;
}
