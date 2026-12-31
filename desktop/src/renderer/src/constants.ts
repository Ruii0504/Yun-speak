import type { WorkspaceKey } from "./workspaceCopy";

const ASR_PRESETS: Array<{ id: string; label?: string; labelKey?: WorkspaceKey; baseUrl: string; model: string }> = [
  { id: "openai", label: "OpenAI Whisper", baseUrl: "https://api.openai.com/v1", model: "whisper-1" },
  {
    id: "siliconflow",
    labelKey: "ui.presetSilicon",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "FunAudioLLM/SenseVoiceSmall",
  },
  { id: "groq", labelKey: "ui.presetGroq", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" },
  { id: "fireworks", label: "Fireworks", baseUrl: "https://api.fireworks.ai/inference/v1", model: "whisper-v3-turbo" },
  { id: "mistral", label: "Mistral Voxtral", baseUrl: "https://api.mistral.ai/v1", model: "voxtral-mini-latest" },
  {
    id: "bailian",
    labelKey: "ui.presetQwenAsr",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen3-asr-flash",
  },
  { id: "local", labelKey: "ui.presetWhisper", baseUrl: "http://127.0.0.1:8000/v1", model: "Systran/faster-whisper-small" },
];

const MODEL_PRESETS: Array<{ id: string; label?: string; labelKey?: WorkspaceKey; baseUrl: string; model: string }> = [
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "zhipu", labelKey: "ui.presetGlm", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
  {
    id: "siliconflow",
    labelKey: "ui.presetSilicon",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-7B-Instruct",
  },
  {
    id: "openrouter",
    labelKey: "ui.presetOpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "meta-llama/llama-3.3-70b-instruct:free",
  },
  { id: "kimi", label: "Kimi (Moonshot)", baseUrl: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  { id: "qwen", labelKey: "ui.presetQwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "ollama", labelKey: "ui.presetOllama", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
];

const MAX_HOTWORDS = 300;
const MAX_HOTWORD_LEN = 20;
export { ASR_PRESETS, MODEL_PRESETS, MAX_HOTWORDS, MAX_HOTWORD_LEN };
