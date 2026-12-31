import { useTranslation } from "../../TranslationContext";
import { useId, type ReactNode } from "react";
import { AudioLines, Info, RefreshCw } from "lucide-react";
import { RemoteMicConnection } from "../../components/RemoteMicConnection";
import type { PrototypeAudioState } from "./prototypeTypes";
import { useMicrophonePreferences } from "./useMicrophonePreferences";
import "./AudioPreferencesSection.css";

interface AudioProps {
  value: PrototypeAudioState;
  onChange: (value: PrototypeAudioState) => void | Promise<void>;
}

export function RemoteAudioControls({ value, onChange }: AudioProps) {
  const t = useTranslation();
  const prefix = useId();
  return (
    <div className="qs-audio-remote">
      <div className="qs-settings-row">
        <div className="qs-audio-label"><span id={prefix + "-remote"}>{t("settings.remoteMic")}</span><span className="qs-settings-info" tabIndex={0} aria-label={t("ui.phoneHelp")} title={t("settings.remoteMicHint")}><Info size={15} aria-hidden="true" /></span></div>
        <button type="button" className="qs-audio-switch" role="switch" aria-checked={value.remoteEnabled} aria-labelledby={prefix + "-remote"} onClick={() => onChange({ ...value, remoteEnabled: !value.remoteEnabled, remoteMode: "lan" })}><span /></button>
      </div>
      <RemoteMicConnection t={t} enabled={value.remoteEnabled} />
    </div>
  );
}

export function AudioPreferencesSection({ value, onChange, remoteMic }: AudioProps & { remoteMic?: ReactNode }) {
  const t = useTranslation();
  const prefix = useId();
  const microphone = useMicrophonePreferences(value, onChange);
  const { devices, deviceStatus, deviceError, error, phase, level, isDictating } = microphone;
  const pending = phase === "saving" || phase === "starting" || phase === "stopping";
  const unknownDevice = Boolean(value.deviceId && !devices.some(device => device.deviceId === value.deviceId));
  const needsStop = phase === "testing" || phase === "stopError";
  const message = error || deviceError || (deviceStatus === "ready" && unknownDevice
    ? t("ui.unavailable")
    : "");
  const buttonLabel = phase === "saving" ? t("diagnosis.legacy.saving") : phase === "starting" ? t("ui.starting") : phase === "stopping" ? t("ui.stopping") : phase === "stopError" ? t("ui.retryStop") : phase === "testing" ? t("ui.stopTest") : t("ui.test");
  const status = phase === "saving" ? t("ui.savingMic")
    : phase === "starting" ? t("ui.requestingMic")
    : phase === "stopping" ? t("ui.stoppingMic")
    : phase === "testing" ? level === null ? t("ui.waitingMic") : level === 0 ? t("ui.silent") : t("ui.speak")
    : isDictating ? t("ui.dictating")
    : deviceStatus === "loading" ? t("ui.loadingMics")
    : deviceStatus === "ready" && !devices.length ? t("ui.noMics")
    : "";
  const percent = level === null ? 0 : Math.round(level * 100);

  return (
    <section className="qs-settings-section" id="settings-audio" aria-labelledby="settings-audio-heading">
      <h2 className="qs-settings-section-heading" id="settings-audio-heading"><AudioLines size={19} aria-hidden="true" />{t("ui.audio")}</h2>
      <div className="qs-audio-computer">
        <div className="qs-settings-row qs-audio-device-row" aria-busy={pending || deviceStatus === "loading"}>
          <label htmlFor={prefix + "-device"}>{t("ui.mic")}</label>
          <div className="qs-audio-device-controls">
            <select
              id={prefix + "-device"}
              className="qs-settings-input qs-audio-device"
              value={value.deviceId}
              disabled={pending || deviceStatus === "loading"}
              aria-describedby={prefix + "-help" + (message ? " " + prefix + "-error" : "")}
              aria-invalid={Boolean(message)}
              onChange={event => { void microphone.selectDevice(event.target.value); }}
            >
              <option value="">{t("ui.defaultMic")}</option>
              {unknownDevice && <option value={value.deviceId} disabled>{deviceStatus === "loading" ? t("ui.findingMic") : deviceStatus === "error" ? t("ui.readMicFailed") : t("ui.selectMic")}</option>}
              {devices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || t("ui.unnamedMic", { id: device.deviceId.slice(0, 8) })}</option>)}
            </select>
            <button
              type="button"
              className="qs-settings-button qs-audio-refresh"
              aria-label={t("ui.refreshMics")}
              title={t("ui.refreshMics")}
              disabled={pending || needsStop || deviceStatus === "loading"}
              onClick={() => { void microphone.refreshDevices(); }}
            ><RefreshCw size={16} aria-hidden="true" /></button>
            <button
              type="button"
              className="qs-settings-button qs-settings-button--primary qs-audio-test"
              disabled={pending || isDictating || (!needsStop && (deviceStatus === "loading" || deviceStatus === "error" || unknownDevice))}
              aria-pressed={needsStop}
              aria-describedby={prefix + "-status"}
              onClick={() => { void microphone.toggleTest(); }}
            >{buttonLabel}</button>
          </div>
        </div>
        <p className="qs-audio-help" id={prefix + "-help"}>{t("ui.micHelp")}</p>
        <p className="qs-audio-status" id={prefix + "-status"} role="status">{status}</p>
        {phase === "testing" && (
          <div className="qs-audio-level">
            <span className="qs-audio-level-label" id={prefix + "-level"}>{t("ui.level")}</span>
            <meter aria-labelledby={prefix + "-level"} min={0} max={100} value={percent} aria-valuetext={level === null ? t("ui.waitingLevel") : `${percent}%`} />
            <span className="qs-audio-level-value" aria-hidden="true">{level === null ? "—" : `${percent}%`}</span>
          </div>
        )}
        {message && <p className="qs-audio-error" id={prefix + "-error"} role="alert">{message}</p>}
      </div>
      {remoteMic !== undefined ? remoteMic : <RemoteAudioControls value={value} onChange={onChange} />}
    </section>
  );
}
