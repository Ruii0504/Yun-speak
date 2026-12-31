import { useEffect, useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  AudioLines,
  Check,
  Clock3,
  Download,
  Gauge,
  Loader2,
  Mic,
  Smartphone,
  Sparkles,
  Timer,
  Type,
} from "lucide-react";
import { api } from "../api";
import type { Translator } from "../i18n";
import type { Settings, Stats, StatusPayload } from "../../../shared/types";
import { SENSEVOICE } from "../../../shared/localModels";
import { legacySavedMs } from "../../../shared/stats";
import { downloadPhaseText, humanDownloadError } from "../lib/downloadError";
import { fmtDuration } from "../lib/format";
import { useLocalModelStatus } from "../lib/useLocalModelStatus";
import { localModelLabel } from "../lib/modelLabel";
import { seedCredentialError } from "../lib/recognitionConfig";
import { shortcutLabel, type ShortcutMap } from "./settings/prototypeTypes";
import { panelStageText } from "../lib/voiceStage";
import "./home.css";

export function formatAverageSpeed(value: number | null | undefined, locale?: string): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value);
}

export function polishStateText(t: Translator, settings: Pick<Settings, "polishEnabled" | "polishBaseUrl">): string {
  if (!settings.polishBaseUrl.trim()) return t("voice.unset");
  return settings.polishEnabled ? t("home.polishModeOn") : t("home.polishModeOff");
}

export function dictationShortcut(codes: string[], t: Translator): string {
  return shortcutLabel(codes, t);
}

function recognitionLabel(t: Translator, settings: Settings): string {
  if (settings.asrProvider === "local") return `${t("voice.local")} · ${localModelLabel(settings.localModel || SENSEVOICE, false)}`;
  if (settings.asrProvider === "chatgpt") return `ChatGPT · ${t("voice.session")}`;
  if (settings.asrProvider === "openai") return `${t("voice.cloud")} · ${settings.asrModel.trim() || t("voice.compat")}`;
  if (settings.asrProvider === "seed-asr") return `${t("voice.cloud")} · Seed-ASR`;
  return `${t("voice.cloud")} · ${t("voice.provider")}`;
}

