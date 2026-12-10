import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { app, BrowserWindow, clipboard, globalShortcut } from "electron";
import { blockEscape, unblockEscape } from "./escblock";
import log from "electron-log/main.js";
import type { DictationTiming } from "../shared/dictation-timing";
import type { CaptureDiagnostics, HistoryItem, PhoneCaptureSettings, RecordState, StatusPayload } from "../shared/types";
import { foregroundPid, foregroundWindowKey, hasPasteTarget, isTerminalForeground } from "./activeapp";
import {
  pcmToWav,
  preconnectAsr,
} from "./asr";
import { startConfiguredAsr } from "./recognition-provider";
import { recognitionModel, seedAsrConfigured } from "../shared/asr-config";
import type { PhoneCaptureEvidence } from "./phone-capture-tap";
import type { DiagnosisCaptureInput, DiagnosisRecord, DiagnosisSettings } from "../shared/recognition-diagnostics";
import { warmChatgpt } from "./chatgpt";
import { ensureBridge, hasAppKey, type DoubaoSession } from "./doubao";
import { correctHotwords } from "./hotwords";
import { isSherpaModel, isSherpaModelLoading, localModelStatus, onSherpaModelLoaded, prewarmSherpa } from "./localasr";
import { t } from "./i18n";
import { muteForRecording, unmuteAfterRecording } from "./mute";
import { copySelection, pasteText } from "./paste";
import { deformatForTerminal, polishText, preconnectPolish, rewriteSelection, usesLlmPolish } from "./polish";
import {
  AudioLevelMeter, hasTranscript, quietFailure, quietWaitBudgetMs, QuietRecognitionError,
  renderQuietAudio, resolvePhoneQuietProfile, startQuietSession, streamsQuietAudio,
  DEFAULT_DESKTOP_QUIET_PROCESSING, DESKTOP_QUIET_FIXED_GAIN_DB,
  type PhoneQuietProfile, type QuietProcessing, type QuietProcessingMode,
} from "./quiet-audio";
import { withModelDeadline } from "./model-transport";
import { addHistory, addHistoryWithStats, addStats, getHistory, getSettings, setSettings, updateHistoryItem } from "./store";
import { watchPastedText, type Diff } from "./watchedit";

/** 握手期先开麦并缓冲音频（200ms/帧，封顶约 30s），连上再补发，冷启动第一句才不丢字 */
const MAX_BUFFERED_FRAMES = 150;
const WARM_UP_COOLDOWN_MS = 5000;
// 按住说话模式：上一句落字后短间隔内的下一句视为同一段落，拉丁字母/数字开头时补句间空格
const HOLD_GLUE_WINDOW_MS = 15000;
// 识别失败后音频保留在内存里，限时内再按一次热键可直接重试，不用重新录
const RETRY_WINDOW_MS = 60000;
const RETRY_MAX_SAMPLES = 25 * 1024 * 1024; // 50 MiB PCM16; count samples, not variable-size packets.
let nextCaptureToken = 0;
function legacyPhoneProcessing(mode?: QuietProcessingMode): QuietProcessing {
  return !mode || mode === "highpass-fixed" ? "highpass-gain" : mode;
}
function captureProcessing(mode: QuietProcessingMode | undefined, remote: boolean): QuietProcessingMode {
  return remote ? legacyPhoneProcessing(mode) : mode ?? DEFAULT_DESKTOP_QUIET_PROCESSING;
}
// Failed WAVs stay raw; preserve the phone DSP selection alongside them for later retries.
type FailedHistoryItem = HistoryItem & { phoneQuietProfile?: PhoneQuietProfile };
// 失败会话的音频同时落盘（仅本机），从历史页可随时重试；滚动保留最近 20 段，额外受 7 天 / 50MB 上限约束
const FAILED_AUDIO_MAX = 20;
const FAILED_AUDIO_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const FAILED_AUDIO_MAX_BYTES = 50 * 1024 * 1024;

/** 网络层原始错误串（fetch failed/ECONNREFUSED 等）对用户无意义，映射成可行动的人话 */
function humanizeAsrError(message: string): string {
  // 原生模块加载失败：安装/绿色版解包文件损坏（如解包目录被占用后残缺），提示重启自修复
  if (/Cannot find module|The specified module could not be found|ERR_DLOPEN_FAILED/i.test(message)) {
    return t("error.asrRuntimeDamaged");
  }
  return /fetch failed|ENOTFOUND|ETIMEDOUT|ECONN|EAI_AGAIN|EPIPE|socket hang up|network error/i.test(message)
    ? t("error.asrNetwork")
    : message;
}

/** Snapshot every configured provider's credentials, including inactive polish/ASR channels. */
function asrErrorSecrets(settings: ReturnType<typeof getSettings>): string[] {
  return [settings.asrApiKey, settings.seedAsrApiKey, settings.seedAsrAppId,
    settings.seedAsrAccessToken, settings.polishApiKey, settings.doubaoAppKey]
    .filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
}

