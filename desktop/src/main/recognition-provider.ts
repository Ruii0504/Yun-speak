import type { Settings } from "../shared/types";
import { startChatgptAsrSession, startLocalAsrSession, startOpenAiAsrSession } from "./asr";
import { startChunkedOpenAiSession } from "./chunked-asr";
import { startDoubaoSession, type DoubaoSession } from "./doubao";
import { startSeedAsr } from "./seed-asr";

/** Route every recording to the configured provider. Audio processing is owned by the caller. */
export async function startConfiguredAsr(settings: Settings, onPartial?: (text: string) => void, streaming = true, signal?: AbortSignal): Promise<DoubaoSession> {
  switch (settings.asrProvider) {
    case "seed-asr":
      return startSeedAsr({
        apiKey: settings.seedAsrAuthMode === "legacy" ? "" : settings.seedAsrApiKey,
        appId: settings.seedAsrAuthMode === "legacy" ? settings.seedAsrAppId : "",
        accessToken: settings.seedAsrAuthMode === "legacy" ? settings.seedAsrAccessToken : "",
        resourceId: settings.seedAsrResourceId,
        language: settings.language, itn: settings.itn, hotwords: settings.hotwords, onPartial, signal,
      });
    case "openai": return streaming && !settings.quietMode ? startChunkedOpenAiSession(settings, onPartial) : startOpenAiAsrSession(settings);
    case "chatgpt": return startChatgptAsrSession(settings);
    case "local": return startLocalAsrSession(settings, onPartial);
    case "doubao": return startDoubaoSession(settings.language, onPartial ?? (() => undefined));
    default: throw new Error("语音识别服务配置无效，请重新选择。");
  }
}
