import log from "electron-log/main.js";
import type { Settings } from "../shared/types";
import { simplifyWhisperOutput } from "../shared/zhNorm";
import type { DoubaoSession } from "./doubao";
import { t } from "./i18n";
import { transcribeViaChatgpt } from "./chatgpt";
import { ensureLocalServer, isFireRedModel, isSherpaModel, streamingModelReady, transcribeSherpa, whisperLanguage } from "./localasr";
import { startStreamingCaptions, streamingWorkerHealthy } from "./streaming-asr";
import { resolveCaptionFallback, shouldUseStreamingCaptions, type FinalOutcome } from "./streaming-policy";
import { asrProbePcm } from "./asr-probe-transport";
import { MODEL_TEST_TIMEOUT_MS, modelEndpoint, modelHeaders, preconnectModel, readModelJson, transcriptionText, withModelDeadline } from "./model-transport";
import { requestStepFunAsr } from "./stepfun-asr";
import { startSeedAsr } from "./seed-asr";
export { httpErrorDetail } from "./model-transport";

const SAMPLE_RATE = 16000;
// 离线流式字幕：每 1s 重解一次已录音频，1s 起步；超过 20s 后改解最后 20s 滑窗，成本恒定、字幕不断供
const PARTIAL_TICK_MS = 250;
const PARTIAL_INTERVAL_MS = 1000;
const PARTIAL_MIN_SAMPLES = SAMPLE_RATE;
const PARTIAL_MAX_SAMPLES = SAMPLE_RATE * 20;
// 云端整句转写的客户端超时：undici 默认 headersTimeout 300s，服务端挂起会卡「处理中」数分钟
const CLOUD_FINISH_TIMEOUT_MS = 60_000;

function transcriptionsUrl(baseUrl: string): string {
  return modelEndpoint(baseUrl, "audio/transcriptions");
}

/** 16k/mono/PCM16 帧封装成 WAV，供整句转写接口使用 */
export function pcmToWav(frames: Int16Array[]): Buffer {
  const dataLen = frames.reduce((sum, f) => sum + f.length * 2, 0);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataLen, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataLen, 40);
  const chunks = frames.map((f) => Buffer.from(f.buffer, f.byteOffset, f.length * 2));
  return Buffer.concat([header, ...chunks]);
}

/** The settings probe and dictation must use the same provider wire format. */
async function requestAsrAudio(settings: Settings, wav: Buffer, filename: string, signal: AbortSignal): Promise<string> {
  const url = transcriptionsUrl(settings.asrBaseUrl);
  const model = settings.asrModel.trim() || "whisper-1";
  if (new URL(url).pathname.endsWith("/audio/asr/sse")) {
    const samples = (wav.length - 44) / 2;
    if (!Number.isInteger(samples) || samples < 0 || wav.readUInt32LE(24) !== SAMPLE_RATE || wav.readUInt32LE(40) !== samples * 2) throw new Error("Invalid ASR audio sample count or format");
    log.info("asr upload", { samples, audioMs: samples / 16, sampleRate: SAMPLE_RATE, channels: 1, bits: 16, bytes: wav.length });
    return requestStepFunAsr({ url, apiKey: settings.asrApiKey, model, wav, language: settings.language, signal, onDiagnostic: stats => log.info("asr final event", stats) });
  }
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), filename);
  form.append("model", model);
  // OpenAI expects an ISO language code; omit automatic detection.
  if (settings.language && settings.language !== "auto") form.append("language", settings.language);
  const response = await fetch(url, { method: "POST", headers: modelHeaders(settings.asrApiKey), body: form, signal });
  return transcriptionText(await readModelJson(response));
}

interface TranscriptionResponse {
  text?: string;
}

/** 等一个不接受 signal 的 Promise，但 signal 中止时立即放弃等待（原 Promise 照常跑完，结果丢弃） */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Settings capability test: send authored speech to the configured audio/model endpoint.
 * This validates inference + response shape, not speech quality or end-to-end latency. */