/** Error messages are untrusted server input. Never serialize errors, causes or request objects. */
function safeAsrError(error: unknown, secrets: string[]): string {
  const parts: string[] = [];
  let current = error;
  // Keep transport causes useful (e.g. fetch failed -> ECONNREFUSED), with a fixed depth.
  for (let depth = 0; depth < 3 && current != null; depth++) {
    if (typeof current === "string") { parts.push(current); break; }
    if (!(current instanceof Error)) break;
    parts.push(current.message);
    current = current.cause;
  }
  let detail = parts.join(" · ");
  // Discard structured responses and echoed user data in their entirety, before truncation.
  detail = detail.replace(/[\[{][\s\S]*$/, "[内容已隐藏]");
  detail = detail.replace(/(?:\b(?:request(?:[ _-]?(?:body|payload|headers))?|response(?:[ _-]?body)?|payload|body|headers?|audio(?:[ _-]?data)?|pcm|samples|frames|transcript|text|utterances?|messages|prompt|content|hotwords)|录音|转写|请求体|请求内容)\s*["']?\s*[:=][\s\S]*$/i, "[内容已隐藏]");
  // Replace literal, trimmed, JSON-escaped and URL-escaped credentials before clipping them.
  const variants = secrets.flatMap(secret => [secret, secret.trim()]).flatMap(secret => {
    const values = [secret, JSON.stringify(secret).slice(1, -1),
      secret.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim()];
    // Malformed UTF-16 in settings must never break the failure handler itself.
    try {
      const encoded = encodeURIComponent(secret);
      values.push(encoded, encoded.replace(/%[0-9A-F]{2}/g, value => value.toLowerCase()));
    } catch { /* Literal and JSON-escaped redaction still apply. */ }
    return values;
  }).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const secret of variants) detail = detail.split(secret).join("[凭据已隐藏]");
  detail = detail
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;"'<>]+/gi, "[凭据已隐藏]")
    .replace(/\b(?:[\w-]*(?:api[ _-]?key|access[ _-]?token|app[ _-]?key)|token|secret|password|authorization|cookie)\s*["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;）)]+)/gi, "[凭据已隐藏]")
    .replace(/\b(?:https?|wss?):\/\/[^\s<>"')）]+/gi, "[地址已隐藏]")
    .replace(/\bdata:[^\s,]*;base64,[^\s"'<>]+/gi, "[音频已隐藏]")
    .replace(/[A-Za-z0-9+/_=-]{128,}/g, "[内容已隐藏]")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
  return detail.length > 600 ? detail.slice(0, 599) + "…" : detail;
}

/**
 * 前台是自家窗口时，Win32 焦点探测不可靠（Chromium 的 hwndFocus 恒为顶层 HWND），
 * 改为直接问渲染进程 document.activeElement 是否可输入控件。前台非本进程时不干预。
 */
async function selfWindowPasteable(): Promise<boolean> {
  if (process.platform === "darwin" || foregroundPid() !== process.pid) return true;
  const win = BrowserWindow.getFocusedWindow();
  if (!win) return false;
  try {
    return await win.webContents.executeJavaScript(
      "(() => { const e = document.activeElement; " +
        "return !!e && (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.isContentEditable); })()",
    );
  } catch {
    return true;
  }
}

function failedAudioDir(): string {
  return join(app.getPath("userData"), "failed-audio");
}

/** 保留策略：最多 20 段、最长 7 天、总大小不超 50MB，超出从最旧开始删 */
async function pruneFailedAudio(): Promise<void> {
  const dir = failedAudioDir();
  const all = await Promise.all(
    (await readdir(dir))
      .filter((f) => f.endsWith(".wav"))
      .map(async (f) => {
        const st = await stat(join(dir, f));
        return { f, at: st.mtimeMs, size: st.size };
      }),
  );
  all.sort((a, b) => b.at - a.at);
  const now = Date.now();
  let bytes = 0;
  const dropped: string[] = [];
  all.forEach((item, i) => {
    if (i >= FAILED_AUDIO_MAX || now - item.at > FAILED_AUDIO_MAX_AGE_MS || bytes + item.size > FAILED_AUDIO_MAX_BYTES) {
      dropped.push(join(dir, item.f));
    } else {
      bytes += item.size;
    }
  });
  await Promise.all(dropped.map((p) => rm(p, { force: true })));
}

/** 清空历史时一并删掉落盘的失败录音 */
export function clearFailedAudio(): void {
  rmSync(failedAudioDir(), { recursive: true, force: true });
}

// finalize/重试路径上的落盘读盘都走 fs/promises：同步写 60s WAV、同步读 50MB 音频会卡住
// 主进程的事件循环，热键应答、PCM 管道与托盘交互跟着一起停
async function saveFailedAudio(id: string, frames: Int16Array[]): Promise<string | undefined> {
  if (!getSettings().keepFailedAudio) return undefined;
  try {
    await mkdir(failedAudioDir(), { recursive: true });
    const file = join(failedAudioDir(), `${id}.wav`);
    await writeFile(file, pcmToWav(frames));
    await pruneFailedAudio();
    return file;
  } catch (error) {
    log.warn("saveFailedAudio failed", error);
    return undefined;
  }
}

async function wavToFrames(file: string): Promise<Int16Array[]> {
  const buf = await readFile(file);
  const data = buf.subarray(44);
  // 拷贝一份保证 2 字节对齐（Buffer 池的 byteOffset 可能是奇数）
  const copy = new Uint8Array(data.length - (data.length % 2));
  copy.set(data.subarray(0, copy.length));
  return [new Int16Array(copy.buffer, 0, copy.length / 2)];
}

export interface DictationDeps {
  recorder: () => BrowserWindow | null;
  discardDiagnosis?: (id: string) => Promise<void>;
  saveDiagnosis?: (value: DiagnosisCaptureInput) => Promise<DiagnosisRecord>;
  onDiagnosisConsentChanged?: () => void;
  drainRecorder?: (captureToken?: number) => Promise<void>;
  broadcast: (payload: StatusPayload) => void;
  showToast: (
    title: string,
    body: string,
    action?: { label: string; run: () => void },
    durationMs?: number,
  ) => void;
  /** 主进程直改了 settings/历史后推给渲染层，让词典/历史页立即刷新 */
  pushSettings: () => void;
  /** 打开设置页并定位 tab：润色模型在 "model"，ASR/语音识别配置在 "voice" */
  openModelSettings: (tab?: "model" | "voice") => void;
}

export class Dictation {
  private diagnosisArmed = false;
  private diagnosisRawOptIn = false;
  private diagnosisCapture: { settings: DiagnosisSettings; cancelled: boolean; phone?: PhoneCaptureEvidence } | null = null;
  private diagnosisTimer: ReturnType<typeof setTimeout> | null = null;
  private diagnosisRecognizing = false;
  private diagnosisAbort: AbortController | null = null;
  private state: RecordState = "idle";
  private message = "";
  private partial = "";
  private session: DoubaoSession | null = null;
  /** 转写阶段（finish 进行中）的会话：Esc 取消时由此中断上传/丢弃结果 */
  private finishing: DoubaoSession | null = null;
  private finishCancelled = false;
  /** 润色/落字阶段被 Esc 取消：识别结果已定无法中断，粘贴前检查此旗标丢弃结果 */
  private pasteCancelled = false;
  /** 上一句已落字后才按的 Esc 只作废了排队句：finalize 收尾时仍要给可见反馈 */
  private queueDropped = false;
  private buffered: Int16Array[] = [];
  private busy = false;
  private pendingEnd: "stop" | "cancel" | null = null;
  /**
   * 上一句还在转写/落字时用户又按下了热键：排队而不是静默丢弃。
   * 排队期间麦克风已开，到达的帧暂存 pendingFrames，上一句收尾后立即开新会话补喂；
   * 若排队期间就松手（released），新会话建立后直接收尾转写
   */
  private pendingStart: { remote: boolean; quietMode: boolean; captureToken: number; released: boolean; releasedAt: number; releasedMono?: number; processing: QuietProcessingMode; fallbackProcessing: QuietProcessingMode; phoneQuietProfile?: PhoneQuietProfile; at: number; targetWindow: string | null } | null = null;
  private pendingFrames: Int16Array[] = [];
  private queuedDrain: Promise<void> | null = null;
  private startedAt = 0;
  private lastWarmUp = 0;
  private muted = false;
  /** 本次录音的音频来自手机麦克风（remotemic 推流）：历史条目标记来源 */
  private remoteSource = false;
  /** 转写/落字进行中，新的按住录音可排队。 */
  private finalizing = false;
  /** Only the owning finalize may consume shared completion state. */
  private closingSession: symbol | null = null;
  private targetWindow: string | null = null;
  private polishAbort: AbortController | null = null;
  /** hold 模式上一次落字时间，用于短间隔连续口述的句间空格 */
  private lastHoldPasteAt = 0;
  /** hold 模式上一次落字的前台窗口标识：切窗后新位置应顶格，不补句间空格 */
  private lastHoldPasteWin: string | null = null;
  private levels = new AudioLevelMeter();
  private quietMode = false;
  private quietProcessing: QuietProcessingMode = DEFAULT_DESKTOP_QUIET_PROCESSING;
  private phoneQuietProfile?: PhoneQuietProfile;
  private quietFallbackProcessing: QuietProcessingMode = "raw";
  private releasedAt = 0;
  private stoppedMono: number | null = null;
  private timing: Partial<DictationTiming> = {};

  private timingSnapshot(outcome: DictationTiming["outcome"]): DictationTiming {
    return {
      source: this.retryingAudio ? "retry" : this.remoteSource ? "phone" : "desktop",
      provider: this.activeProvider,
      quietMode: this.quietMode,
      processing: this.quietMode ? this.phoneQuietProfile?.processing ?? this.quietProcessing : "raw",
      mode: this.activeProvider === "seed-asr" || this.activeProvider === "doubao"
        || (this.activeProvider === "openai" && !this.quietMode) ? "streaming" : "buffered",
      recognitionMs: 0,
      ...this.timing,
      totalAfterStopMs: this.stoppedMono === null ? 0 : Math.max(0, Math.round(performance.now() - this.stoppedMono)),
      outcome,
    };
  }

  /** 改写模式：按下改写键时抓到的选区文字，本次口述当作改写指令 */
  private rewriteTarget: string | null = null;
  /** 改写模式：按下改写键时的前台窗口，粘贴前复核焦点未切走 */
  private rewriteWin: string | null = null;
  /** 改写请求进行中（polishing 阶段）：Esc 取消由此中断 LLM 请求 */
  private rewriteAbort: AbortController | null = null;
  /** 整个改写会话期间（录音→转写→改写→落字）为 true，回到空闲/出错时清零；供悬浮条标识模式 */
  private rewriting = false;
  private allFrames: Int16Array[] = [];
  private cachedSamples = 0;
  private cacheComplete = true;
  private captureToken = 0;
  private captures = new Map<number, CaptureDiagnostics>();
  private deadlineAt = 0;
  private activeProvider = "";
  private failureSecrets: string[] = [];
  private retryingAudio = false;
  private recent: { id: string; frames: Int16Array[]; expiresAt: number; phoneQuietProfile?: PhoneQuietProfile } | null = null;
  private recentTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFailed: {
    frames: Int16Array[];
    durationMs: number;
    maxPeak: number;
    quietMode: boolean;
    processing: QuietProcessingMode;
    phoneQuietProfile?: PhoneQuietProfile;
    at: number;
    historyId?: string;
  } | null = null;
  private failedTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private deps: DictationDeps) {
    // 冷加载完成时转写仍在进行：悬浮条从「加载模型」切回「转写中」
    onSherpaModelLoaded(() => {
      if (this.state === "transcribing") this.deps.broadcast(this.status());
    });
  }

  status(): StatusPayload {
    const settings = getSettings();
    return {
      state: this.state,
      captureSource: this.remoteSource ? "phone" : "desktop",
      message: this.message,
      partial: this.partial,
      loadingModel:
        (this.state === "transcribing" &&
          settings.asrProvider === "local" &&
          isSherpaModel(settings.localModel) &&
          isSherpaModelLoading()) ||
        undefined,
      rewrite: this.rewriting || undefined,
      hotkeyHold: settings.hotkeyHold,
      quietMode: this.quietMode,
      retryableRecording: this.recent ? { id: this.recent.id, expiresAt: this.recent.expiresAt } : undefined,
    };
  }

  /** Drop transient audio on the next recording, expiry, history deletion or clear. */
  forgetRecordings(ids?: string[]): void {
    if (!ids || (this.recent && ids.includes(this.recent.id))) {
      if (this.recentTimer) clearTimeout(this.recentTimer);
      this.recentTimer = null; this.recent = null;
    }
    if (!ids || (this.lastFailed?.historyId && ids.includes(this.lastFailed.historyId))) {
      if (this.failedTimer) clearTimeout(this.failedTimer);
      this.failedTimer = null; this.lastFailed = null;
    }
    this.deps.broadcast(this.status());
  }

  /** Phone recordings share the same capture diagnostics and complete-audio checks as the desktop mic. */
  remoteCaptureStarted(value: Omit<CaptureDiagnostics, "captureToken" | "samples" | "frames">, optimizedPhone = this.phoneQuietProfile?.comparisonPreset === "optimized"): void {
    if (!this.remoteSource || !this.busy) return;
    // The phone protocol already validates that its Worklet sends 16 kHz PCM.
    // Only optimized LAN captures allow non-16 kHz pre-resample AudioContext telemetry.
    this.recordCaptureMetadata({ ...value, kind: "start", captureToken: this.captureToken },
      optimizedPhone);
  }
  remoteCapturePcm(frame: Int16Array, sequence: number): void {
    if (this.remoteSource && this.busy && !this.finalizing) this.capturePcm(frame, this.captureToken, sequence);
  }
  remoteCaptureDrained(samples: number, firstFrameMs?: number, timing?: { phoneDrainMs?: number; phoneDeliveryMs?: number; phoneStopToDesktopMs?: number }): void {
    if (!this.remoteSource || !this.busy) return;
    if (firstFrameMs !== undefined) this.captureMetadata({ kind: "first", captureToken: this.captureToken, firstPacketMs: firstFrameMs });
    if (timing) this.timing = { ...this.timing, ...timing };
    this.captureDrained(this.captureToken, samples);
  }

  captureMetadata(value: Partial<CaptureDiagnostics> & { kind: string; captureToken: number }): void {
    this.recordCaptureMetadata(value);
  }

  private recordCaptureMetadata(value: Partial<CaptureDiagnostics> & { kind: string; captureToken: number }, validatedPhonePcm = false): void {
    if (value.captureToken !== this.captureToken && value.captureToken !== this.pendingStart?.captureToken) return;
    if (value.kind === "start") {
      const stats: CaptureDiagnostics = { captureToken: value.captureToken, requested: value.requested!, actual: value.actual ?? {}, contextSampleRate: value.contextSampleRate ?? 0, streamReadyMs: value.streamReadyMs ?? 0, samples: 0, frames: 0 };
      if (!validatedPhonePcm && stats.contextSampleRate !== 16000) stats.issue = "sample-rate";
      this.captures.set(value.captureToken, stats);
      log.info("capture settings", stats);
    } else {
      const stats = this.captures.get(value.captureToken);
      if (stats && value.kind === "interrupted") stats.issue = "capture-interrupted";
      else if (stats && value.kind === "first") { stats.firstPacketMs = value.firstPacketMs; stats.firstSampleEstimateMs = value.firstSampleEstimateMs; }
    }
  }

  capturePcm(frame: Int16Array, token: number, sequence: number): void {
    if (token !== this.captureToken && token !== this.pendingStart?.captureToken) return;
    const stats = this.captures.get(token);
    if (stats) {
      if (sequence !== stats.frames + 1) stats.issue = "packet-sequence";
      stats.frames++; stats.samples += frame.length;
    } else this.captures.set(token, { captureToken: token, requested: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }, actual: {}, contextSampleRate: 16000, streamReadyMs: 0, samples: frame.length, frames: 1, issue: "metadata" });
    if (token === this.pendingStart?.captureToken) this.bufferQueuedFrame(frame);
    else this.pushPcm(frame);
  }

  captureDrained(token: number, samples: number): void {
    const stats = this.captures.get(token);
    if (!stats) return;
    stats.drained = true;
    if (stats.samples !== samples) stats.issue = "sample-count";
    const pcmSampleRate = this.remoteSource && token === this.captureToken ? 16000 : stats.contextSampleRate;
    log.info("capture completed", { ...stats, audioMs: pcmSampleRate > 0 ? stats.samples / pcmSampleRate * 1000 : undefined });
  }

  captureProblem(): void {
    for (const stats of this.captures.values()) if (!stats.drained) stats.issue = "pipe";
  }

  isRecording(): boolean {
    return this.state === "recording" || this.state === "connecting";
  }

  /** 听写会话是否占用中：从 start 到落字/失败为止（含转写、润色），此间不能再接新会话 */
  isBusy(): boolean {
    return this.busy;
  }

  diagnosisStatus(): { armed: boolean; source?: "phone" | "desktop" } {
    return { armed: this.diagnosisArmed, ...(this.diagnosisCapture ? { source: this.remoteSource ? "phone" as const : "desktop" as const } : {}) };
  }

  diagnosisConsent(): { armed: boolean; raw: boolean } {
    return { armed: this.diagnosisArmed, raw: this.diagnosisArmed && this.diagnosisRawOptIn };
  }

  remoteCaptureEvidence(value: PhoneCaptureEvidence): void {
    if (this.remoteSource && this.diagnosisCapture && !this.diagnosisCapture.cancelled) this.diagnosisCapture.phone = value;
  }

  armDiagnosis(armed: boolean, rawPhoneAudio = false): { armed: boolean } {
    if (this.busy) throw new Error("请先结束本次录音或识别，再设置诊断采集。");
    if (armed && (!this.deps.saveDiagnosis || !this.deps.discardDiagnosis)) throw new Error("诊断存储尚未就绪，请重启轻说。");
    this.diagnosisArmed = armed;
    this.diagnosisRawOptIn = armed && rawPhoneAudio;
    this.deps.onDiagnosisConsentChanged?.();
    return { armed };
  }

  /** The chosen variant is already processed. Never enhance, polish, paste or add dictation history. */
  async recognizeDiagnosis(audio: Int16Array[] | (() => Promise<Int16Array[]>), settings: ReturnType<typeof getSettings>, onPcm?: (frame: Int16Array) => void): Promise<string> {
    if (this.busy || this.diagnosisArmed) throw new Error("请先结束录音或取消等待诊断采集，再识别对照。");
    this.busy = true; this.diagnosisRecognizing = true; this.finishCancelled = false;
    const abort = new AbortController(); this.diagnosisAbort = abort;
    this.report("transcribing", "正在识别诊断录音，结果仅显示在诊断页面");
    let session: DoubaoSession | undefined;
    try {
      return await withModelDeadline(180_000, abort.signal, async signal => {
        const frames = typeof audio === "function" ? await audio() : audio;
        signal.throwIfAborted();
        session = await startConfiguredAsr(settings, undefined, false, signal);
        if (signal.aborted) { session.cancel(); throw new Error("诊断识别已取消。"); }
        this.finishing = session;
        const stop = (): void => session?.cancel();
        signal.addEventListener("abort", stop, { once: true });
        try {
          for (const frame of frames) { session.pushPcm(frame); onPcm?.(frame); }
          return await session.finish();
        }
        finally { signal.removeEventListener("abort", stop); }
      });
    } finally {
      session?.cancel(); this.finishing = null; this.diagnosisAbort = null;
      this.diagnosisRecognizing = false; this.busy = false; this.finishCancelled = false; this.partial = ""; this.report("idle");
    }
  }

  /** 抢跑建联：热键按下的瞬间调用，把慢路径提前拉起来 */
  warmUp(): void {
    if (this.diagnosisArmed || this.diagnosisCapture || this.diagnosisRecognizing) return;
    const now = Date.now();
    if (now - this.lastWarmUp < WARM_UP_COOLDOWN_MS) return;
    this.lastWarmUp = now;
    const settings = getSettings();
    if (settings.asrProvider === "doubao" && hasAppKey()) ensureBridge();
    if (settings.asrProvider === "openai") preconnectAsr(settings);
    if (settings.polishEnabled) preconnectPolish(settings);
    if (settings.asrProvider === "chatgpt") warmChatgpt();
  }

  private report(state: RecordState, message = ""): void {
    this.state = state;
    this.message = message;
    if (state === "idle" || state === "error") {
      this.releaseEscape();
      this.rewriting = false;
    } else this.grabEscape();
    this.deps.broadcast(this.status());
    if (state === "error") {
      // 可重试的失败多给些时间让用户读完提示并按键重试
      const linger = this.lastFailed ? (this.quietMode ? RETRY_WINDOW_MS : 15000) : 5000;
      setTimeout(() => {
        if (this.state === "error") {
          this.partial = "";
          this.report("idle");
        }
      }, linger);
    }
  }

  /**
   * 录音/转写期间在系统层吞掉 Esc：按住 RightCtrl 时按 Esc 不再弹出 Windows 开始菜单。
   * Windows 上 Ctrl+Esc 是 shell 保留组合，globalShortcut/RegisterHotKey 拦不住，
   * 改用 WH_KEYBOARD_LL 低级钩子（escblock.ts）；其他平台退回 globalShortcut。
   * 回到空闲立即卸载/注销，不影响其他应用的 Esc。
   */
  private escGrabbed = false;

  private grabEscape(): void {
    if (this.escGrabbed) return;
    this.escGrabbed = true;
    if (blockEscape(() => this.cancelByKey())) return;
    for (const acc of ["Escape", "Control+Escape"]) {
      try {
        if (!globalShortcut.register(acc, () => this.cancelByKey())) log.warn(`register ${acc} returned false`);
      } catch (error) {
        log.warn(`register ${acc} failed`, error);
      }
    }
  }

  private releaseEscape(): void {
    if (!this.escGrabbed) return;
    this.escGrabbed = false;
    unblockEscape();
    for (const acc of ["Escape", "Control+Escape"]) globalShortcut.unregister(acc);
  }

  private setPartial(text: string): void {
    if (text && !this.levels.hasSignal(this.quietMode)) return;
    this.partial = text;
    this.deps.broadcast(this.status());
  }

  private bufferQueuedFrame(frame: Int16Array): void {
    if (!this.pendingStart || this.captures.get(this.pendingStart.captureToken)?.drained) return;
    if (this.pendingFrames.length < MAX_BUFFERED_FRAMES) this.pendingFrames.push(frame);
    else { const stats = this.captures.get(this.pendingStart.captureToken); if (stats) stats.issue = "queued-buffer-limit"; }
  }

  pushPcm(frame: Int16Array): void {
    if (!this.busy || this.finalizing) {
      this.bufferQueuedFrame(frame);
      return;
    }
    if (this.allFrames.length === 0) {
      log.info(`dictation pcm: first frame after ${Date.now() - this.startedAt}ms (session=${!!this.session})`);
    }
    this.levels.push(frame);
    if (this.session) this.session.pushPcm(frame);
    else if (this.buffered.length < MAX_BUFFERED_FRAMES) this.buffered.push(frame);
    if (this.diagnosisCapture && this.cachedSamples + frame.length > 16000 * 120) {
      this.cancel(); this.deps.showToast("诊断采集已取消", "单次诊断最多录制 120 秒，请分段采集。"); return;
    }
    if (this.cachedSamples + frame.length <= RETRY_MAX_SAMPLES) { this.allFrames.push(this.diagnosisCapture ? new Int16Array(frame) : frame); this.cachedSamples += frame.length; }
    else this.cacheComplete = false;
  }

  /**
   * 改写模式：先抓当前选中的文字，再开录；本次说的话当作改写/翻译指令。
   * 没选中文字或没配润色模型时直接提示，不进入录音。
   */
  async startRewrite(): Promise<void> {
    if (this.diagnosisArmed) { this.deps.showToast("等待诊断录音", "请使用普通录音快捷键或手机录音，或先取消诊断采集。"); return; }
    if (this.busy) {
      // 改写要在按下瞬间抓选区，不能像普通按住那样排队：上一句收尾中时明确提示稍候再按
      if (this.finalizing) this.deps.showToast(t("toast.busy"), t("toast.busyBody"), undefined, 2500);
      return;
    }
    const settings = getSettings();
    if (!settings.polishBaseUrl) {
      this.deps.showToast(t("toast.rewriteNoModel"), t("toast.rewriteNoModelBody"));
      this.deps.openModelSettings();
      return;
    }
    const selection = await copySelection();
    if (!selection.trim()) {
      this.deps.showToast(t("toast.rewriteNoSelection"), t("toast.rewriteNoSelectionBody"));
      return;
    }
    this.rewriteTarget = selection;
    this.rewriteWin = foregroundWindowKey();
    this.rewriting = true;
    await this.start();
  }

  /** remote=true 时不开本机麦克风；接收端快照只用于本次手机录音。 */
  async start(remote = false, phoneCapture?: Readonly<PhoneCaptureSettings>): Promise<void> {
    if (this.diagnosisRecognizing || (this.diagnosisCapture && this.closingSession)) return;
    if (this.busy) {
      this.queueStart(remote, phoneCapture);
      return;
    }
    // Phone start always captures new audio and must initialize before its metadata arrives.
    if (!this.diagnosisArmed && !remote && this.state === "error" && (await this.retryLast())) return;
    this.busy = true;
    const queued = this.pendingStart;
    if (queued?.released && this.queuedDrain) {
      await this.queuedDrain;
      if (this.pendingStart !== queued) { this.pendingEnd = null; this.queuedDrain = null; this.abortFinish(); return; }
    }
    this.queuedDrain = null;
    this.forgetRecordings();
    this.targetWindow = queued?.targetWindow ?? foregroundWindowKey();
    this.pendingStart = null;
    const carryFrames = this.pendingFrames;
    this.pendingFrames = [];
    // 全新录音：丢弃上一次失败的重试上下文，成功后不得吞掉历史里的失败条目
    this.lastFailed = null;
    this.busy = true;
    this.finalizing = false;
    this.closingSession = null;
    this.remoteSource = remote;
    // 排队期间已松手：会话建立后立即按松手意图收尾
    this.pendingEnd = queued?.released ? "stop" : null;
    this.partial = "";
    this.buffered = [];
    this.allFrames = []; this.cachedSamples = 0; this.cacheComplete = true;
    this.captureToken = queued?.captureToken ?? ++nextCaptureToken;
    for (const key of this.captures.keys()) if (key !== this.captureToken) this.captures.delete(key);
    this.retryingAudio = false; this.releasedAt = queued?.releasedAt ?? 0;
    this.stoppedMono = queued?.releasedMono ?? null; this.timing = {};
    this.deadlineAt = this.releasedAt ? this.releasedAt + 30_000 : 0;
    // 排队接续的会话：录音时长从按下那一刻起算，否则排队期间已松手的短句会被 minRecordMs 判为误触
    this.startedAt = queued?.at ?? Date.now();
    this.levels = new AudioLevelMeter();
    const settings = { ...getSettings(), quietMode: queued?.quietMode ?? getSettings().quietMode };
    this.quietMode = settings.quietMode;
    this.activeProvider = settings.asrProvider;
    this.quietProcessing = queued?.processing ?? captureProcessing(settings.quietProcessing, remote);
    this.quietFallbackProcessing = queued?.fallbackProcessing ?? settings.quietFallbackProcessing ?? "raw";
    this.phoneQuietProfile = queued ? queued.phoneQuietProfile : remote
      ? resolvePhoneQuietProfile(phoneCapture ?? settings.phoneCapture, legacyPhoneProcessing(this.quietProcessing)) : undefined;
    settings.quietProcessing = this.quietProcessing; settings.quietFallbackProcessing = this.quietFallbackProcessing;
    if (this.diagnosisArmed) {
      this.diagnosisArmed = false;
      this.diagnosisRawOptIn = false;
      this.deps.onDiagnosisConsentChanged?.();
      const profile = this.phoneQuietProfile;
      const activeProfile = settings.quietMode ? profile : undefined;
      this.diagnosisCapture = { cancelled: false, settings: {
        quietMode: settings.quietMode, echoCancellation: settings.quietEchoCancellation !== false,
        processing: activeProfile?.processing ?? (remote && !settings.quietMode ? "raw" : this.quietProcessing),
        ...(profile ? { comparisonPreset: profile.comparisonPreset } : {}),
        ...(activeProfile?.fixedGainDb !== undefined ? { fixedGainDb: activeProfile.fixedGainDb }
          : !remote && settings.quietMode && this.quietProcessing === "highpass-fixed" ? { fixedGainDb: settings.quietFixedGainDb ?? DESKTOP_QUIET_FIXED_GAIN_DB } : {}),
        provider: settings.asrProvider, model: recognitionModel(settings),
      } };
      this.diagnosisTimer = setTimeout(() => { this.cancel(); this.deps.showToast("诊断采集已取消", "单次诊断最多录制 120 秒，请分段采集。"); }, 120_000);
      this.diagnosisTimer.unref?.();
    }
    if (queued) {
      log.info(`dictation start: resumed queued hold (frames=${carryFrames.length}, released=${queued.released})`);
      for (const frame of carryFrames) this.pushPcm(frame);
    }

    try {
      this.report("connecting");
      if (!this.diagnosisCapture && settings.asrProvider === "openai" && (!settings.asrBaseUrl.trim() || !settings.asrModel.trim())) {
        throw new Error(t("error.noAsrConfig"));
      }
      if (!this.diagnosisCapture && settings.asrProvider === "seed-asr" && !seedAsrConfigured(settings)) throw new Error("请先在语音识别设置填写 Seed-ASR 2.0 凭证并选择已开通资源。");
      if (!this.diagnosisCapture && settings.asrProvider === "local" && !localModelStatus(settings.localModel || "base-q5_1").downloaded) {
        throw new Error(t("error.localModelMissing"));
      }
      // 空闲释放后的冷启动在说话期间完成，不占用首句延迟
      if (!this.diagnosisCapture && settings.asrProvider === "local" && isSherpaModel(settings.localModel)) {
        prewarmSherpa(settings.localModel, settings.language);
      }
      if (settings.muteWhileRecording && !this.muted) {
        this.muted = true;
        muteForRecording();
      }
      const opening = this.diagnosisCapture ? Promise.resolve<DoubaoSession>({ pushPcm() {}, cancel() {}, async finish() { return ""; } }) : this.createSession(settings, (text) => this.setPartial(text), true, this.phoneQuietProfile);
      opening.catch(() => undefined); // 录音就绪前失败时避免 unhandledrejection

      // 麦克风先开、连接后建：握手期的话音先缓冲，连上补发
      if (!remote && !queued?.released) {
        const recorder = this.deps.recorder();
        log.info(
          `dictation start: recorder:start (win=${recorder ? (recorder.isDestroyed() ? "destroyed" : recorder.webContents.isLoading() ? "loading" : "ready") : "none"})`,
        );
        recorder?.webContents.send("recorder:start", { deviceId: settings.micDeviceId, quietMode: this.quietMode, captureToken: this.captureToken, pressedAt: this.startedAt, echoCancellation: settings.quietEchoCancellation });
      }
      this.report("recording");

      this.session = await opening;
      for (const frame of this.buffered) this.session.pushPcm(frame);
      this.buffered = [];
      if (await this.flushPendingEnd()) return;
      this.report("recording");
    } catch (error) {
      this.clearDiagnosisCapture();
      this.busy = false;
      this.pendingEnd = null;
      this.session = null; this.allFrames = []; this.buffered = []; this.cachedSamples = 0;
      // 改写意图随本次会话作废，不能残留到下一次普通听写
      this.rewriteTarget = null;
      this.rewriteWin = null;
      this.deps.recorder()?.webContents.send("recorder:stop");
      this.unmute();
      const message = this.failureDetail(error);
      log.warn(`dictation start failed (${settings.asrProvider}/${settings.localModel}): ${message}`);
      // 配置类失败（未登录/未填 key/模型未下载）只闪状态条用户看不见：补常驻 toast 并直达设置
      const configErrors = [t("error.noAppKey"), t("error.noAsrConfig"), t("error.localModelMissing")];
      if (configErrors.includes(message)) {
        // 模型未下载的完整指引在 toast 里会被 3 行截断吞掉动作动词：正文用短句，路径放进按钮
        const modelMissing = message === t("error.localModelMissing");
        this.deps.showToast(
          t("toast.asrNotConfigured"),
          modelMissing ? t("toast.localModelMissingBody") : message,
          {
            label: modelMissing ? t("toast.downloadModelAction") : t("toast.openSettingsAction"),
            run: () => this.deps.openModelSettings("voice"),
          },
          12000,
        );
      }
      this.report("error", humanizeAsrError(message));
    }
  }

  /**
   * 上一句仍在收尾（转写/润色/落字）时又按下热键：记下意图并提前开麦，收尾后自动开新会话。
   * 录音中/连接中重复按下属 key repeat，忽略；转写/落字期间允许排队。
   * 改写键不排队：改写要在按下瞬间抓选区，延后再抓已不是用户当时的意图，改为明确提示稍候。
   */
  private queueStart(remote: boolean, phoneCapture?: Readonly<PhoneCaptureSettings>): void {
    if (this.pendingStart) {
      log.info("dictation start: queue already occupied, press ignored");
      return;
    }
    if (!this.finalizing) return;
    this.forgetRecordings();
    const settings = getSettings();
    const processing = captureProcessing(settings.quietProcessing, remote);
    this.pendingStart = {
      remote, quietMode: settings.quietMode, captureToken: ++nextCaptureToken, released: false, releasedAt: 0,
      processing, fallbackProcessing: settings.quietFallbackProcessing ?? "raw",
      phoneQuietProfile: remote ? resolvePhoneQuietProfile(phoneCapture ?? settings.phoneCapture, legacyPhoneProcessing(processing)) : undefined,
      at: Date.now(), targetWindow: foregroundWindowKey(),
    };
    this.pendingFrames = [];
    log.info("dictation start: previous session still finalizing, queued");
    if (!remote) this.deps.recorder()?.webContents.send("recorder:start", { deviceId: getSettings().micDeviceId, quietMode: this.pendingStart.quietMode, captureToken: this.pendingStart.captureToken, pressedAt: this.pendingStart.at, echoCancellation: getSettings().quietEchoCancellation });
  }

  /** 收尾结束后若有排队的按住：立刻开新会话（出错态不接续，让用户看到错误） */
  private resumeQueued(): void {
    const queued = this.pendingStart;
    if (!queued) return;
    if (this.busy) return;
    if (this.state !== "idle") {
      this.pendingStart = null;
      this.pendingFrames = [];
      if (!queued.remote) this.deps.recorder()?.webContents.send("recorder:stop");
      return;
    }
    void this.start(queued.remote);
  }

  /** provider→会话的唯一入口：启动/重试/历史重跑都走这里，避免分支拷贝分叉 */
  private createSession(
    settings: ReturnType<typeof getSettings>,
    onPartial?: (text: string) => void,
    autoRetry = true,
    phoneQuietProfile?: PhoneQuietProfile,
  ): Promise<DoubaoSession> {
    this.failureSecrets = asrErrorSecrets(settings);
    if (settings.quietMode) {
      const allowRecovery = autoRetry && settings.asrProvider === "openai";
      return Promise.resolve(startQuietSession(partial => this.createBaseSession(settings, partial), stats => log.info("quiet audio enhanced", stats), {
        streaming: streamsQuietAudio(settings.asrProvider),
        onPartial,
        autoRetry: allowRecovery,
        audioPaced: settings.asrProvider === "seed-asr",
        deadlineAt: () => this.deadlineAt || Date.now() + 30_000,
        primary: phoneQuietProfile?.processing ?? settings.quietProcessing ?? DEFAULT_DESKTOP_QUIET_PROCESSING,
        fixedGainDb: phoneQuietProfile ? phoneQuietProfile.fixedGainDb : settings.quietFixedGainDb ?? DESKTOP_QUIET_FIXED_GAIN_DB,
        fallback: settings.quietFallbackProcessing ?? "raw",
        onAttempt: stats => { log.info("quiet recognition attempt", stats); if (stats.attempt === 1 && allowRecovery && ["empty", "network", "timeout"].includes(stats.outcome)) this.report("transcribing", t("quiet.recovering")); },
      }));
    }
    return this.createBaseSession(settings, onPartial);
  }

  private createBaseSession(
    settings: ReturnType<typeof getSettings>,
    onPartial?: (text: string) => void,
  ): Promise<DoubaoSession> {
    return startConfiguredAsr(settings, onPartial);
  }

  private unmute(): void {
    if (!this.muted) return;
    this.muted = false;
    unmuteAfterRecording();
  }

  /** 当前会话所处阶段（日志用） */
  private stageName(): string {
    return this.session
      ? "recording"
      : this.finishing
        ? "transcribing"
        : this.rewriteAbort
          ? "polishing"
          : this.finalizing
            ? "finalizing"
            : this.busy
              ? "connecting"
              : "idle";
  }

  /**
   * @param owner 松手来自哪个热键：改写键松手只结束改写会话、长按键松手只结束普通会话，
   * 上一句收尾期被拒的改写键松手不能替仍按着的长按键松手；null 表示不限（手机端、悬浮条）
   */
  async stop(owner: "hold" | "rewrite" | null = null): Promise<void> {
    if (this.pendingStart) {
      // 排队中的按住已松手：等上一句收尾、新会话建立后立即转写这段（排队的只会是长按键）
      if (owner !== "rewrite" && !this.pendingStart.released) {
        this.pendingStart.released = true;
        this.pendingStart.releasedAt = Date.now();
        this.pendingStart.releasedMono = performance.now();
        const queued = this.pendingStart;
        if (!queued.remote) {
          this.queuedDrain = (this.deps.drainRecorder?.(queued.captureToken) ?? Promise.resolve()).catch(() => {
            const stats = this.captures.get(queued.captureToken); if (stats) stats.issue = "queued-drain";
          }).then(() => { this.deps.recorder()?.webContents.send("recorder:stop", { captureToken: queued.captureToken }); });
        }
      }
      return;
    }
    if (!this.busy) {
      log.info(`dictation stop: ${owner ?? "any"} release with no session (state=${this.state})`);
      return;
    }
    if (owner && this.remoteSource) {
      // 手机端正按住说话：本机热键松手与它无关，这句只由手机端 stop/cancel 结束
      log.info(`dictation stop: ${owner} release ignored, phone session in progress`);
      return;
    }
    if (owner && (owner === "rewrite") !== this.rewriting) return;
    if (!this.releasedAt) { this.stoppedMono = performance.now(); this.releasedAt = Date.now(); this.deadlineAt = this.releasedAt + quietWaitBudgetMs(this.activeProvider, this.cachedSamples); }
    if (!this.session) {
      log.info(`dictation stop: session not ready yet (stage=${this.stageName()}), deferred`);
      this.pendingEnd = "stop";
      return;
    }
    await this.finalize();
  }

  /** 录音/转写进行中按 Esc 一键取消；无进行中会话时返回 false，让 Esc 保持系统默认行为 */
  cancelByKey(): boolean {
    if (!this.busy) return false;
    this.cancel(true);
    return true;
  }

  /** @param byEsc 来自 Esc 热键（退出提示点明按键）；悬浮条 ×、手机端断连、录音出错等走默认文案 */
  cancel(byEsc = false): void {
    this.diagnosisAbort?.abort();
    if (this.diagnosisCapture) this.diagnosisCapture.cancelled = true;
    if (this.diagnosisCapture && !this.closingSession) this.clearDiagnosisCapture();
    this.polishAbort?.abort();
    log.info(`dictation cancel: byEsc=${byEsc} stage=${this.stageName()} elapsedMs=${this.busy ? Date.now() - this.startedAt : 0}`);
    this.rewriteTarget = null;
    this.rewriteWin = null;
    let droppedQueue = false;
    if (this.pendingStart) {
      // 取消连排队的下一句一起作废；排队时提前开的麦克风一并关掉
      const queued = this.pendingStart;
      this.pendingStart = null;
      this.pendingFrames = [];
      droppedQueue = true;
      log.info("dictation cancel: queued hold dropped");
      if (!queued.remote) this.deps.recorder()?.webContents.send("recorder:stop");
    }
    if (!this.busy) return;
    if (!this.session) {
      if (this.finishing) {
        // 转写/处理阶段取消：中断云端上传，结果到达也丢弃，收尾由 finalize 完成
        this.finishCancelled = true;
        this.finishing.cancel();
      } else if (this.rewriteAbort) {
        // 改写等待期（polishing）取消：中断 LLM 请求，原文保持不动
        this.rewriteAbort.abort();
      } else if (this.finalizing) {
        // 润色/落字阶段取消：结果已定，粘贴前丢弃；提示由 finalize 消费旗标时统一给出
        this.pasteCancelled = true;
        this.queueDropped = droppedQueue;
      } else {
        this.pendingEnd = "cancel";
      }
      return;
    }
    this.session.cancel();
    this.session = null;
    // A cancelled ordinary drain must release its slot before another capture starts.
    // Diagnostic captures retain their existing drain/save isolation.
    if (!this.diagnosisCapture) this.closingSession = null;
    this.busy = false;
    this.buffered = []; this.allFrames = []; this.cachedSamples = 0;
    this.deps.recorder()?.webContents.send("recorder:stop");
    this.unmute();
    this.partial = "";
    this.report("idle");
    this.deps.showToast(t("toast.canceled"), t("toast.canceledBody"), undefined, 2500);
  }

  /** 转写阶段被取消的统一收尾：停麦、解静音、回空闲、短提示 */
  private abortFinish(): void {
    this.allFrames = []; this.buffered = []; this.cachedSamples = 0;
    this.deps.recorder()?.webContents.send("recorder:stop");
    this.unmute();
    this.busy = false;
    this.partial = "";
    this.report("idle");
    this.deps.showToast(t("toast.canceled"), t("toast.canceledBody"), undefined, 2500);
  }

  /** 连接建立期间用户已经松手/取消：连上后立刻按当时的意图收尾 */
  private async flushPendingEnd(): Promise<boolean> {
    if (this.pendingEnd === "stop") {
      this.pendingEnd = null;
      await this.finalize();
      return true;
    }
    if (this.pendingEnd === "cancel") {
      this.pendingEnd = null;
      this.cancel();
      return true;
    }
    return false;
  }

  /** 错误态下再按一次热键：用保留的音频重走识别管线，不重新录音 */
  private async retryLast(): Promise<boolean> {
    const failed = this.lastFailed;
    if (!failed || Date.now() - failed.at > RETRY_WINDOW_MS || failed.frames.length === 0) return false;
    this.busy = true;
    this.pendingEnd = null;
    this.partial = "";
    const settings = getSettings();
    try {
      this.report("connecting");
      this.activeProvider = settings.asrProvider;
      this.stoppedMono = performance.now(); this.timing = {};
      this.deadlineAt = Date.now() + quietWaitBudgetMs(settings.asrProvider, failed.frames.reduce((n, f) => n + f.length, 0));
      this.quietProcessing = failed.processing; this.quietMode = failed.quietMode;
      this.phoneQuietProfile = failed.phoneQuietProfile;
      const session = await this.createSession({ ...settings, quietMode: failed.quietMode, quietProcessing: failed.processing }, (text) => this.setPartial(text), false, failed.phoneQuietProfile);
      if (this.pendingEnd === "cancel") { this.pendingEnd = null; session.cancel(); this.abortFinish(); return true; }
      for (const frame of failed.frames) session.pushPcm(frame);
      this.session = session;
      this.startedAt = Date.now() - failed.durationMs;
      this.quietMode = failed.quietMode;
      this.levels = new AudioLevelMeter();
      for (const frame of failed.frames) this.levels.push(frame);
      this.allFrames = failed.frames; this.cachedSamples = failed.frames.reduce((n,f) => n+f.length,0);
      this.retryingAudio = true; this.cacheComplete = true; this.releasedAt = Date.now();
      await this.finalize();
    } catch (error) {
      this.busy = false;
      this.session = null;
      this.report("error", humanizeAsrError(this.failureDetail(error)));
    }
    return true;
  }

  private async resolveFailedEntry(id: string, text: string, raw: string, timing?: DictationTiming): Promise<void> {
    const entry = getHistory().find((h) => h.id === id);
    if (entry?.audioFile && existsSync(entry.audioFile)) await rm(entry.audioFile, { force: true });
    const patch: Partial<FailedHistoryItem> = {
      text,
      raw,
      at: Date.now(),
      status: undefined,
      error: undefined,
      audioFile: undefined,
      provider: getSettings().asrProvider,
      timing,
    };
    if ((entry as FailedHistoryItem | undefined)?.phoneQuietProfile) patch.phoneQuietProfile = undefined;
    updateHistoryItem(id, patch);
  }

  /** Manual retries make one ASR call and never paste over the user's current input. */
  async retryHistory(id: string): Promise<{ ok: boolean; detail: string }> {
    if (this.busy) return { ok: false, detail: t("toast.busy") };
    const entry = getHistory().find(h => h.id === id);
    const recent = this.recent?.id === id && Date.now() < this.recent.expiresAt ? this.recent : null;
    if (!entry || (!recent && (entry.status !== "failed" || !entry.audioFile || !existsSync(entry.audioFile)))) return { ok: false, detail: t("history.retryGone") };
    if (entry.audioComplete === false) return { ok: false, detail: t("quiet.integrity") };
    this.busy = true; this.finalizing = true; this.finishCancelled = false; this.pasteCancelled = false;
    this.deadlineAt = Date.now() + 30_000;
    this.report("transcribing");
    const settings = { ...getSettings(), quietMode: recent ? true : entry.quietMode ?? getSettings().quietMode, quietProcessing: entry.processing ?? captureProcessing(getSettings().quietProcessing, entry.source === "phone") };
    const storedProfile = (entry as FailedHistoryItem).phoneQuietProfile;
    const phoneQuietProfile = recent?.phoneQuietProfile ?? (entry.source === "phone" && storedProfile
      ? resolvePhoneQuietProfile(storedProfile, legacyPhoneProcessing(settings.quietProcessing)) : undefined);
    let session: DoubaoSession | null = null;
    try {
      const frames = recent?.frames ?? await wavToFrames(entry.audioFile!);
      this.deadlineAt = Date.now() + quietWaitBudgetMs(settings.asrProvider, frames.reduce((n, f) => n + f.length, 0));
      session = await this.createSession(settings, undefined, false, phoneQuietProfile);
      if (this.pasteCancelled || this.finishCancelled) return { ok: false, detail: t("toast.canceled") };
      this.finishing = session;
      for (const frame of frames) session.pushPcm(frame);
      const raw = await session.finish();
      if (this.finishCancelled || this.pasteCancelled) return { ok: false, detail: t("toast.canceled") };
      if (!hasTranscript(raw)) return { ok: false, detail: t("quiet.empty") };
      this.finishing = null;
      this.report("polishing");
      this.polishAbort = new AbortController();
      const text = await this.polishWithinBudget(settings, raw, undefined, this.polishAbort.signal);
      if (this.finishCancelled || this.pasteCancelled || this.polishAbort.signal.aborted) return { ok: false, detail: t("toast.canceled") };
      if (!getHistory().some(h => h.id === id)) return { ok: false, detail: t("history.retryGone") };
      if (entry.status === "failed") {
        await this.resolveFailedEntry(id, text, raw); addStats(text, entry.durationMs);
      } else {
        updateHistoryItem(id, { candidates: [...(entry.candidates ?? []), { raw, text, at: Date.now() }].slice(-2) });
      }
      clipboard.writeText(text);
      this.deps.showToast(t("history.retryDone"), t("quiet.candidateCopied"));
      this.deps.pushSettings();
      return { ok: true, detail: text };
    } catch (error) {
      if (this.finishCancelled || this.pasteCancelled) return { ok: false, detail: t("toast.canceled") };
      const detail = this.failureDetail(error);
      return { ok: false, detail: this.failureMessage(error, detail, settings.quietMode) };
    } finally {
      session?.cancel(); this.finishing = null; this.polishAbort = null;
      this.busy = false; this.finalizing = false; this.finishCancelled = false; this.pasteCancelled = false;
      this.report("idle"); this.resumeQueued();
    }
  }

  /** Keep polishing after ASR, within the remaining quiet wait budget. ASR text survives timeout. */
  private async polishWithinBudget(settings: ReturnType<typeof getSettings>, raw: string, onFallback?: () => void, signal?: AbortSignal): Promise<string> {
    if (!settings.quietMode) return polishText(settings, raw, onFallback, signal);
    const remaining = this.deadlineAt - Date.now();
    if (remaining <= 0) { if (usesLlmPolish(settings)) onFallback?.(); return raw; }
    try { return await withModelDeadline(remaining, signal, requestSignal => polishText(settings, raw, onFallback, requestSignal)); }
    catch (error) {
      if ((error as Error)?.name !== "TimeoutError" && (error as Error)?.name !== "AbortError") throw error;
      if (!signal?.aborted && usesLlmPolish(settings)) onFallback?.();
      return raw;
    }
  }

  private failureDetail(error: unknown): string {
    return safeAsrError(error, [...this.failureSecrets, ...asrErrorSecrets(getSettings()), this.partial]) || t("quiet.protocol");
  }

  private failureMessage(error: unknown, detail: string, quietMode: boolean): string {
    const kind = quietFailure(error);
    return quietMode && kind !== "protocol" ? t(`quiet.${kind}`) : humanizeAsrError(detail);
  }

  private async rememberFailure(error: unknown, durationMs: number): Promise<void> {
    const kind = quietFailure(error);
    const detail = this.failureDetail(error);
    const message = this.failureMessage(error, detail, this.quietMode);
    log.warn("dictation recognition failed", {
      provider: this.activeProvider, source: this.remoteSource ? "phone" : "desktop",
      quietMode: this.quietMode, kind, detail,
    });
    const settings = getSettings(), priorId = this.lastFailed?.historyId;
    const id = priorId && getHistory().some(h => h.id === priorId) ? priorId : randomUUID();
    const complete = this.cacheComplete && !this.captures.get(this.captureToken)?.issue && kind !== "integrity";
    const audioFile = id === priorId ? getHistory().find(h => h.id === id)?.audioFile : await saveFailedAudio(id, this.allFrames);
    const item: FailedHistoryItem = { id, at: Date.now(), text: "", raw: "", durationMs, status: "failed", error: message, audioFile, provider: settings.asrProvider, source: this.remoteSource ? "phone" : undefined, quietMode: this.quietMode, processing: this.quietProcessing, failureKind: kind, audioComplete: complete, audioSamples: this.cachedSamples, timing: this.timingSnapshot(kind === "empty" ? "empty" : "error") };
    const phoneQuietProfile = this.quietMode ? this.phoneQuietProfile : undefined;
    if (phoneQuietProfile) item.phoneQuietProfile = phoneQuietProfile;
    if (id === priorId) updateHistoryItem(id, item); else addHistory(item);
    this.lastFailed = complete ? { frames: this.allFrames, durationMs, maxPeak: this.levels.peak, quietMode: this.quietMode, processing: this.quietProcessing, phoneQuietProfile, at: Date.now(), historyId: id } : null;
    if (this.failedTimer) clearTimeout(this.failedTimer);
    this.failedTimer = setTimeout(() => { this.lastFailed = null; this.failedTimer = null; }, RETRY_WINDOW_MS);
    this.failedTimer.unref?.();
    this.allFrames = []; this.partial = ""; this.busy = false;
    this.report("error", message + (complete ? " · " + t("error.retryHint") : ""));
    this.deps.pushSettings();
  }

  /** 用户在目标输入框里手动改对了词：整批学进词典 + 同步修正历史条目 + 一条可撤销提示 */
  private learnCorrections(historyId: string, items: Diff[]): void {
    const settings = getSettings();
    let hotwords = settings.hotwords;
    const learned: Diff[] = [];
    let skippedFull = false;
    for (const item of items) {
      if (hotwords.includes(item.right)) continue;
      if (hotwords.length >= 300) {
        log.info(`auto-learn skipped (dictionary full): "${item.right}"`);
        skippedFull = true;
        continue;
      }
      hotwords = [...hotwords, item.right];
      learned.push(item);
    }
    if (learned.length === 0) {
      if (skippedFull) this.deps.showToast(t("toast.dictFull"), t("toast.dictFullBody"));
      return;
    }
    setSettings({ hotwords });
    const entry = getHistory().find((h) => h.id === historyId);
    if (entry) {
      let text = entry.text;
      for (const { wrong, right } of learned) if (text.includes(wrong)) text = text.replace(wrong, right);
      if (text !== entry.text) updateHistoryItem(historyId, { text });
    }
    this.deps.pushSettings();
    const words = learned.map((l) => l.right);
    // 词典只按同音/近音纠错：改成不同音的词（答复→回执）照样收作常用词，但不能许诺“下次自动纠正”
    const first = learned[0]!;
    const autoFix = correctHotwords(first.wrong, [first.right]) === first.right;
    const body =
      learned.length > 1
        ? t("toast.learnedManyBody", { words: words.join(", ") })
        : autoFix
          ? t("toast.learnedBody", { word: first.right })
          : t("toast.learnedNoFixBody", { word: first.right, wrong: first.wrong });
    // 误编辑（如手滑打错再改回）也会触发学词：toast 上直接给撤销（整批一起撤），不用去词典页手删
    this.deps.showToast(t("toast.learned"), body, {
      label: t("toast.undo"),
      run: () => {
        const now = getSettings();
        setSettings({ hotwords: now.hotwords.filter((w) => !words.includes(w)) });
        const item = getHistory().find((h) => h.id === historyId);
        if (item) {
          let text = item.text;
          for (const { wrong, right } of learned) if (text.includes(right)) text = text.replace(right, wrong);
          if (text !== item.text) updateHistoryItem(historyId, { text });
        }
        this.deps.pushSettings();
        const undoneBody =
          learned.length === 1
            ? t("toast.undoneBody", { word: words[0]! })
            : t("toast.undoneManyBody", { words: words.join(", ") });
        this.deps.showToast(t("toast.undone"), undoneBody);
      },
    });
  }

  private async finalize(): Promise<void> {
    if (this.closingSession) return;
    const closing = Symbol("finalize");
    const captureToken = this.captureToken;
    this.closingSession = closing;
    const ownsCompletion = () => this.closingSession === closing && this.captureToken === captureToken;
    this.stoppedMono ??= performance.now();
    if (!this.deadlineAt) this.deadlineAt = Date.now() + 30_000;
    try {
      // Keep the session attached while the pipe delivers the final worklet buffer.
      if (this.session && !this.remoteSource && !this.retryingAudio && !this.captures.get(this.captureToken)?.drained) {
        try { await this.deps.drainRecorder?.(captureToken); } catch (error) {
          if (!ownsCompletion()) return;
          log.warn("recorder drain failed", error);
          this.session?.cancel(); this.session = null;
          this.deps.recorder()?.webContents.send("recorder:stop"); this.unmute();
          if (this.diagnosisCapture) { this.failDiagnosis("录音尾帧未能完整接收，请重新采集。"); return; }
          await this.rememberFailure(new QuietRecognitionError("integrity", "Recorder drain failed"), Date.now() - this.startedAt);
          return;
        }
      }
      if (!ownsCompletion()) return;
      if (!this.remoteSource && !this.retryingAudio && this.captures.get(captureToken)?.drained) {
        this.timing.captureDrainMs = Math.max(0, Math.round(performance.now() - this.stoppedMono));
      }
      if (this.activeProvider === "seed-asr" && this.quietMode) {
        this.deadlineAt = (this.releasedAt || Date.now()) + quietWaitBudgetMs(this.activeProvider, this.cachedSamples);
      }
      if (this.diagnosisCapture) { await this.finalizeDiagnosis(); return; }
      const capture = this.captures.get(this.captureToken);
      if ((this.quietMode && capture?.issue) || (this.remoteSource && !this.retryingAudio && !capture?.drained)) {
        this.session?.cancel(); this.session = null;
        this.deps.recorder()?.webContents.send("recorder:stop"); this.unmute();
        await this.rememberFailure(new QuietRecognitionError("integrity", capture?.issue ?? "phone-drain"), Date.now() - this.startedAt);
        return;
      }
      await this.finalizeSession();
    } finally {
      // An older drain may settle while the next capture is recording or finalizing.
      if (ownsCompletion()) {
        this.closingSession = null;
        this.finalizing = false;
        if (this.pasteCancelled) {
          // Esc 落在本句已落字之后：本句不受影响，但排队句已被作废，不能静默
          this.pasteCancelled = false;
          if (this.queueDropped) {
            this.deps.showToast(t("toast.canceled"), t("toast.canceledQueuedBody"), undefined, 2500);
          }
        }
        this.queueDropped = false;
        this.deadlineAt = 0; this.retryingAudio = false;
        this.resumeQueued();
      }
    }
  }

  private clearDiagnosisCapture(): void {
    if (this.diagnosisTimer) clearTimeout(this.diagnosisTimer);
    this.diagnosisTimer = null; this.diagnosisCapture = null;
  }

  private failDiagnosis(message: string): void {
    this.session?.cancel(); this.session = null;
    this.deps.recorder()?.webContents.send("recorder:stop"); this.unmute();
    this.clearDiagnosisCapture(); this.busy = false; this.allFrames = []; this.buffered = []; this.cachedSamples = 0;
    this.report("error", message); this.deps.showToast("诊断采集未保存", message);
  }

  private async finalizeDiagnosis(): Promise<void> {
    const diagnosis = this.diagnosisCapture!;
    if (this.diagnosisTimer) clearTimeout(this.diagnosisTimer); this.diagnosisTimer = null;
    this.session?.cancel(); this.session = null;
    this.deps.recorder()?.webContents.send("recorder:stop"); this.unmute();
    const capture = this.captures.get(this.captureToken);
    if (diagnosis.cancelled) { this.clearDiagnosisCapture(); this.abortFinish(); return; }
    if (!this.cacheComplete || !capture?.drained || capture.issue || !this.cachedSamples) {
      this.failDiagnosis("录音为空或采集不完整，请检查麦克风权限、连接和录音时长后重试。"); return;
    }
    this.finalizing = true;
    this.report("transcribing", "正在本机保存诊断录音，不发送给识别服务");
    try {
      const phone: DiagnosisCaptureInput["phone"] = this.remoteSource ? { ...diagnosis.phone } : undefined;
      if (phone && diagnosis.settings.quietMode) {
        // Replay the primary production DSP locally; diagnosis capture never opens an ASR session.
        const enhanced = renderQuietAudio(this.allFrames, this.phoneQuietProfile?.processing ?? this.quietProcessing,
          streamsQuietAudio(diagnosis.settings.provider), this.phoneQuietProfile?.fixedGainDb);
        phone.postQuietFrames = enhanced.frames;
        phone.postQuietGainDb = enhanced.gainDb;
      }
      const record = await this.deps.saveDiagnosis!({ frames: this.allFrames, source: this.remoteSource ? "phone" : "desktop", settings: diagnosis.settings, capture: { ...capture, sampleRate: 16000, channels: 1, bitsPerSample: 16, frameCount: capture.frames, sampleCount: capture.samples }, ...(phone ? { phone } : {}) });
      if (diagnosis.cancelled) {
        await this.deps.discardDiagnosis!(record.id); this.clearDiagnosisCapture(); this.abortFinish(); return;
      }
      this.deps.showToast("诊断录音已保存", "请到识别问题诊断回听，并按需进行模型识别对照。");
      log.info("diagnosis capture saved", { id: record.id, source: record.source, durationMs: record.durationMs });
      this.clearDiagnosisCapture(); this.busy = false; this.partial = ""; this.allFrames = []; this.buffered = []; this.cachedSamples = 0; this.report("idle");
    } catch { this.failDiagnosis("本机诊断录音保存失败，请检查可用空间和目录权限。"); }
  }

  private async finalizeSession(): Promise<void> {
    const session = this.session;
    if (!session) return;
    this.session = null;
    this.finalizing = true;
    this.pasteCancelled = false;
    this.queueDropped = false;
    // 本次会话一开始就消费掉改写意图：空结果/异常提前退出时不能残留到下一次普通听写
    const rewriteTarget = this.rewriteTarget;
    this.rewriteTarget = null;
    const rewriteWin = this.rewriteWin;
    this.rewriteWin = null;
    const settings = { ...getSettings(), quietMode: this.quietMode };
    const durationMs = (this.releasedAt || Date.now()) - this.startedAt;
    this.deps.recorder()?.webContents.send("recorder:stop");
    this.unmute();
    log.info("dictation finalize", { durationMs, quietMode: this.quietMode, ...this.levels.snapshot() });
    if (durationMs < settings.minRecordMs || !this.levels.hasSignal(this.quietMode)) {
      session.cancel();
      this.busy = false;
      this.allFrames = []; this.buffered = []; this.cachedSamples = 0;
      this.partial = "";
      this.report("idle");
      this.showNoSpeechToast();
      return;
    }

    this.report("transcribing");
    const processingStarted = performance.now();
    let recognitionFinished = processingStarted;

    let raw = "";
    this.finishing = session;
    this.finishCancelled = false;
    try {
      raw = await session.finish();
      recognitionFinished = performance.now();
      this.timing = { ...this.timing, ...session.getDiagnostics?.(), recognitionMs: Math.max(0, Math.round(recognitionFinished - processingStarted)) };
    } catch (error) {
      this.timing = { ...this.timing, ...session.getDiagnostics?.(), recognitionMs: Math.max(0, Math.round(performance.now() - processingStarted)) };
      this.finishing = null;
      if (this.finishCancelled) {
        this.finishCancelled = false;
        this.abortFinish();
        return;
      }
      await this.rememberFailure(error, durationMs);
      return;
    }
    this.finishing = null;
    if (this.finishCancelled) {
      // 云端无法中断的通道（chatgpt/本地）取消后仍会出结果：用户已取消，结果丢弃不落字
      this.finishCancelled = false;
      this.abortFinish();
      return;
    }
    // 本次是热键重试且成功：把之前的失败条目原地升级，后面 addHistory 前先清掉
    const retriedId = this.lastFailed?.historyId;

    // 纯标点/无字词的识别产物（呼吸声、噪声段常被 ASR 输出为「。」）按无有效语音处理，不落字不入历史
    const noContent = !/[\p{L}\p{N}]/u.test(raw);
    if (durationMs < settings.minRecordMs || !raw || noContent) {
      if (this.quietMode) { await this.rememberFailure(new QuietRecognitionError("empty", "Empty transcript"), durationMs); return; }
      this.busy = false;
      this.partial = "";
      this.report("idle");
      if (!raw || noContent) this.showNoSpeechToast();
      return;
    }

    this.lastFailed = null;
    if (this.failedTimer) clearTimeout(this.failedTimer);
    // 没有 LLM 参与时只是本地清理，保持「识别中」，不让纯离线用户看到「润色中」
    if (rewriteTarget || usesLlmPolish(settings)) this.report("polishing");
    let text: string;
    if (rewriteTarget) {
      this.rewriteAbort = new AbortController();
      const rewritten = await rewriteSelection(settings, rewriteTarget, raw, this.rewriteAbort.signal);
      this.rewriteAbort = null;
      if (typeof rewritten !== "string") {
        this.busy = false;
        this.partial = "";
        this.report("idle");
        if (rewritten.error === "aborted") {
          this.deps.showToast(t("toast.canceled"), t("toast.rewriteCanceledBody"), undefined, 2500);
          return;
        }
        this.deps.showToast(
          t("toast.rewriteFailed"),
          rewritten.error === "http"
            ? t("toast.rewriteFailedHttpBody", { status: rewritten.status })
            : t(
                rewritten.error === "network"
                  ? "toast.rewriteFailedNetworkBody"
                  : rewritten.error === "timeout"
                    ? "toast.rewriteFailedTimeoutBody"
                    : rewritten.error === "badResponse"
                      ? "toast.rewriteFailedBadResponseBody"
                      : "toast.rewriteFailedBody",
              ),
        );
        return;
      }
      text = rewritten;
    } else {
      this.polishAbort = new AbortController();
      text = await this.polishWithinBudget(
        settings,
        raw,
        () => this.deps.showToast(t("toast.polishFallback"), t("toast.polishFallbackBody")),
        this.polishAbort.signal,
      );
      this.polishAbort = null;
    }

    if (this.pasteCancelled) {
      // 润色期间按了 Esc：结果不落字不入历史，连同排队的下一句一起作废（cancel 已清队）
      this.pasteCancelled = false;
      this.abortFinish();
      return;
    }

    const polishFinished = performance.now();
    let failed: string | undefined;
    let pastedOk = true;
    const targetMoved = !rewriteTarget && this.targetWindow !== null && foregroundWindowKey() !== this.targetWindow;
    const noTarget =
      !rewriteTarget && settings.autoPaste && (!hasPasteTarget() || !(await selfWindowPasteable()));
    if (noTarget) {
      // 前台是桌面壳等非输入目标：盲发 Ctrl+V 会静默丢字，改为提示已存历史
      log.warn(`paste skipped: no input target (fg=${foregroundWindowKey() ?? "?"}), text kept in history`);
      this.deps.showToast(t("toast.noPasteTarget"), t("toast.noPasteTargetBody"));
    }
    // 改写模式：识别期间焦点切走时结果会落进当前前台窗口，粘贴前复核目标窗口未变
    if (targetMoved) {
      clipboard.writeText(text);
      pastedOk = false;
      this.deps.showToast("输入位置已改变", "文字已保留在剪贴板和历史记录中，可在原位置粘贴。");
    } else if (rewriteTarget && rewriteWin && foregroundWindowKey() !== rewriteWin) {
      clipboard.writeText(text);
      pastedOk = false;
      this.deps.showToast(t("toast.rewriteFocusLost"), t("toast.rewriteFocusLostBody"));
    } else if ((settings.autoPaste && !noTarget) || rewriteTarget) {
      if (!rewriteTarget && isTerminalForeground()) text = deformatForTerminal(text);
      // 同一输入位置短间隔内连续口述，拉丁字母开头时补句间空格。
      const pasteWin = !rewriteTarget ? foregroundWindowKey() : null;
      const holdGlue =
        !rewriteTarget &&
        Date.now() - this.lastHoldPasteAt < HOLD_GLUE_WINDOW_MS &&
        pasteWin !== null &&
        pasteWin === this.lastHoldPasteWin;
      const glue = holdGlue && /^[A-Za-z0-9]/.test(text) ? " " : "";
      try {
        // 改写模式：选区还选着，直接粘贴就是替换
        const guardedWindow = rewriteTarget ? rewriteWin : this.targetWindow;
        const pasted = await pasteText(glue + text, () => !this.pasteCancelled && (!guardedWindow || foregroundWindowKey() === guardedWindow));
        if (!pasted && this.pasteCancelled) { this.pasteCancelled = false; this.abortFinish(); return; }
        if (!pasted) {
          // 修饰键超时未松（如持续按住 Alt），盲发会静默丢字；文字留在剪贴板+历史
          pastedOk = false;
          this.deps.showToast(t("toast.pasteBlocked"), t("toast.pasteBlockedBody"));
        } else {
          if (!rewriteTarget) {
            this.lastHoldPasteAt = Date.now();
            this.lastHoldPasteWin = pasteWin;
          }
        }
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error);
        this.deps.showToast(t("toast.pasteFailed"), text.slice(0, 40));
      }
    }

    this.timing.polishMs = Math.max(0, Math.round(polishFinished - recognitionFinished));
    this.timing.insertMs = Math.max(0, Math.round(performance.now() - polishFinished));
    const timing = this.timingSnapshot("success");
    log.info("dictation timing", timing);
    const historyId = retriedId ?? randomUUID();
    if (retriedId) {
      await this.resolveFailedEntry(retriedId, text, raw, timing);
      addStats(text, durationMs);
    } else {
      addHistoryWithStats(
        {
          id: historyId,
          timing,
          at: Date.now(),
          text,
          raw,
          durationMs,
          quietMode: this.quietMode, processing: this.quietProcessing, audioSamples: this.cachedSamples, audioComplete: this.cacheComplete,
          failed,
          provider: settings.asrProvider,
          source: this.remoteSource ? "phone" : undefined,
        },
        text,
        durationMs,
      );
    }

    if (this.quietMode && !rewriteTarget && this.cacheComplete && !this.pendingStart) {
      this.recent = { id: historyId, frames: this.allFrames, phoneQuietProfile: this.phoneQuietProfile, expiresAt: Date.now() + RETRY_WINDOW_MS };
      if (this.recentTimer) clearTimeout(this.recentTimer);
      this.recentTimer = setTimeout(() => { this.recent = null; this.recentTimer = null; this.deps.broadcast(this.status()); }, RETRY_WINDOW_MS);
      this.recentTimer.unref?.();
    }
    this.allFrames = [];
    // 自纠错学习：落字成功后盯一会儿目标输入框，用户手改的词自动学进词典（改写模式不学，文本不是转写结果）
    if (!rewriteTarget && settings.autoLearn && settings.autoPaste && !failed && pastedOk && !noTarget && /[\u4e00-\u9fff]|[A-Za-z]{3,}/.test(text)) {
      watchPastedText(
        text,
        (items) => this.learnCorrections(historyId, items),
        () => {
          if (getSettings().learnInaccessibleDismissed) return;
          this.deps.showToast(
            t("toast.learnInaccessible"),
            t("toast.learnInaccessibleBody"),
            {
              label: t("toast.dontShowAgain"),
              run: () => {
                setSettings({ learnInaccessibleDismissed: true });
                this.deps.pushSettings();
              },
            },
            8000,
          );
        },
      );
    }

    this.busy = false;
    this.setPartial(text);
    this.report("idle");
    setTimeout(() => {
      if (this.state === "idle") this.setPartial("");
    }, 1200);
  }

  /** 无有效语音的收尾提示：整段只有数字底噪时换更可行动的文案——问题在麦克风而非用户没说话 */
  private showNoSpeechToast(): void {
    if (this.quietMode) {
      const key = this.levels.snapshot().samples === 0 ? "quiet.noAudio" : "quiet.silent";
      this.deps.showToast(t("toast.noSpeech"), t(key));
      return;
    }
    const dead = this.levels.peak < 100;
    this.deps.showToast(
      t(dead ? "toast.micSilent" : "toast.noSpeech"),
      t(dead ? "toast.micSilentBody" : "toast.noSpeechBody"),
    );
  }


}
