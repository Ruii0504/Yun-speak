import { PHONE_DIAGNOSIS_MAGIC, PhoneCaptureTap, type PhoneCaptureEvidence } from "./phone-capture-tap";
import type { DiagnosisPhoneTelemetry } from "../shared/recognition-diagnostics";
import { DEFAULT_PHONE_CAPTURE } from "../shared/phone-capture-settings";
import type { CaptureDiagnostics, PhoneCapturePreset, PhoneCaptureProcessing, PhoneCaptureSettings } from "../shared/types";

export const PHONE_PCM_MAGIC = 0x32505351;
export const PHONE_PROTOCOL = 2;
export interface PhoneCaptureStart {
  id: number;
  requested: CaptureDiagnostics["requested"];
  actual: CaptureDiagnostics["actual"];
  contextSampleRate: number;
  streamReadyMs: number;
  /** Server-owned settings validated at capture start; never trust client DSP values. */
  profile: Readonly<PhoneCaptureSettings>;
}
export interface PhoneCaptureDiagnostic {
  id: number; stage: string; elapsedMs: number; frames: number; samples: number;
  contextState?: string; trackMuted?: boolean; channels?: number;
}
/** Durations only: phone values use its clock; the desktop observation uses its own clock. */
export interface PhoneCaptureTiming {
  phoneDrainMs?: number;
  phoneDeliveryMs?: number;
  /** stop-request receipt to validated final stop; excludes the initial phone-to-desktop hop. */
  phoneStopToDesktopMs?: number;
}
interface Callbacks {
  isBusy: () => boolean;
  settings: () => { quietMode: boolean; echoCancellation: boolean; noiseSuppression?: boolean; autoGainControl?: boolean;
    comparisonPreset?: PhoneCapturePreset; processing?: PhoneCaptureProcessing; fixedGainDb?: number };
  diagnosisConsent?: () => { armed: boolean; raw: boolean };
  evidence?: (value: PhoneCaptureEvidence) => void;
  start: (capture: PhoneCaptureStart) => Promise<void>;
  pcm: (frame: Int16Array, sequence: number) => void;
  drained: (samples: number, firstFrameMs?: number, timing?: PhoneCaptureTiming) => void;
  stop: () => Promise<void>;
  cancel: () => void;
  send: (message: Record<string, unknown>) => void;
  diagnostic?: (value: PhoneCaptureDiagnostic) => void;
  completed?: (capture: { id: number; frames: number; samples: number; audioMs: number; firstFrameMs?: number } & PhoneCaptureTiming) => void;
}
const validId = (id: unknown): id is number => Number.isInteger(id) && Number(id) > 0 && Number(id) <= 0xffffffff;
const validRate = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 16000 && n <= 384000;
const validCount = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const MAX_SAMPLES = 16000 * 600;
// Match the bounded capture-diagnostic window; telemetry must never reject complete audio.
const validDuration = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 610_000;