function Home(props: {
  t: Translator;
  settings: Settings;
  doubaoReady: boolean;
  stats: Stats;
  status?: StatusPayload | null;
  goSettings: () => void;
  goDiagnosis: () => void;
  diagnosisArmed: boolean;
  recording: boolean;
  goRemoteMic: () => void;
  goModelSettings: () => void;
  update: (patch: Partial<Settings>) => void;
  setPolishEnabled: (enabled: boolean) => Promise<void>;
  remoteMic?: ReactNode;
  shortcuts: ShortcutMap;
  averageDictationSpeed?: number | null;
}) {
  const { t, settings, stats } = props;
  const [polishSaving, setPolishSaving] = useState(false);
  const [polishSaveError, setPolishSaveError] = useState(false);
  const hasPolishEndpoint = Boolean(settings.polishBaseUrl.trim());
  const togglePolishMode = async (): Promise<void> => {
    if (polishSaving || props.recording) return;
    setPolishSaveError(false);
    if (!settings.polishEnabled && !hasPolishEndpoint) {
      props.goModelSettings();
      return;
    }
    setPolishSaving(true);
    try { await props.setPolishEnabled(!settings.polishEnabled); }
    catch { setPolishSaveError(true); }
    finally { setPolishSaving(false); }
  };

  const saved = Math.round(stats.savedMs ?? legacySavedMs(stats.words, settings.uiLanguage));
  const averageSpeed = props.averageDictationSpeed;
  const averageText = formatAverageSpeed(averageSpeed, t("voice.locale"));
  const numberFormat = new Intl.NumberFormat(t("voice.locale"), { maximumFractionDigits: 1 });
  const localModel = settings.localModel || SENSEVOICE;
  const isLocal = settings.asrProvider === "local";
  const [local] = useLocalModelStatus(localModel, isLocal);
  const [modelSize, setModelSize] = useState("");

  useEffect(() => {
    if (!isLocal) return;
    let active = true;
    setModelSize("");
    void api.localModels().then(
      models => { if (active) setModelSize(models.find(model => model.id === localModel)?.size ?? ""); },
      () => { if (active) setModelSize(""); },
    );
    return () => { active = false; };
  }, [isLocal, localModel]);

  const needsModel = isLocal && local?.model === localModel && !local.downloaded;
  const needsRecognitionSetup = !isLocal && settings.asrProvider !== "chatgpt" &&
    !(settings.asrProvider === "seed-asr" ? !seedCredentialError(settings) : settings.asrProvider === "openai"
      ? Boolean(settings.asrBaseUrl.trim() && settings.asrModel.trim())
      : props.doubaoReady);
  const busy = props.status && props.status.state !== "idle" && props.status.state !== "error";
  const captureSource = props.status?.captureSource === "phone" ? "phone" : "desktop";
  const stage = props.status ? panelStageText(t, props.status) : "";

  const isHold = settings.hotkeyMode === "hold";
  const ready = !needsRecognitionSetup && (!isLocal || (local?.model === localModel && local.downloaded));
  const state = busy ? "busy" : props.status?.state === "error" ? "attention" : ready ? "ready" : "attention";
  const instruction = (afterDownload: boolean) => {
    const key = afterDownload
      ? (isHold ? "voice.afterHold" : "voice.after")
      : (isHold ? "voice.speakHold" : "voice.speak");
    const [before, after] = t(key).split("{kbd}");
    return <>{before}<kbd className={afterDownload ? "home-hotkey" : "home-hotkey home-hotkey-hero"}>{dictationShortcut(props.shortcuts.dictation, t)}</kbd>{after}</>;
  };

  return (
    <div className="qs-home">
      <div className="qs-page-bar">
        <h1>{t("nav.home")}</h1>
        <span className={`qs-page-status is-${state === "attention" ? "error" : state}`}><i />{t(`voice.${state}`)}</span>
      </div>
      <section className={`home-hero${busy ? " is-busy" : ""}`} aria-labelledby="home-hero-title">
        {busy ? (
          <div className="home-runtime" role="status" aria-live="polite">
            <div className="home-runtime-mark"><Loader2 size={22} aria-hidden="true" /></div>
            <div className="home-runtime-copy">
              <p className="home-kicker">{captureSource === "phone" ? t("voice.source") : t("voice.session")}</p>
              <h1 id="home-hero-title">{stage}</h1>
              <p>{props.status?.state === "recording"
                ? (captureSource === "phone" ? t("voice.stop") : t(isHold ? "voice.releaseHold" : "voice.release"))
                : t("voice.wait")}</p>
            </div>
            {props.status?.state === "recording" && <div className="home-levels" aria-hidden="true"><i /><i /><i /><i /><i /></div>}
          </div>
        ) : props.status?.state === "error" ? (
          <div className="home-runtime is-error" role="alert">
            <div className="home-runtime-mark"><Mic size={22} aria-hidden="true" /></div>
            <div className="home-runtime-copy">
              <p className="home-kicker">{t("voice.session")}</p>
              <h1 id="home-hero-title">{t("voice.failed")}</h1>
              <p>{props.status.message || t("voice.retryHint")}</p>
              <div className="home-notice-actions">
                {props.status.canRetry && <button type="button" className="home-button home-button-primary" onClick={() => void api.retryRecord()}>{t("voice.retry")}</button>}
                <button type="button" className="home-button home-button-secondary" onClick={() => void api.dismissError()}>{t("ui.dismissError")}</button>
              </div>
            </div>
          </div>
        ) : needsModel ? (
          <div className="home-runtime is-blocked">
            <div className="home-runtime-mark"><Download size={22} aria-hidden="true" /></div>
            <div className="home-runtime-copy">
              <p className="home-kicker">{t("voice.setup")}</p>
              <h1 id="home-hero-title">{t("voice.missing")}</h1>
              <p>{localModelLabel(localModel, false)}{modelSize ? ` · ${modelSize}` : ""} · {instruction(true)}</p>
              {local?.busyModel && <p className="home-inline-note">{t("settings.localModelBusy", { model: localModelLabel(local.busyModel, false) })}</p>}
              {downloadPhaseText(local, t) && <p className="home-inline-note" role="status">{downloadPhaseText(local, t)}</p>}
              {local?.error && <p className="home-inline-error" role="alert">{humanDownloadError(local.error, t)}</p>}
              {local?.downloading && local.phase !== "verifying" && <progress className="home-download-progress" max={100} value={Math.max(0, Math.min(100, local.progress))} aria-label={t("voice.progress")} />}
              <div className="home-notice-actions">
                <button type="button" className="home-button home-button-primary" disabled={local?.downloading || Boolean(local?.busyModel)} onClick={() => void api.localModelDownload(localModel)}>
                  {local?.downloading ? (local.phase === "verifying" ? t("settings.localModelVerifying") : t("settings.localModelDownloading", { progress: numberFormat.format(local.progress) })) : local?.partial != null ? t("settings.localModelResume", { progress: numberFormat.format(local.partial) }) : local?.error ? t("history.retry") : t("voice.download")}
                </button>
                {local?.downloading && <button type="button" className="home-button home-button-secondary" onClick={() => void api.localModelCancelDownload()}>{t("common.cancel")}</button>}
              </div>
            </div>
          </div>
        ) : needsRecognitionSetup ? (
          <div className="home-runtime is-blocked">
            <div className="home-runtime-mark"><Sparkles size={22} aria-hidden="true" /></div>
            <div className="home-runtime-copy">
              <p className="home-kicker">{t("voice.setup")}</p>
              <h1 id="home-hero-title">{t("voice.configure")}</h1>
              <p>{settings.asrProvider === "seed-asr" ? t("voice.seed") : settings.asrProvider === "openai" ? t("voice.endpoint") : t("voice.service")}</p>
              <button type="button" className="home-button home-button-primary" onClick={props.goModelSettings}>{t("voice.go")} <ArrowUpRight size={15} aria-hidden="true" /></button>
            </div>
          </div>
        ) : (
          <>
            <p className="home-kicker">{t("voice.title")}</p>
            <h1 id="home-hero-title">{instruction(false)}</h1>
            <p className="home-hero-subtitle">{t(settings.autoPaste ? (isHold ? "voice.pasteHold" : "voice.paste") : (isHold ? "voice.historyHold" : "voice.history"))}</p>
          </>
        )}
      </section>

      <section className="home-section" aria-labelledby="home-input-title">
        <div className="home-section-heading">
          <h2 id="home-input-title">{t("voice.input")}</h2>
          <button type="button" className="home-control-link" onClick={hasPolishEndpoint ? props.goSettings : props.goModelSettings}>{t(hasPolishEndpoint ? "voice.adjust" : "voice.model")} <ArrowUpRight size={14} aria-hidden="true" /></button>
        </div>
        <div className="home-input-list">
          <button type="button" className="home-input-row" onClick={props.goSettings}>
            <span className="home-row-icon"><Mic size={17} aria-hidden="true" /></span><span className="home-row-label">{t("voice.device")}</span><span className="home-row-value">{settings.micDeviceId ? t("voice.selected") : t("voice.default")}</span><ArrowUpRight size={15} aria-hidden="true" />
          </button>
          <button type="button" className="home-input-row" onClick={props.goModelSettings}>
            <span className="home-row-icon"><AudioLines size={17} aria-hidden="true" /></span><span className="home-row-label">{t("voice.recognition")}</span><span className="home-row-value">{recognitionLabel(t, settings)}</span><ArrowUpRight size={15} aria-hidden="true" />
          </button>
          <div className="home-input-row home-input-row-static">
            <span className="home-row-icon"><Sparkles size={17} aria-hidden="true" /></span><span className="home-row-label">{t("home.polishMode")}</span><span className={`home-row-value${!hasPolishEndpoint ? " is-muted" : ""}`}>{polishStateText(t, settings)}</span>
            {hasPolishEndpoint ? <button type="button" role="switch" aria-checked={settings.polishEnabled} aria-label={t("home.polishMode")} disabled={polishSaving || props.recording} className={`home-switch${settings.polishEnabled ? " is-on" : ""}`} onClick={() => void togglePolishMode()}><span /></button> : null}
          </div>
          <button type="button" className="home-input-row" onClick={props.goRemoteMic}>
            <span className="home-row-icon"><Smartphone size={17} aria-hidden="true" /></span><span className="home-row-label">{t("voice.phone")}</span><span className="home-row-value">{settings.remoteMicEnabled ? t("home.polishModeOn") : t("voice.off")}</span><span className="home-row-action">{settings.remoteMicEnabled ? t("voice.view") : t("voice.connect")} <ArrowUpRight size={14} aria-hidden="true" /></span>
          </button>
        </div>
        {polishSaveError && <p className="home-inline-error" role="alert">{t("home.polishModeSaveError")}</p>}
      </section>

      <section className="home-bottom-grid">
        <div className="home-stats" aria-label={t("voice.stats")}>
          <div className="home-stat"><Clock3 size={16} aria-hidden="true" /><span><b>{fmtDuration(stats.durationMs, t)}</b><small>{t("voice.duration")}</small></span></div>
          <div className="home-stat"><Type size={16} aria-hidden="true" /><span><b>{numberFormat.format(stats.words)}</b><small>{t("voice.words")}</small></span></div>
          <div className="home-stat"><Gauge size={16} aria-hidden="true" /><span><b>{averageText}{averageText !== "—" && <em>{t("voice.unit")}</em>}</b><small>{averageText === "—" ? `${t("voice.speed")} · ${t("voice.pending")}` : t("voice.speed")}</small></span></div>
          <div className="home-stat"><Timer size={16} aria-hidden="true" /><span><b>{fmtDuration(saved, t)}</b><small>{t("voice.saved")}</small></span></div>
        </div>
        <button type="button" className="home-diagnosis-link" onClick={props.goDiagnosis}><span><Check size={16} aria-hidden="true" />{t("voice.diagnosis")}</span><ArrowUpRight size={15} aria-hidden="true" /></button>
      </section>
    </div>
  );
}

export { Home };
