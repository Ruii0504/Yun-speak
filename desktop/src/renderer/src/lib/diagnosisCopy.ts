import type { LocaleKey, Translator } from "../../../shared/i18n";
import type { DiagnosisRecognitionVariant, DiagnosisSettings } from "../../../shared/recognition-diagnostics";

const TITLES = {
  raw: "diagnosis.legacy.rawTitle",
  gain: "diagnosis.legacy.gainTitle",
  "highpass-gain": "diagnosis.legacy.highpassGainTitle",
  "stream-replica": "diagnosis.streamReplica",
  "highpass-gain-streaming": "diagnosis.adaptiveStreaming",
  "post-quiet": "diagnosis.legacy.phoneStage4Title",
} as const satisfies Record<DiagnosisRecognitionVariant, LocaleKey>;

function gainLabel(t: Translator, processing: DiagnosisRecognitionVariant, captured: DiagnosisSettings): string {
  if (processing === "highpass-gain-streaming") return t("diagnosis.gain.equivalent");
  if (processing === "gain") return t("diagnosis.gain.input");
  if (processing === "highpass-gain") return t("diagnosis.gain.highpass");
  if (processing === "raw") return t("diagnosis.gain.raw");
  // Interpret the stored processor snapshot using the capture, not today's settings.
  const mode = captured.quietMode ? captured.processing : "raw";
  if (mode === "raw") return t("diagnosis.gain.raw");
  if (mode === "highpass-fixed") return t("diagnosis.gain.fixed");
  if (mode === "highpass") return t("diagnosis.gain.highpass");
  if (mode === "adaptive") return t("diagnosis.gain.finalHighpass");
  if (mode !== "gain" && mode !== "highpass-gain") return t("diagnosis.gain.unknown");
  // Only historical processors varied their gain semantics by ASR provider.
  const streaming = captured.provider === "seed-asr" || captured.provider === "doubao";
  if (mode === "gain") return t(streaming ? "diagnosis.gain.finalInput" : "diagnosis.gain.utteranceInput");
  return t(streaming ? "diagnosis.gain.finalHighpass" : "diagnosis.gain.utteranceHighpass");
}

/** UI copy only: never recompute gainDb, modify a recording, or change recognition settings. */
export function diagnosisTrackCopy(t: Translator, processing: DiagnosisRecognitionVariant, captured: DiagnosisSettings) {
  const title = t(processing === "post-quiet" && captured.processing === "adaptive" ? "diagnosis.adaptivePlayback" : TITLES[processing]);
  const added = processing === "stream-replica" || processing === "highpass-gain-streaming";
  return {
    title,
    gainLabel: gainLabel(t, processing, captured),
    listen: added ? t("diagnosis.listenTrack", { track: title }) : t("diagnosis.legacy.loadPrefix") + title + t("diagnosis.legacy.playbackSuffix"),
    playback: added ? t("diagnosis.playbackTrack", { track: title }) : title + t("diagnosis.legacy.playbackSuffix"),
    recognize: t(added ? "diagnosis.recognizeTrack" : "diagnosis.legacy.recognize"),
    loading: t(added ? "diagnosis.loadingAudio" : "diagnosis.legacy.loading"),
    recognizing: t(added ? "diagnosis.recognizingAudio" : "diagnosis.legacy.recognizing"),
    complete: added ? t("diagnosis.recognitionComplete", { track: title }) : title + t("diagnosis.legacy.recognitionCompleteSuffix"),
  };
}
