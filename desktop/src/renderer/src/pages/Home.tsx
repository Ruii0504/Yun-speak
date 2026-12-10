import { useEffect, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  AudioLines,
  Clock3,
  Download,
  Gauge,
  Languages,
  MessageCircleQuestion,
  Smartphone,
  Timer,
  Type,
} from "lucide-react";
import { api } from "../api";
import type { Translator } from "../i18n";
import type { Settings, Stats } from "../../../shared/types";
import { FIRERED_CTC, SENSEVOICE } from "../../../shared/localModels";
import { legacySavedMs } from "../../../shared/stats";
import { downloadPhaseText, humanDownloadError } from "../lib/downloadError";
import { fmtDuration } from "../lib/format";
import { useLocalModelStatus } from "../lib/useLocalModelStatus";
import { localModelLabel } from "../lib/modelLabel";
import { seedCredentialError } from "../lib/recognitionConfig";
import { shortcutLabel, type ShortcutMap } from "./settings/prototypeTypes";
import "./home.css";

function Home(props: {
  t: Translator;
  settings: Settings;
  doubaoReady: boolean;
  stats: Stats;
  goSettings: () => void;
  goDiagnosis: () => void;
  diagnosisArmed: boolean;
  recording: boolean;
  goRemoteMic: () => void;
  goModelSettings: () => void;
  update: (patch: Partial<Settings>) => void;
  setQuietMode: (enabled: boolean) => Promise<void>;
  setPolishEnabled: (enabled: boolean) => Promise<void>;
  remoteMic?: ReactNode;
  shortcuts: ShortcutMap;
  /** 由真实统计来源提供；缺省时不从累计字数和时长推算。 */
  averageDictationSpeed?: number | null;
}) {
  const { t, settings, stats } = props;
  const [quietSaving, setQuietSaving] = useState(false);
  const [quietSaveError, setQuietSaveError] = useState(false);
  const toggleQuietMode = async (): Promise<void> => {
    if (quietSaving || props.recording) return;
    setQuietSaving(true);
    setQuietSaveError(false);
    try { await props.setQuietMode(!settings.quietMode); }
    catch { setQuietSaveError(true); }
    finally { setQuietSaving(false); }
  };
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
  // 延续主进程累计值，并兼容没有 savedMs 的旧版统计。
  const saved = Math.round(stats.savedMs ?? legacySavedMs(stats.words, settings.uiLanguage));
  const averageSpeed = props.averageDictationSpeed;
  const hasAverageSpeed = typeof averageSpeed === "number" && Number.isFinite(averageSpeed) && averageSpeed >= 0;
  const numberFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });

  const [modelSize, setModelSize] = useState("");
  const localModel = settings.localModel || SENSEVOICE;
  const isLocal = settings.asrProvider === "local";
  const [local] = useLocalModelStatus(localModel, isLocal);
  useEffect(() => {
    if (!isLocal) return;
    let active = true;
    setModelSize("");
    void api.localModels().then(
      (models) => {
        if (active) setModelSize(models.find((model) => model.id === localModel)?.size ?? "");
      },
      () => {
        if (active) setModelSize("");
      },
    );
    return () => { active = false; };
  }, [isLocal, localModel]);
  const needsModel = isLocal && local !== null && !local.downloaded;
  const downloadPhase = downloadPhaseText(local, t);
  const needsRecognitionSetup = !isLocal && settings.asrProvider !== "chatgpt" &&
    !(settings.asrProvider === "seed-asr" ? !seedCredentialError(settings) : settings.asrProvider === "openai"
      ? Boolean(settings.asrBaseUrl.trim() && settings.asrModel.trim())
      : props.doubaoReady);

  return (
    <div className="qs-home">
      <header className="home-heading">
        <p className="home-eyebrow">让表达，轻一点</p>
        <h1>在公司<span className="home-title-accent">轻说</span></h1>
        <p className="home-intro">少一点敲打，多一点自然表达。把注意力留给眼前的工作。</p>
      </header>

      <section className={`home-quiet-control${settings.quietMode ? " is-active" : ""}`} aria-label={t("home.quietMode")}>
        <div className="home-quiet-copy">
          <span className="home-quiet-title">{t("home.quietMode")}</span>
          <p id="quiet-mode-hint">{t("home.quietModeHint")}</p>
          {quietSaveError && <p role="alert">{t("home.quietModeSaveError")}</p>}
        </div>
        <div className="home-quiet-action">
          <span aria-hidden="true">{t(settings.quietMode ? "home.quietModeOn" : "home.quietModeOff")}</span>
          <button
            type="button"
            role="switch"
            aria-label={t("home.quietMode")}
            aria-describedby="quiet-mode-hint"
            aria-checked={settings.quietMode}
            className="home-quiet-switch"
            disabled={quietSaving || props.recording}
            aria-busy={quietSaving}
            onClick={() => void toggleQuietMode()}
          >
            <span />
          </button>
        </div>
      </section>

      <section className={`home-quiet-control${settings.polishEnabled && hasPolishEndpoint ? " is-active" : ""}`} aria-label={t("home.polishMode")}>
        <div className="home-quiet-copy">
          <span className="home-quiet-title">{t("home.polishMode")}</span>
          <p id="polish-mode-hint">{t("home.polishModeHint")}</p>
          {!hasPolishEndpoint && (
            <p id="polish-mode-setup">
              {t("home.polishSetupHint")}{" "}
              <button type="button" className="home-control-link" onClick={props.goModelSettings}>
                {t("home.polishSetupAction")}
              </button>
            </p>
          )}
          {polishSaveError && <p role="alert">{t("home.polishModeSaveError")}</p>}
        </div>
        <div className="home-quiet-action">
          <span aria-hidden="true">{t(settings.polishEnabled && !hasPolishEndpoint ? "home.polishSetupStatus" : settings.polishEnabled ? "home.quietModeOn" : "home.quietModeOff")}</span>
          <button
            type="button"
            role="switch"
            aria-label={t("home.polishMode")}
            aria-describedby={hasPolishEndpoint ? "polish-mode-hint" : "polish-mode-hint polish-mode-setup"}
            aria-checked={settings.polishEnabled}
            className="home-quiet-switch"
            disabled={polishSaving || props.recording}
            aria-busy={polishSaving}
            onClick={() => void togglePolishMode()}
          >
            <span />
          </button>
        </div>
      </section>

      <section className="home-quiet-control" aria-label="识别问题诊断">
        <div className="home-quiet-copy">
          <span className="home-quiet-title">识别问题诊断</span>
          <p>{props.diagnosisArmed ? "已开启一次诊断采集。请用普通录音热键或手机录音，单次最多 120 秒；这次仅本地保存。" : "采集一段本地录音，回听原音与增强效果，按需对照识别结果。"}</p>
        </div>
        <button type="button" className="home-button home-button-secondary" onClick={props.goDiagnosis}>{props.diagnosisArmed ? "查看采集状态" : "打开诊断"}<ArrowUpRight size={15} aria-hidden="true" /></button>
      </section>

      <div className="home-layout">
        <section className="home-modes" aria-label="语音模式">
          <article className="home-mode home-mode-current" aria-labelledby="home-dictation-title">
            <div className="home-mode-content">
              <span className="home-mode-icon"><AudioLines size={22} strokeWidth={1.7} aria-hidden="true" /></span>
              <div className="home-mode-copy">
                <h2 id="home-dictation-title">口述</h2>
                <p>{settings.autoPaste ? "说出想法，文字落在光标处。" : "说出想法，文字保存在历史记录。"}</p>
              </div>
            </div>
            <div className="home-mode-footer home-hold-hint">
              <span>按住说话</span>
              <kbd className="home-hotkey">{shortcutLabel(props.shortcuts.dictation)}</kbd>
            </div>
          </article>

          <article className="home-mode home-mode-upcoming" aria-labelledby="home-translation-title">
            <div className="home-mode-content">
              <span className="home-mode-icon"><Languages size={22} strokeWidth={1.7} aria-hidden="true" /></span>
              <div className="home-mode-copy">
                <h2 id="home-translation-title">翻译</h2>
                <p>用熟悉的语言说，让表达跨越语言。</p>
              </div>
            </div>
            <div className="home-mode-footer home-planned-shortcut">
              <kbd className="home-hotkey">{shortcutLabel(props.shortcuts.translation)}</kbd>
            </div>
          </article>

          <article className="home-mode home-mode-upcoming" aria-labelledby="home-question-title">
            <div className="home-mode-content">
              <span className="home-mode-icon"><MessageCircleQuestion size={22} strokeWidth={1.7} aria-hidden="true" /></span>
              <div className="home-mode-copy">
                <h2 id="home-question-title">问任何问题</h2>
                <p>把问题说出来，为思路找到新方向。</p>
              </div>
            </div>
            <div className="home-mode-footer home-planned-shortcut">
              <kbd className="home-hotkey">{shortcutLabel(props.shortcuts.question)}</kbd>
            </div>
          </article>
        </section>

        <aside className="home-stats" aria-label="口述统计">
          <dl className="home-stat-list">
            <div className="home-stat" title="口述时长">
              <dt><Clock3 size={18} aria-hidden="true" /><span className="sr-only">口述时长</span></dt>
              <dd>{fmtDuration(stats.durationMs, t)}</dd>
            </div>
            <div className="home-stat" title="字数">
              <dt><Type size={18} aria-hidden="true" /><span className="sr-only">字数</span></dt>
              <dd>{numberFormat.format(stats.words)}<span className="home-stat-unit">字</span></dd>
            </div>
            <div className="home-stat" title={hasAverageSpeed ? "平均口述速度" : "平均口述速度：待接入"}>
              <dt><Gauge size={18} aria-hidden="true" /><span className="sr-only">平均口述速度</span></dt>
              <dd>
                {hasAverageSpeed ? numberFormat.format(averageSpeed) : "—"}
                {hasAverageSpeed && <span className="home-stat-unit">字 / 分钟</span>}
              </dd>
            </div>
            <div className="home-stat" title={t("home.stat.savedHint")}>
              <dt><Timer size={18} aria-hidden="true" /><span className="sr-only">节省时间</span></dt>
              <dd>{fmtDuration(saved, t)}</dd>
            </div>
          </dl>
        </aside>

        {needsModel && (
          <section className="home-notice" aria-labelledby="home-model-title">
            <div className="home-notice-heading">
              <Download size={18} aria-hidden="true" />
              <h2 id="home-model-title">{t("home.model.title")}</h2>
            </div>
            <p>{t("home.model.desc", { size: modelSize })}</p>
            {!local?.downloading && (
              <>
                <p className="home-notice-detail">{t("home.model.pickHint")}</p>
                <div className="home-model-options" role="group" aria-label="选择本地识别模型">
                  {[
                    { id: SENSEVOICE, label: t("home.model.optSense") },
                    { id: FIRERED_CTC, label: t("home.model.optFire") },
                  ].map((model) => (
                    <button
                      type="button"
                      key={model.id}
                      className="home-model-option"
                      aria-pressed={localModel === model.id}
                      onClick={() => props.update({ localModel: model.id })}
                    >
                      {model.label}
                    </button>
                  ))}
                </div>
              </>
            )}
            {local?.busyModel && (
              <p className="home-notice-detail">
                {t("settings.localModelBusy", { model: localModelLabel(local.busyModel, false) })}
              </p>
            )}
            {downloadPhase && <p className="home-notice-detail" role="status">{downloadPhase}</p>}
            {local?.error && <p className="home-download-error" role="alert">{humanDownloadError(local.error, t)}</p>}
            {local?.downloading && local.phase !== "verifying" && (
              <progress className="home-download-progress" max={100} value={Math.max(0, Math.min(100, local.progress))} aria-label="模型下载进度" />
            )}
            <div className="home-notice-actions">
              <button
                type="button"
                className="home-button home-button-primary"
                disabled={local?.downloading || Boolean(local?.busyModel)}
                onClick={() => void api.localModelDownload(localModel)}
              >
                {local?.downloading
                  ? local.phase === "verifying"
                    ? t("settings.localModelVerifying")
                    : `${Math.round(local.progress)}%`
                  : local?.partial != null
                    ? t("settings.localModelResume", { progress: String(local.partial) })
                    : t("home.model.button")}
              </button>
              {local?.downloading && (
                <button type="button" className="home-button home-button-secondary" onClick={() => void api.localModelCancelDownload()}>
                  {t("common.cancel")}
                </button>
              )}
            </div>
          </section>
        )}

        {needsRecognitionSetup && (
          <section className="home-notice home-activation" aria-labelledby="home-activation-title">
            <div>
              <div className="home-notice-heading">
                <AlertCircle size={18} aria-hidden="true" />
                <h2 id="home-activation-title">
                  {(settings.asrProvider === "openai" || settings.asrProvider === "seed-asr") ? "配置语音识别服务" : t("home.activate.title")}
                </h2>
              </div>
              <p>{settings.asrProvider === "seed-asr" ? "请先在设置中保存官方 Seed-ASR 凭证并测试连接。" : settings.asrProvider === "openai" ? "填写服务地址与 API Key 后，即可开始口述。" : t("home.activate.desc")}</p>
            </div>
            <button
              type="button"
              className="home-button home-button-primary"
              onClick={(settings.asrProvider === "openai" || settings.asrProvider === "seed-asr") ? props.goModelSettings : () => void api.activateDoubao()}
            >
              {(settings.asrProvider === "openai" || settings.asrProvider === "seed-asr") ? "前往设置" : t("home.activate.button")}
            </button>
          </section>
        )}

        <section className="home-phone" aria-labelledby="home-phone-title">
          <div className="home-phone-heading">
            <span className="home-phone-icon"><Smartphone size={22} strokeWidth={1.6} aria-hidden="true" /></span>
            <div>
              <h2 id="home-phone-title">用手机当麦克风</h2>
              <p>连接手机，用更舒服的姿势开口。</p>
            </div>
          </div>
          <div className="home-phone-content">
            {props.remoteMic ?? (
              <button type="button" className="home-button home-button-secondary" onClick={props.goRemoteMic}>
                连接手机麦克风 <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
export { Home };

