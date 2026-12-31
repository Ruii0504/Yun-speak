import { getT, type Translator } from "../i18n";
import type { Settings } from "../../../shared/types";

export type RecognitionProvider = Settings["asrProvider"];
export type SeedAsrSettings = Partial<Pick<Settings, "seedAsrAuthMode" | "seedAsrApiKey" | "seedAsrAppId" | "seedAsrAccessToken" | "seedAsrResourceId">>;
export type RecognitionSettings = Settings;
export const SEED_RESOURCE_DURATION = "volc.seedasr.sauc.duration";
export const SEED_RESOURCE_CONCURRENT = "volc.seedasr.sauc.concurrent";
export const recognitionProviders = (t: Translator): { value: RecognitionProvider; label: string }[] => [
  { value: "seed-asr", label: t("ui.seedAsr") },
  { value: "doubao", label: t("ui.doubao") },
  { value: "openai", label: t("ui.compatible") },
  { value: "chatgpt", label: t("ui.chatgpt") },
  { value: "local", label: t("ui.localAsr") },
];
export function seedCredentialError(config: SeedAsrSettings, t: Translator = getT("zh-CN", "zh-CN")): string {
  if (config.seedAsrAuthMode === "legacy") {
    if (!config.seedAsrAppId?.trim() || !config.seedAsrAccessToken?.trim()) return t("ui.needLegacy");
  } else if (!config.seedAsrApiKey?.trim()) return t("ui.needSeed");
  return "";
}
export function recognitionCredentialError(settings: RecognitionSettings, t: Translator = getT("zh-CN", "zh-CN")): string {
  if (settings.asrProvider === "seed-asr") return seedCredentialError(settings, t);
  if (settings.asrProvider === "openai" && (!settings.asrBaseUrl?.trim() || !settings.asrModel?.trim())) return t("ui.needConfig");
  return "";
}
type RecognitionSecrets = SeedAsrSettings & { asrApiKey?: string; polishApiKey?: string };
/** Mask all credential snapshots together, before truncation or presentation. */
export function redactRecognitionError(message: string, ...snapshots: RecognitionSecrets[]): string {
  return localizedRecognitionError(getT("zh-CN", "zh-CN"), message, ...snapshots);
}
export function localizedRecognitionError(t: Translator, message: string, ...snapshots: RecognitionSecrets[]): string {
  const variants = new Set<string>();
  for (const settings of snapshots) {
    for (const secret of [settings.seedAsrApiKey, settings.seedAsrAppId, settings.seedAsrAccessToken, settings.asrApiKey, settings.polishApiKey]) {
      if (!secret?.trim()) continue;
      for (const value of [secret, secret.trim()]) {
        variants.add(value);
        variants.add(JSON.stringify(value).slice(1, -1));
        try { variants.add(encodeURIComponent(value)); } catch { /* Invalid surrogate: still mask the literal and JSON forms. */ }
      }
    }
  }
  // One pass, longest first: a short key must not expose the suffix of a longer key.
  const alternatives = [...variants].sort((a, b) => b.length - a.length).map(value => value.replace(/[.*+?^{}()|[\]\\$]/g, "\\$&"));
  const text = alternatives.length ? message.replace(new RegExp(alternatives.join("|"), "g"), () => t("ui.redacted")) : message;
  return text.slice(0, 600);
}