export async function testAsr(settings: Settings): Promise<{ ok: boolean; detail: string }> {
  if (settings.asrProvider === "seed-asr") {
    try {
      const text = await withModelDeadline(30_000, undefined, async signal => {
        const session = startSeedAsr({
          apiKey: settings.seedAsrAuthMode === "api-key" ? settings.seedAsrApiKey : "",
          appId: settings.seedAsrAuthMode === "legacy" ? settings.seedAsrAppId : "",
          accessToken: settings.seedAsrAuthMode === "legacy" ? settings.seedAsrAccessToken : "",
          resourceId: settings.seedAsrResourceId, itn: settings.itn, signal,
        });
        let closed = false;
        const stop = (): void => { if (!closed) { closed = true; session.cancel(); } };
        signal.addEventListener("abort", stop, { once: true });
        try { session.pushPcm(asrProbePcm()); return await session.finish(); }
        finally { signal.removeEventListener("abort", stop); stop(); }
      });
      return /[\p{L}\p{N}]/u.test(text) ? { ok: true, detail: "Seed-ASR 2.0 · 合成语音识别成功" } : { ok: false, detail: "模型未返回有效文字，请检查语音识别资源是否开通。" };
    } catch (error) { return { ok: false, detail: error instanceof Error ? error.message : "Seed-ASR 连接测试失败。" }; }
  }
  if (!settings.asrBaseUrl.trim()) return { ok: false, detail: "Base URL" };
  try { transcriptionsUrl(settings.asrBaseUrl); }
  catch { return { ok: false, detail: t("error.badUrl") }; }
  try {
    const wav = pcmToWav([asrProbePcm()]);
    const text = await withModelDeadline(MODEL_TEST_TIMEOUT_MS, undefined, (signal) =>
      requestAsrAudio(settings, wav, "connection-test.wav", signal));
    if (!text) return { ok: false, detail: "Audio model returned an empty transcription for the speech probe" };
    return { ok: true, detail: (settings.asrModel.trim() || "whisper-1") + " · audio → text" };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Advance DNS/TCP/TLS work into recording; reuse is owned by native fetch's shared pool. */
export function preconnectAsr(settings: Settings): void {
  preconnectModel(settings.asrBaseUrl);
}

/**
 * Buffered cloud transcription: supports OpenAI multipart and StepFun JSON/SSE.
 * The chunking wrapper can submit completed pause segments while recording.
 */
export function startOpenAiAsrSession(settings: Settings): DoubaoSession {
  const frames: Int16Array[] = [];
  let cancelled = false;
  let finished = false;
  let pending: Promise<string> | null = null;
  const controller = new AbortController();

  return {
    pushPcm(frame: Int16Array): void {
      if (!cancelled && !finished && frame.length) frames.push(new Int16Array(frame));
    },
    cancel(): void {
      cancelled = true;
      frames.length = 0;
      controller.abort();
    },
    finish(): Promise<string> {
      if (cancelled) return Promise.resolve("");
      if (pending) return pending;
      finished = true;
      if (!frames.length) return Promise.resolve("");
      const wav = pcmToWav(frames);
      frames.length = 0;
      pending = withModelDeadline(CLOUD_FINISH_TIMEOUT_MS, controller.signal, (signal) =>
        requestAsrAudio(settings, wav, "speech.wav", signal)
      ).then((text) => cancelled ? "" : text).catch((error) => {
        if (cancelled) return "";
        if (error instanceof Error && error.name === "TimeoutError") throw new Error(t("error.asrTimeout"));
        throw error;
      });
      return pending;
    },
  };
}

/**
 * ChatGPT 网页转写：复用本机已有的 ChatGPT 登录态调用它自带的语音输入接口，
 * 免密钥、免额度配置；整句识别，无流式 partial。
 */
export function startChatgptAsrSession(settings: Settings): DoubaoSession {
  const frames: Int16Array[] = [];
  const controller = new AbortController();
  let cancelled = false;
  let finished = false;
  let pending: Promise<string> | null = null;

  return {
    pushPcm(frame: Int16Array): void {
      if (!cancelled && !finished) frames.push(new Int16Array(frame));
    },
    cancel(): void {
      cancelled = true;
      frames.length = 0;
      controller.abort();
    },
    finish(): Promise<string> {
      if (cancelled) return Promise.resolve("");
      if (pending) return pending;
      finished = true;
      if (frames.length === 0) return Promise.resolve("");
      const wav = pcmToWav(frames);
      frames.length = 0;
      pending = transcribeViaChatgpt(wav, settings.language === "auto" ? "" : (settings.language ?? ""), controller.signal)
        .then(text => cancelled ? "" : text).catch(error => {
          if (cancelled) return "";
          throw error;
        });
      return pending;
    },
  };
}

/** PCM16 帧拼成 sherpa-onnx 要的 [-1,1] 浮点采样 */
function pcmToFloat32(frames: Int16Array[]): Float32Array {
  const total = frames.reduce((sum, f) => sum + f.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) out[offset + i] = (frame[i] ?? 0) / 32768;
    offset += frame.length;
  }
  return out;
}

/**
 * 内置离线识别：SenseVoice 走进程内 sherpa-onnx，whisper 模型懒启动本地
 * whisper-server 并 POST /inference。两者都不联网、不需密钥，整句识别。
 */
export function startLocalAsrSession(
  settings: Settings,
  onPartial?: (text: string) => void,
): DoubaoSession {
  const frames: Int16Array[] = [];
  let cancelled = false;
  // whisper 路径：取消时中断对 server 就绪的等待与推理请求，不让 Esc 后还卡在「识别中」直到服务超时
  const finishAbort = new AbortController();
  const model = settings.localModel || "base-q5_1";

  // 抢跑：录音一开始就把本地 server 拉起来，松手时通常已就绪
  if (!isSherpaModel(model)) ensureLocalServer(model).catch(() => undefined);

  // 真流式草稿字幕（two-pass 的「看」半边）：开关开且流式模型就绪时，帧增量喂给独立的
  // 流式 worker 逐字上屏，与终稿模型类型无关（FireRed 终稿也因此有草稿字幕）。
  // 任何流式侧故障只降级不报错；开关/模型状态在 session 中途变化不热切换，下一 session 生效
  const streaming = shouldUseStreamingCaptions({
    enabled: settings.streamingCaptions === true,
    modelReady: streamingModelReady(),
    workerHealthy: streamingWorkerHealthy(),
    hasPartialSink: !!onPartial,
  })
    ? startStreamingCaptions(onPartial!)
    : null;

  // 流式字幕的浮点音频增量维护：帧到达时转换一次，预览 tick 只拼装尾部滑窗。
  // 此前每个 tick 都对整段录音重新 pcmToFloat32，转换量随录音时长线性增长（长句
  // 时主进程每秒白转数 MB 采样）；最终整句识别仍由 finish() 用完整 frames 转换
  // FireRedASR 不出（滑窗）实时字幕：RTF 约 0.3，20s 滑窗单次重解要 6s，字幕会冻结；且预览
  // 与最终识别共用 worker 串行队列，在飞的预览会顶住松手后的最终解码，得不偿失
  const wantPartials = !!onPartial && isSherpaModel(model) && !isFireRedModel(model) && !streaming;
  const floatChunks: Float32Array[] = [];
  let floatSamples = 0;
  const appendFloatChunk = (frame: Int16Array): void => {
    const f = new Float32Array(frame.length);
    for (let i = 0; i < frame.length; i++) f[i] = frame[i]! / 32768;
    floatChunks.push(f);
    floatSamples += f.length;
    // 头部超出滑窗需要的部分整块丢弃，保留量不随录音时长增长
    while (floatChunks.length > 1 && floatSamples - floatChunks[0]!.length >= PARTIAL_MAX_SAMPLES) {
      floatSamples -= floatChunks.shift()!.length;
    }
  };
  let timer: NodeJS.Timeout | null = null;
  if (wantPartials) {
    let inFlight = false;
    let nextAt = 0;
    timer = setInterval(() => {
      if (inFlight || floatSamples < PARTIAL_MIN_SAMPLES) return;
      if (Date.now() < nextAt) return;
      inFlight = true;
      const started = Date.now();
      // 独立 buffer 拼出尾部滑窗：worker postMessage 结构化克隆不牵出整段录音
      const window = new Float32Array(Math.min(floatSamples, PARTIAL_MAX_SAMPLES));
      let off = window.length;
      for (let i = floatChunks.length - 1; i >= 0 && off > 0; i--) {
        const chunk = floatChunks[i]!;
        const take = Math.min(chunk.length, off);
        window.set(chunk.subarray(chunk.length - take), off - take);
        off -= take;
      }
      void transcribeSherpa(model, window, SAMPLE_RATE, settings.language || "auto")
        .then((text) => {
          // 解码在 worker 里，但仍串行；按上次耗时拉开间隔，别让预览霸占识别线程
          nextAt = Date.now() + Math.max(PARTIAL_INTERVAL_MS, (Date.now() - started) * 2);
          if (text && !cancelled) onPartial(text);
        })
        .catch(() => {
          /* 预览失败无所谓，最终识别会给出真正的报错 */
          nextAt = Date.now() + PARTIAL_INTERVAL_MS * 5;
        })
        .finally(() => {
          inFlight = false;
        });
    }, PARTIAL_TICK_MS);
  }
  const stopTimer = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  return {
    pushPcm(frame: Int16Array): void {
      if (cancelled) return;
      frames.push(frame);
      if (streaming) streaming.push(frame);
      if (wantPartials) appendFloatChunk(frame);
    },
    cancel(): void {
      cancelled = true;
      stopTimer();
      streaming?.discard();
      frames.length = 0;
      floatChunks.length = 0;
      floatSamples = 0;
      finishAbort.abort();
    },
    async finish(): Promise<string> {
      stopTimer();
      // 流式收尾与终稿解码并行：finish() 先发（毫秒级收尾+2s 超时兜底），
      // 终稿照常跑完整质量管线；只有终稿失败且草稿非空时草稿才顶上落字
      const streamingFinal = streaming ? streaming.finish() : Promise.resolve(null);
      if (cancelled || frames.length === 0) {
        streaming?.discard();
        await streamingFinal;
        return "";
      }
      // 终稿路径原样搬运（sherpa 整句 / whisper-server），只在外面包一层兜底判定
      const runFinal = async (): Promise<string> => {
        if (isSherpaModel(model)) {
          // sherpa 系直接出最终文本，不再过繁→简以免误伤专名
          return transcribeSherpa(model, pcmToFloat32(frames), SAMPLE_RATE, settings.language || "auto");
        }
        const url = await abortable(ensureLocalServer(model), finishAbort.signal);
        const wav = pcmToWav(frames);
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav");
        form.append("response_format", "json");
        if (settings.language && settings.language !== "auto") form.append("language", whisperLanguage(settings.language));
        const res = await fetch(url, { method: "POST", body: form, signal: finishAbort.signal });
        if (!res.ok) {
          const body = (await res.text()).slice(0, 160);
          throw new Error(`Local ASR HTTP ${res.status} ${body}`);
        }
        const data = (await res.json()) as TranscriptionResponse;
        return finalizeWhisperText((data.text ?? "").trim(), settings);
      };
      const outcome: FinalOutcome = await runFinal().then(
        (text): FinalOutcome => ({ ok: true, text }),
        (error): FinalOutcome => ({ ok: false, error }),
      );
      if (outcome.ok) {
        // 终稿成功即落字，不等流式收尾（正常毫秒级，但流式侧卡住时不该反过来拖住落字）；
        // 草稿只作异步一致性日志
        if (streaming) {
          void streamingFinal.then((d) => {
            if (d) log.debug(`streaming draft consistent check: ${d.slice(0, 60)}`);
          });
        }
        return outcome.text;
      }
      const draft = await streamingFinal;
      const resolved = resolveCaptionFallback(outcome, draft);
      if (resolved.ok) {
        log.warn("final ASR failed, landing streaming draft instead", outcome.error);
        return resolved.text;
      }
      throw resolved.error;
    },
  };
}

/**
 * whisper 中文常出繁体；仅本地通道落字前做繁→简（云端通道本就输出简体，不套以免误伤专名）。
 * 真改了字时记 debug 日志（只记计数不记原文），线上“日文被改成简体”一类回归才可追溯。
 */
export function finalizeWhisperText(text: string, settings: Settings): string {
  const out = simplifyWhisperOutput(text, settings.language, settings.localSimplified !== false);
  if (out !== text) {
    let changed = 0;
    for (let i = 0; i < text.length; i++) if (text[i] !== out[i]) changed++;
    log.debug(`whisper t2cn applied (language=${settings.language || "auto"}): ${changed}/${text.length} chars changed`);
  }
  return out;
}
