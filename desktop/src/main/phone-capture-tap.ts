import { DIAGNOSIS_LIMITS, type DiagnosisPhoneTelemetry } from "../shared/recognition-diagnostics";

export const PHONE_DIAGNOSIS_MAGIC = 0x31505351;
const MAX_FRAMES = 6000;
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};

export interface PhoneCaptureEvidence {
  rawFrames?: Int16Array[];
  rawSampleRate?: number;
  telemetry: DiagnosisPhoneTelemetry;
}

/** Bounded, optional observations. This tap never controls whether production PCM is accepted. */
export class PhoneCaptureTap {
  private rawFrames: Int16Array[] = [];
  private rawSamples = 0;
  private rawInvalid = false;
  private jitter: number[] = [];
  private last?: { at: number; samples: number };
  private readonly telemetry: DiagnosisPhoneTelemetry;

  constructor(readonly rawAllowed: boolean, msg: Record<string, unknown>, actual: DiagnosisPhoneTelemetry["trackSettings"], private readonly rawSampleRate = 16000) {
    const device: NonNullable<DiagnosisPhoneTelemetry["device"]> = {};
    const input = object(msg.diagnosisDevice);
    for (const key of ["userAgent", "model", "androidVersion", "webViewVersion"] as const) {
      const v = input[key];
      if (typeof v === "string" && v.length) device[key] = v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, key === "userAgent" ? 256 : 80);
    }
    const rawTrack = object(msg.trackSettings), trackSettings = { ...actual };
    for (const key of ["sampleSize", "latency", "volume"] as const) {
      const v = rawTrack[key];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) trackSettings[key] = v;
    }
    this.telemetry = { device, trackSettings };
  }

  observe(samples: number): void {
    if (this.jitter.length >= MAX_FRAMES) return;
    const at = performance.now();
    if (this.last) this.jitter.push(Math.abs(at - this.last.at - this.last.samples / 16));
    this.last = { at, samples };
  }

  rawPacket(data: Buffer, id: number): void {
    if (!this.rawAllowed || this.rawInvalid || data.length < 8 || data.readUInt32LE(4) !== id) return;
    const samples = data.length >= 16 ? data.readUInt32LE(12) : 0;
    if (!samples || data.length > 65536 || data.length !== 16 + samples * 2 ||
        data.readUInt32LE(8) !== this.rawFrames.length || this.rawFrames.length >= MAX_FRAMES || this.rawSamples + samples > this.rawSampleRate * DIAGNOSIS_LIMITS.maxPhoneRawSeconds) {
      this.rawInvalid = true; this.rawFrames = []; return;
    }
    const frame = new Int16Array(samples);
    for (let i = 0; i < samples; i++) frame[i] = data.readInt16LE(16 + i * 2);
    this.rawFrames.push(frame); this.rawSamples += samples;
  }

  finish(msg: Record<string, unknown>, frames: number): PhoneCaptureEvidence {
    const jitter = this.jitter.sort((a, b) => a - b);
    const q = (value: number): number => jitter[Math.ceil(jitter.length * value) - 1] ?? 0;
    // v2 only commits on exact contiguous delivery. These zeros do not describe failed sessions.
    const telemetry: DiagnosisPhoneTelemetry = { ...this.telemetry, frames, droppedFrames: 0, outOfOrderFrames: 0,
      gapCount: 0, totalGapMs: 0, maxGapMs: 0, disconnectCount: 0,
      ...(jitter.length ? { jitterP50Ms: q(0.5), jitterP95Ms: q(0.95), jitterMaxMs: q(1) } : {}) };
    const peak = msg.bufferedAmountPeak;
    if (typeof peak === "number" && Number.isSafeInteger(peak) && peak >= 0 && peak <= 16 * 1024 * 1024) telemetry.bufferedAmountPeak = peak;
    const hasRaw = this.rawAllowed && !this.rawInvalid && this.rawSamples > 0 && msg.diagnosisRawSamples === this.rawSamples;
    return { telemetry, ...(hasRaw ? { rawFrames: this.rawFrames, rawSampleRate: this.rawSampleRate } : {}) };
  }
}
