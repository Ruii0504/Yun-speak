import type { PhoneCapturePreset } from "./types";

/** Local-only recognition diagnostics. No full application settings or credentials cross this boundary. */
export const DIAGNOSIS_LEGACY_PROCESSING = ["raw", "gain", "highpass-gain"] as const;
export const DIAGNOSIS_PROCESSING = [...DIAGNOSIS_LEGACY_PROCESSING, "stream-replica", "highpass-gain-streaming"] as const;
export type DiagnosisProcessing = typeof DIAGNOSIS_PROCESSING[number];
export type DiagnosisRecognitionVariant = DiagnosisProcessing | "post-quiet";
export type DiagnosisSource = "phone" | "desktop";
export const DIAGNOSIS_PHONE_STAGES = ["stage1", "stage2", "stage3", "stage4", "stage5"] as const;
export type DiagnosisPhoneStage = typeof DIAGNOSIS_PHONE_STAGES[number];

// Five 16 kHz, 16-bit, mono WAV tracks at 10 seconds occupy about 1,600,220 bytes.
// Forty ordinary desktop records therefore need about 61.04 MiB for audio alone.
export const DIAGNOSIS_LIMITS = {
  maxRecords: 40,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxTotalBytes: 100 * 1024 * 1024,
  maxDurationMs: 120_000,
  maxSamples: 16000 * 120,
  maxFrames: 120_000,
  maxTextCharacters: 4096,
  maxMetadataBytes: 256 * 1024,
  maxPhoneRawSeconds: 60,
} as const;

export interface DiagnosisSettings {
  quietMode: boolean;
  echoCancellation: boolean;
  processing: string;
  comparisonPreset?: PhoneCapturePreset;
  fixedGainDb?: number;
  provider: string;
  model: string;
}

export const DIAGNOSIS_CAPTURE_ISSUES = [
  "sample-rate", "capture-interrupted", "packet-sequence", "metadata", "sample-count",
  "pipe", "queued-buffer-limit", "queued-drain", "unknown",
] as const;
export type DiagnosisCaptureIssue = typeof DIAGNOSIS_CAPTURE_ISSUES[number];
export interface DiagnosisCaptureConstraints {
  echoCancellation?: boolean;
  noiseSuppression?: boolean;
  autoGainControl?: boolean;
}

/** Allowlisted recorder facts only; device IDs, tokens and unknown nested keys are discarded. */
export interface DiagnosisCapture {
  sampleRate?: number;
  channels?: number;
  bitsPerSample?: number;
  frameCount?: number;
  sampleCount?: number;
  droppedFrames?: number;
  droppedSamples?: number;
  requested?: DiagnosisCaptureConstraints;
  actual?: DiagnosisCaptureConstraints & { sampleRate?: number; channelCount?: number };
  contextSampleRate?: number;
  streamReadyMs?: number;
  firstPacketMs?: number;
  firstSampleEstimateMs?: number;
  drained?: boolean;
  issue?: DiagnosisCaptureIssue;
}

export interface DiagnosisAudioLevels {
  /** Absolute peak and RMS in normalized PCM units (0..1); -32768 has magnitude 1. */
  peak: number;
  rms: number;
  /** Gain in dB when known; zero for raw or when no gain measurement is available. */
  gainDb: number;
  /** Number of output samples at either Int16 rail (-32768 or 32767). */
  clippedSamples: number;
}

export interface DiagnosisPhoneTelemetry {
  frames?: number;
  droppedFrames?: number;
  outOfOrderFrames?: number;
  gapCount?: number;
  totalGapMs?: number;
  maxGapMs?: number;
  jitterP50Ms?: number;
  jitterP95Ms?: number;
  jitterMaxMs?: number;
  bufferedAmountPeak?: number;
  disconnectCount?: number;
  device?: { userAgent?: string; model?: string; androidVersion?: string; webViewVersion?: string };
  trackSettings?: DiagnosisCaptureConstraints & {
    sampleRate?: number;
    sampleSize?: number;
    channelCount?: number;
    latency?: number;
    volume?: number;
  };
}

export interface DiagnosisPhoneStageMetrics extends DiagnosisAudioLevels {
  sampleCount: number;
  sampleRate: number;
  /** Power-weighted centroid of the non-DC, Hann-windowed spectrum. Zero for silence. */
  spectralCentroidHz: number;
  /** Fraction of non-DC spectral energy strictly above 4 kHz (0..1). */
  energyAbove4kRatio: number;
}

/** Levenshtein distance over Unicode code points, with NO numeric/text normalization. */
export interface DiagnosisComparison {
  distance: number;
  referenceLength: number;
  hypothesisLength: number;
  /** distance / referenceLength; null for an empty reference. May exceed 1. */
  cer: number | null;
  exactMatch: boolean;
}

export interface DiagnosisTranscriptInput {
  text?: string;
  error?: string;
  elapsedMs: number;
  provider: string;
  model: string;
}

export interface DiagnosisTranscript extends DiagnosisTranscriptInput {
  updatedAt: string;
  /** Present only for successful text results. Recomputed when expectedText changes. */
  comparison?: DiagnosisComparison;
}

export interface DiagnosisRecord {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  source: DiagnosisSource;
  durationMs: number;
  sampleRate: 16000;
  bitsPerSample: 16;
  channels: 1;
  sampleCount: number;
  settings: DiagnosisSettings;
  capture: DiagnosisCapture;
  /** Additive production replica and adaptive streaming tracks are absent in older records. */
  levels: Record<typeof DIAGNOSIS_LEGACY_PROCESSING[number], DiagnosisAudioLevels>
    & Partial<Record<"stream-replica" | "highpass-gain-streaming", DiagnosisAudioLevels>>;
  transcripts: Partial<Record<DiagnosisProcessing, DiagnosisTranscript>>;
  expectedText: string;
  phone?: {
    /** Only measured stages; metrics describe the playable 16 kHz copies. */
    stages: Partial<Record<DiagnosisPhoneStage, DiagnosisPhoneStageMetrics>>;
    telemetry?: DiagnosisPhoneTelemetry;
    /** Explicit replay of stage 4, distinct from the generic DSP comparisons. */
    profileTranscript?: DiagnosisTranscript;
  };
  /** Includes stored WAVs and metadata.json; aliases use no additional disk bytes. */
  totalBytes: number;
}

export type DiagnosisSummary = Pick<DiagnosisRecord,
  "id" | "createdAt" | "source" | "durationMs" | "settings" | "levels" |
  "transcripts" | "expectedText" | "totalBytes">;

export interface DiagnosisCaptureInput {
  /** Already resampled to 16 kHz / signed Int16 / mono by the recorder. */
  frames: Int16Array[];
  source: DiagnosisSource;
  settings: DiagnosisSettings;
  capture?: Record<string, unknown>;
  phone?: {
    /** Opt-in worklet input; defaults to 16 kHz if rate is not specified. */
    rawFrames?: Int16Array[];
    rawSampleRate?: number;
    /** Actual production quiet DSP output, never a regenerated ASR test variant. */
    postQuietFrames?: Int16Array[];
    postQuietGainDb?: number;
    telemetry?: DiagnosisPhoneTelemetry;
  };
}

