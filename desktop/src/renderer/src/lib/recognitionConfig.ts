import type { Settings } from "../../../shared/types";

export type RecognitionProvider = Settings["asrProvider"];
export type SeedAsrSettings = Partial<Pick<Settings, "seedAsrAuthMode" | "seedAsrApiKey" | "seedAsrAppId" | "seedAsrAccessToken" | "seedAsrResourceId">>;
export type RecognitionSettings = Settings;
export const SEED_RESOURCE_DURATION = "volc.seedasr.sauc.duration";
export const SEED_RESOURCE_CONCURRENT = "volc.seedasr.sauc.concurrent";
export const RECOGNITION_PROVIDERS: { value: RecognitionProvider; label: string }[] = [
  { value: "seed-asr", label: "豆包 Seed-ASR 2.0（官方）" },
  { value: "doubao", label: "豆包网页登录通道" },
  { value: "openai", label: "自定义兼容接口" },
  { value: "chatgpt", label: "ChatGPT 网页登录通道" },
  { value: "local", label: "本地语音识别" },
];
export function seedCredentialError(config: SeedAsrSettings): string {
  if (config.seedAsrAuthMode === "legacy") {
    if (!config.seedAsrAppId?.trim() || !config.seedAsrAccessToken?.trim()) return "请填写 APP ID 和 Access Token，保存后重试。";
  } else if (!config.seedAsrApiKey?.trim()) return "请填写 Seed-ASR API Key，保存后重试。";
  return "";
}
export function recognitionCredentialError(settings: RecognitionSettings): string {
  if (settings.asrProvider === "seed-asr") return seedCredentialError(settings);
  if (settings.asrProvider === "openai" && (!settings.asrBaseUrl?.trim() || !settings.asrModel?.trim())) return "请先配置语音识别接口地址和模型；需要鉴权的服务还需填写 API Key。";
  return "";
}
type RecognitionSecrets = SeedAsrSettings & { asrApiKey?: string; polishApiKey?: string };
/** Mask all credential snapshots together, before truncation or presentation. */
export function redactRecognitionError(message: string, ...snapshots: RecognitionSecrets[]): string {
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
  const text = alternatives.length ? message.replace(new RegExp(alternatives.join("|"), "g"), () => "[已隐藏]") : message;
  return text.slice(0, 600);
}
