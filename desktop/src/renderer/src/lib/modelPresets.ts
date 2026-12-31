import { normalizeBaseUrl as normalizePresetBaseUrl } from "../../../shared/url";
import type { WorkspaceKey } from "../workspaceCopy";

export type ModelPreset = {
  id: string;
  label: WorkspaceKey;
  url: string;
  models: string[];
  isCustom?: boolean;
};

const custom: ModelPreset = { id: "custom_openai", label: "ui.customOpenai", url: "", models: [], isCustom: true };

export const LLM_PRESETS: ModelPreset[] = [
  { id: "deepseek", label: "ui.deepseek", url: "https://api.deepseek.com/v1", models: ["deepseek-chat", "deepseek-reasoner"] },
  { id: "volcengine_ark", label: "ui.volcengineArk", url: "https://ark.cn-beijing.volces.com/api/v3", models: ["doubao-seed-1-6-250615", "doubao-1-5-pro-32k-250115"] },
  { id: "stepfun", label: "ui.stepfun", url: "https://api.stepfun.com/v1", models: ["step-2-mini", "step-2-16k", "step-1-8k"] },
  { id: "moonshot", label: "ui.moonshot", url: "https://api.moonshot.cn/v1", models: ["kimi-k2-0711-preview", "moonshot-v1-8k", "moonshot-v1-32k"] },
  { id: "aliyun_bailian", label: "ui.aliyunBailian", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", models: ["qwen-plus", "qwen-turbo", "qwen-max"] },
  { id: "zhipu", label: "ui.zhipu", url: "https://open.bigmodel.cn/api/paas/v4", models: ["glm-4-flash", "glm-4-plus", "glm-4-air"] },
  { id: "tencent_hunyuan", label: "ui.tencentHunyuan", url: "https://tokenhub.tencentmaas.com/v1", models: ["hunyuan-turbos-latest", "hunyuan-lite"] },
  { id: "tencent_token_plan", label: "ui.tencentTokenPlan", url: "https://api.lkeap.cloud.tencent.com/plan/v3", models: ["hunyuan-turbos-latest", "deepseek-v3"] },
  { id: "minimax", label: "ui.minimax", url: "https://api.minimax.chat/v1", models: ["MiniMax-M1", "MiniMax-Text-01"] },
  { id: "siliconflow", label: "ui.siliconflow", url: "https://api.siliconflow.cn/v1", models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct", "Qwen/Qwen2.5-7B-Instruct"] },
  { id: "openai", label: "ui.openai", url: "https://api.openai.com/v1", models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"] },
  { id: "openrouter", label: "ui.openrouter", url: "https://openrouter.ai/api/v1", models: ["google/gemini-2.5-flash", "openai/gpt-4o-mini", "deepseek/deepseek-chat-v3-0324"] },
  { id: "groq", label: "ui.groq", url: "https://api.groq.com/openai/v1", models: ["llama-3.3-70b-versatile", "qwen-qwq-32b"] },
  { id: "mistral", label: "ui.mistralAi", url: "https://api.mistral.ai/v1", models: ["mistral-small-latest", "mistral-large-latest"] },
  custom,
];

export const ASR_PRESETS: ModelPreset[] = [
  { id: "openai", label: "ui.openai", url: "https://api.openai.com/v1", models: ["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"] },
  { id: "siliconflow", label: "ui.siliconflow", url: "https://api.siliconflow.cn/v1", models: ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"] },
  { id: "groq", label: "ui.groq", url: "https://api.groq.com/openai/v1", models: ["whisper-large-v3-turbo", "whisper-large-v3"] },
  { id: "fireworks", label: "ui.fireworks", url: "https://api.fireworks.ai/inference/v1", models: ["whisper-v3-turbo", "whisper-v3"] },
  { id: "mistral", label: "ui.mistral", url: "https://api.mistral.ai/v1", models: ["voxtral-mini-latest"] },
  { id: "local_compat", label: "ui.localCompat", url: "http://127.0.0.1:8000/v1", models: ["Systran/faster-whisper-small", "Systran/faster-whisper-medium"] },
  custom,
];

export { normalizePresetBaseUrl };

export function matchPresetByUrl(presets: ModelPreset[], url: string): ModelPreset {
  const normalized = normalizePresetBaseUrl(url);
  return presets.find(preset => preset.url === normalized) ?? custom;
}

export function isModelInPreset(preset: ModelPreset, model: string): boolean {
  return preset.models.includes(model);
}

export function shouldClearApiKeyOnUrlChange(savedUrl: string, savedKey: string, nextUrl: string, draftKey: string): boolean {
  const key = savedKey.trim();
  return !!key && draftKey.trim() === key && normalizePresetBaseUrl(nextUrl) !== normalizePresetBaseUrl(savedUrl);
}
