import type { Settings } from "./types";

export const SEED_ASR_RESOURCES = ["volc.seedasr.sauc.duration", "volc.seedasr.sauc.concurrent"] as const;
export const ASR_PROVIDERS = ["doubao", "seed-asr", "openai", "chatgpt", "local"] as const;

export function seedAsrConfigured(settings: Settings): boolean {
  return SEED_ASR_RESOURCES.includes(settings.seedAsrResourceId as typeof SEED_ASR_RESOURCES[number]) &&
    (settings.seedAsrAuthMode === "legacy" ? Boolean(settings.seedAsrAppId?.trim() && settings.seedAsrAccessToken?.trim()) : settings.seedAsrAuthMode === "api-key" && Boolean(settings.seedAsrApiKey?.trim()));
}

export function recognitionModel(settings: Settings): string {
  switch (settings.asrProvider) {
    case "seed-asr": return "Seed-ASR 2.0";
    case "openai": return settings.asrModel;
    case "local": return settings.localModel;
    case "chatgpt": return "ChatGPT";
    default: return "豆包网页";
  }
}

export function validateAsrSettingsPatch(patch: Partial<Settings>): void {
  if (patch.quietFixedGainDb !== undefined && (typeof patch.quietFixedGainDb !== "number" || !Number.isFinite(patch.quietFixedGainDb) || patch.quietFixedGainDb < 0 || patch.quietFixedGainDb > 30)) throw new Error("Desktop fixed gain must be between 0 and 30 dB.");
  if (patch.quietProcessing !== undefined && !["raw", "gain", "highpass", "highpass-gain", "highpass-fixed", "adaptive"].includes(patch.quietProcessing)) throw new Error("请选择有效的桌面音频处理方式。");
  if (patch.asrProvider !== undefined && !ASR_PROVIDERS.includes(patch.asrProvider)) throw new Error("请选择有效的语音识别服务。");
  if (patch.seedAsrAuthMode !== undefined && !["api-key", "legacy"].includes(patch.seedAsrAuthMode)) throw new Error("请选择有效的豆包鉴权方式。");
  if (patch.seedAsrResourceId !== undefined && !SEED_ASR_RESOURCES.includes(patch.seedAsrResourceId as typeof SEED_ASR_RESOURCES[number])) throw new Error("请选择已开通的 Seed-ASR 2.0 资源。");
  for (const key of ["seedAsrApiKey", "seedAsrAppId", "seedAsrAccessToken"] as const) {
    if (key in patch && (typeof patch[key] !== "string" || patch[key]!.length > 8192 || /[\r\n]/.test(patch[key]!))) throw new Error("豆包凭证格式不正确，请检查粘贴内容。");
  }
}
