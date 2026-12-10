import { useId, type ReactNode } from "react";
import { AudioLines, Info, RefreshCw } from "lucide-react";
import { RemoteMicConnection } from "../../components/RemoteMicConnection";
import { getT } from "../../i18n";
import type { PrototypeAudioState } from "./prototypeTypes";
import { useMicrophonePreferences } from "./useMicrophonePreferences";
import "./AudioPreferencesSection.css";

interface AudioProps {
  value: PrototypeAudioState;
  onChange: (value: PrototypeAudioState) => void | Promise<void>;
}

export function RemoteAudioControls({ value, onChange }: AudioProps) {
  const prefix = useId();
  return (
    <div className="qs-audio-remote">
      <div className="qs-settings-row">
        <div className="qs-audio-label"><span id={prefix + "-remote"}>手机麦克风</span><span className="qs-settings-info" tabIndex={0} aria-label="手机连接方式说明" title="手机与电脑连接同一局域网，用轻说安卓 App 扫码。"><Info size={15} aria-hidden="true" /></span></div>
        <button type="button" className="qs-audio-switch" role="switch" aria-checked={value.remoteEnabled} aria-labelledby={prefix + "-remote"} onClick={() => onChange({ ...value, remoteEnabled: !value.remoteEnabled, remoteMode: "lan" })}><span /></button>
      </div>
      <RemoteMicConnection t={getT("zh-CN", "zh-CN")} enabled={value.remoteEnabled} />
    </div>
  );
}

export function AudioPreferencesSection({ value, onChange, remoteMic }: AudioProps & { remoteMic?: ReactNode }) {
  const prefix = useId();
  const microphone = useMicrophonePreferences(value, onChange);
  const { devices, deviceStatus, deviceError, error, phase, level, isDictating } = microphone;
  const pending = phase === "saving" || phase === "starting" || phase === "stopping";
  const unknownDevice = Boolean(value.deviceId && !devices.some(device => device.deviceId === value.deviceId));
  const needsStop = phase === "testing" || phase === "stopError";
  const message = error || deviceError || (deviceStatus === "ready" && unknownDevice
    ? "所选麦克风不可用，请检查连接或重新选择。"
    : "");
  const buttonLabel = phase === "saving" ? "保存中…" : phase === "starting" ? "启动中…" : phase === "stopping" ? "停止中…" : phase === "stopError" ? "重试停止" : phase === "testing" ? "停止测试" : "测试";
  const status = phase === "saving" ? "正在保存麦克风设置…"
    : phase === "starting" ? "正在检查设备并请求麦克风访问…"
    : phase === "stopping" ? "正在停止麦克风测试…"
    : phase === "testing" ? level === null ? "等待麦克风声级数据…" : level === 0 ? "未检测到声音，请对着麦克风说话。" : "请说话，观察输入声级。"
    : isDictating ? "正在处理口述，结束后可测试麦克风。"
    : deviceStatus === "loading" ? "正在读取麦克风列表…"
    : deviceStatus === "ready" && !devices.length ? "未发现麦克风，请检查连接及系统权限后刷新，或测试系统默认设备。"
    : "";
  const percent = level === null ? 0 : Math.round(level * 100);

  return (
    <section className="qs-settings-section" id="settings-audio" aria-labelledby="settings-audio-heading">
      <h2 className="qs-settings-section-heading" id="settings-audio-heading"><AudioLines size={19} aria-hidden="true" />音频</h2>
      <div className="qs-audio-computer">
        <div className="qs-settings-row qs-audio-device-row" aria-busy={pending || deviceStatus === "loading"}>
          <label htmlFor={prefix + "-device"}>麦克风</label>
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
              <option value="">系统默认麦克风</option>
              {unknownDevice && <option value={value.deviceId} disabled>{deviceStatus === "loading" ? "正在查找已选麦克风…" : deviceStatus === "error" ? "无法读取已选麦克风，请刷新" : "所选麦克风不可用，请重新选择"}</option>}
              {devices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || `未命名麦克风（${device.deviceId.slice(0, 8)}）`}</option>)}
            </select>
            <button
              type="button"
              className="qs-settings-button qs-audio-refresh"
              aria-label="刷新麦克风列表"
              title="刷新麦克风列表"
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
        <p className="qs-audio-help" id={prefix + "-help"}>选择输入设备，测试实时声级，15 秒后自动停止。</p>
        <p className="qs-audio-status" id={prefix + "-status"} role="status">{status}</p>
        {phase === "testing" && (
          <div className="qs-audio-level">
            <span className="qs-audio-level-label" id={prefix + "-level"}>输入声级</span>
            <meter aria-labelledby={prefix + "-level"} min={0} max={100} value={percent} aria-valuetext={level === null ? "等待声级数据" : `${percent}%`} />
            <span className="qs-audio-level-value" aria-hidden="true">{level === null ? "—" : `${percent}%`}</span>
          </div>
        )}
        {message && <p className="qs-audio-error" id={prefix + "-error"} role="alert">{message}</p>}
      </div>
      <div className="qs-settings-row">
        <span id={prefix + "-quiet-echo"}>轻声回声消除</span>
        <button type="button" className="qs-audio-switch" role="switch" aria-checked={value.quietEchoCancellation !== false} aria-labelledby={prefix + "-quiet-echo"} aria-describedby={prefix + "-quiet-hint"} disabled={pending || needsStop} onClick={() => { void Promise.resolve(onChange({ ...value, quietEchoCancellation: value.quietEchoCancellation === false })).catch(() => undefined); }}><span /></button>
      </div>
      <p className="qs-audio-help" id={prefix + "-quiet-hint"}>只影响下一次轻声录音，默认开启。可分别在耳机和扬声器播放环境中对照效果，普通模式保持原设置。</p>
      {remoteMic !== undefined ? remoteMic : <RemoteAudioControls value={value} onChange={onChange} />}
    </section>
  );
}
