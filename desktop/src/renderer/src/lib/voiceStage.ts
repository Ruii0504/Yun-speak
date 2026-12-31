import type { Translator } from "../i18n";
import type { StatusPayload } from "../../../shared/types";

export function panelStageText(t: Translator, status: Pick<StatusPayload, "state" | "captureSource" | "loadingModel" | "rewrite" | "translating">, floating = false): string {
  if (status.state === "connecting") return status.captureSource === "phone" ? t("voice.phonePrepare") : t("voice.prepare");
  if (status.state === "recording") return status.captureSource === "phone" ? t("voice.phoneRecord") : t(floating ? "voice.listen" : "voice.record");
  if (status.state === "transcribing") return status.loadingModel ? t("voice.load") : t("voice.transcribe");
  if (status.state === "polishing" && status.translating) return t("voice.translating");
  if (status.state === "polishing") return status.rewrite ? t(floating ? "panel.rewriting" : "voice.rewrite") : t("voice.polishing");
  if (status.state === "error") return t("voice.failed");
  return "";
}
