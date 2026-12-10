import { Smartphone } from "lucide-react";
import { api } from "../api";
import type { Translator } from "../i18n";
import type { Settings } from "../../../shared/types";
import { downloadPhaseText, downloadingLabel, humanDownloadError } from "../lib/downloadError";
import { useLocalModelStatus } from "../lib/useLocalModelStatus";
import { localModelLabel } from "../lib/modelLabel";
import { RemoteMicConnection } from "./RemoteMicConnection";
import { Toggle } from "./Toggle";
import "./RemoteMicPanel.css";

export interface RemoteMicPanelProps {
  t: Translator;
  s: Settings;
  update: (patch: Partial<Settings>) => void;
  variant?: "home" | "settings";
}

/** 首页与设置共用的手机麦克风控件；挂载只读取状态，由用户操作开关启停服务。 */
export function RemoteMicPanel({ t, s, update, variant = "settings" }: RemoteMicPanelProps) {
  // 离线通道没模型时，扫码前就地提示并提供原有下载、续传、取消入口。
  const localModel = s.localModel || "sensevoice-small";
  const [local, setLocal] = useLocalModelStatus(localModel, s.remoteMicEnabled && s.asrProvider === "local");
  const needsModel = s.remoteMicEnabled && s.asrProvider === "local" && local !== null && !local.downloaded;
  const phaseText = downloadPhaseText(local, t);

  return (
    <div className={"remote-mic-panel remote-mic-panel--" + variant}>
      <div className="remote-mic-panel__header">
        {variant === "home" && (
          <span className="remote-mic-panel__icon" aria-hidden="true">
            <Smartphone size={22} strokeWidth={1.6} />
          </span>
        )}
        <div className="remote-mic-panel__toggle">
          <Toggle
            label={t("settings.remoteMic")}
            hint={t("settings.remoteMicHint")}
            value={s.remoteMicEnabled}
            onChange={(value) => update({ remoteMicEnabled: value, remoteMicMode: "lan" })}
          />
        </div>
      </div>
      {needsModel && (
        <div className="remote-mic-panel__model">
          <div className="remote-mic-panel__model-header">
            <span>{t("settings.remoteMicNoModel")}</span>
            <div className="remote-mic-panel__actions">
              <button
                type="button"
                className="remote-mic-panel__button"
                disabled={Boolean(local?.downloading) || Boolean(local?.busyModel)}
                onClick={() => void api.localModelDownload(localModel).then(setLocal)}
              >
                {local?.downloading
                  ? downloadingLabel(local, t)
                  : local?.partial != null
                    ? t("settings.localModelResume", { progress: String(local.partial) })
                    : t("settings.localModelDownload")}
              </button>
              {local?.downloading && (
                <button
                  type="button"
                  className="remote-mic-panel__button remote-mic-panel__button--secondary"
                  onClick={() => void api.localModelCancelDownload()}
                >
                  {t("common.cancel")}
                </button>
              )}
            </div>
          </div>
          {local?.busyModel && (
            <div className="remote-mic-panel__detail">
              {t("settings.localModelBusy", { model: localModelLabel(local.busyModel, false) })}
            </div>
          )}
          {local?.downloading && (
            <div
              className="remote-mic-panel__progress"
              role="progressbar"
              aria-label={t("settings.localModelDownload")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={local.progress}
            >
              <div className="remote-mic-panel__progress-fill" style={{ width: local.progress + "%" }} />
            </div>
          )}
          {phaseText && <div className="remote-mic-panel__detail" role="status">{phaseText}</div>}
          {local?.error && !local.downloading && (
            <div className="remote-mic-panel__error" role="alert">{humanDownloadError(local.error, t)}</div>
          )}
        </div>
      )}
      <RemoteMicConnection t={t} enabled={s.remoteMicEnabled} />
    </div>
  );
}