/** One phone owns a complete, ordered PCM recording. Invalid or interrupted recordings never commit. */
export class PhoneCaptureReceiver {
  private capture: { id: number; frames: number; samples: number; stopRequestedAt?: number; tap?: PhoneCaptureTap } | null = null;
  private retired = new Set<number>();
  private diagnostics = new Set<string>();
  constructor(private callbacks: Callbacks) {}
  get active(): boolean { return this.capture !== null; }
  get id(): number | undefined { return this.capture?.id; }
  config(): void {
    const consent = this.callbacks.diagnosisConsent?.();
    this.callbacks.send({ type: "config", protocol: PHONE_PROTOCOL, ...this.callbacks.settings(),
      ...(consent ? { diagnosisAudio: this.capture ? this.capture.tap?.rawAllowed === true : consent.armed && consent.raw } : {}) });
  }
  private retire(): number | undefined {
    const id = this.capture?.id;
    if (id !== undefined) { this.retired.add(id); if (this.retired.size > 64) this.retired.delete(this.retired.values().next().value!); }
    this.capture = null;
    return id;
  }
  private fail(message: string): void {
    const id = this.retire();
    if (id !== undefined) this.callbacks.cancel();
    this.callbacks.send({ type: "capture-error", id, message });
  }
  disconnect(): void { if (this.capture) { this.retire(); this.callbacks.cancel(); } }
  /** Desktop ended the recording itself; late phone stop frames cannot end the next desktop session. */
  finished(): void { this.retire(); }
  message(data: Buffer, binary: boolean): void {
    if (binary) {
      const capture = this.capture;
      if (!capture) return;
      if (data.length >= 4 && data.readUInt32LE(0) === PHONE_DIAGNOSIS_MAGIC) { capture.tap?.rawPacket(data, capture.id); return; }
      if (data.length < 16 || data.length > 65536 || data.readUInt32LE(0) !== PHONE_PCM_MAGIC) { this.fail("手机音频帧无效，请重新录音"); return; }
      const id = data.readUInt32LE(4), sequence = data.readUInt32LE(8), samples = data.readUInt32LE(12);
      if (id !== capture.id) return;
      if (!samples || data.length !== 16 + samples * 2 || sequence !== capture.frames + 1 || capture.samples + samples > MAX_SAMPLES) { this.fail("手机音频不完整或录音过长，请重新录音"); return; }
      const frame = new Int16Array(samples);
      for (let i = 0; i < samples; i++) frame[i] = data.readInt16LE(16 + i * 2);
      capture.tap?.observe(samples);
      capture.frames++; capture.samples += samples;
      this.callbacks.pcm(frame, sequence);
      return;
    }
    if (data.length > 4096) { this.fail("手机控制消息无效，请重新连接"); return; }
    let msg: Record<string, unknown>;
    try { const parsed: unknown = JSON.parse(data.toString()); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return; msg = parsed as Record<string, unknown>; } catch { return; }
    if (msg.type === "capture-diagnostic") {
      const stages = ["graph-connected", "worklet-begun", "worklet-render", "first-frame", "first-sent", "no-frames", "audio-stalled"];
      if (!validId(msg.id) || typeof msg.stage !== "string" || !stages.includes(msg.stage) || !validCount(msg.elapsedMs) || msg.elapsedMs > 610_000 || !validCount(msg.frames) || msg.frames > MAX_SAMPLES || !validCount(msg.samples) || msg.samples > MAX_SAMPLES) return;
      const key = msg.id + ":" + msg.stage;
      if (this.diagnostics.has(key) || this.diagnostics.size >= 448) return;
      this.diagnostics.add(key);
      const value: PhoneCaptureDiagnostic = { id: msg.id, stage: msg.stage, elapsedMs: msg.elapsedMs, frames: msg.frames, samples: msg.samples };
      if (["suspended", "running", "closed", "interrupted"].includes(String(msg.contextState))) value.contextState = String(msg.contextState);
      if (typeof msg.trackMuted === "boolean") value.trackMuted = msg.trackMuted;
      if (validCount(msg.channels) && msg.channels <= 32) value.channels = msg.channels;
      this.callbacks.diagnostic?.(value);
      return;
    }
    if (msg.type === "start") {
      if (!validId(msg.id) || this.retired.has(msg.id)) return;
      if (this.capture?.id === msg.id) { this.callbacks.send({ type: "accepted", id: msg.id }); return; }
      if (this.capture || this.callbacks.isBusy()) { this.callbacks.send({ type: "busy", id: msg.id }); return; }
      const configured = this.callbacks.settings();
      if (msg.protocol !== PHONE_PROTOCOL || msg.sampleRate !== 16000 || !validRate(msg.contextSampleRate) ||
          (msg.contextSampleRate !== 16000 && msg.comparisonPreset !== "optimized")) {
        this.callbacks.send({ type: "capture-error", id: msg.id, message: "手机录音格式不兼容，请刷新轻说手机页面" }); return;
      }
      const legacyRequested = { echoCancellation: configured.echoCancellation, noiseSuppression: !configured.quietMode,
        ...(configured.quietMode ? { autoGainControl: false } : {}) };
      const requested = { ...legacyRequested, noiseSuppression: configured.noiseSuppression ?? legacyRequested.noiseSuppression,
        ...(configured.autoGainControl !== undefined ? { autoGainControl: configured.autoGainControl } : {}) };
      // Cached pre-profile pages remain usable in the old 16 kHz format; they do not claim a preset.
      const legacyPage = msg.comparisonPreset === undefined;
      const expected = legacyPage ? { quietMode: configured.quietMode, echoCancellation: configured.echoCancellation } : { ...configured, ...requested };
      const clientRequested = msg.requested && typeof msg.requested === "object" ? msg.requested as Record<string, unknown> : {};
      const changed = Object.entries(expected).filter(([key, value]) => {
        const supplied = [clientRequested[key], msg[key]].filter(field => field !== undefined);
        return (!legacyPage && supplied.length === 0) || supplied.some(field => field !== value);
      }).map(([key]) => key);
      if (changed.length) {
        this.callbacks.send({ type: "capture-error", id: msg.id, message: "电脑录音设置已改变（" + changed.join("、") + "），请点击重新录音" }); this.config(); return;
      }
      const raw = msg.trackSettings && typeof msg.trackSettings === "object" ? msg.trackSettings as Record<string, unknown> : {};
      const actual: NonNullable<DiagnosisPhoneTelemetry["trackSettings"]> = {};
      for (const key of ["echoCancellation", "noiseSuppression", "autoGainControl"] as const) if (typeof raw[key] === "boolean") actual[key] = raw[key];
      for (const key of ["sampleRate", "channelCount"] as const) if (typeof raw[key] === "number" && Number.isFinite(raw[key])) actual[key] = raw[key];
      const consent = this.callbacks.diagnosisConsent?.();
      const tap = consent?.armed ? new PhoneCaptureTap(consent.raw && msg.diagnosisStage1Source === "pre-worklet", msg, actual, msg.contextSampleRate) : undefined;
      const capture = this.capture = { id: msg.id, frames: 0, samples: 0, tap };
      const streamReadyMs = typeof msg.streamReadyMs === "number" && msg.streamReadyMs >= 0 && Number.isFinite(msg.streamReadyMs) ? msg.streamReadyMs : 0;
      const effective = legacyPage ? legacyRequested : requested;
      const profile = Object.freeze({ ...DEFAULT_PHONE_CAPTURE, ...effective,
        comparisonPreset: legacyPage ? "legacy" : configured.comparisonPreset ?? "legacy",
        ...(configured.processing === undefined ? {} : { processing: configured.processing }),
        ...(configured.fixedGainDb === undefined ? {} : { fixedGainDb: configured.fixedGainDb }),
      });
      void this.callbacks.start({ id: msg.id, requested: effective, actual, contextSampleRate: msg.contextSampleRate, streamReadyMs, profile }).catch(() => { if (this.capture === capture) this.fail("电脑未能开始录音，请检查电脑端状态"); });
      this.callbacks.send({ type: "accepted", id: msg.id });
    } else if (msg.type === "stop-request" && this.capture && msg.id === this.capture.id) {
      // Observation only. Tail PCM is still accepted and only the original stop can commit.
      this.capture.stopRequestedAt ??= performance.now();
    } else if (msg.type === "cancel" && msg.id === this.capture?.id) {
      this.retire(); this.callbacks.cancel();
    } else if (msg.type === "stop" && msg.id === this.capture?.id && this.capture) {
      const capture = this.capture;
      if (!validCount(msg.frames) || !validCount(msg.samples) || msg.frames !== capture.frames || msg.samples !== capture.samples) { this.fail("手机音频尾帧或样本数不完整，请重新录音"); return; }
      const firstFrameMs = typeof msg.firstFrameMs === "number" && Number.isFinite(msg.firstFrameMs) && msg.firstFrameMs >= 0 ? msg.firstFrameMs : undefined;
      const timing: PhoneCaptureTiming = {};
      for (const key of ["phoneDrainMs", "phoneDeliveryMs"] as const) if (validDuration(msg[key])) timing[key] = msg[key];
      // Never trust a phone-supplied desktop duration or subtract clocks on different devices.
      if (capture.stopRequestedAt !== undefined) {
        const observedMs = performance.now() - capture.stopRequestedAt;
        if (validDuration(observedMs)) timing.phoneStopToDesktopMs = observedMs;
      }
      this.retire();
      if (Object.keys(timing).length) this.callbacks.drained(capture.samples, firstFrameMs, timing);
      else this.callbacks.drained(capture.samples, firstFrameMs);
      if (capture.tap) this.callbacks.evidence?.(capture.tap.finish(msg, capture.frames));
      this.callbacks.completed?.({ id: capture.id, frames: capture.frames, samples: capture.samples, audioMs: capture.samples / 16, firstFrameMs, ...timing });
      void this.callbacks.stop().catch(() => this.callbacks.send({ type: "capture-error", id: capture.id, message: "电脑处理录音失败，请查看历史记录后重试" }));
    }
  }
}
