import { useEffect, useId, useState } from "react";
import { api } from "../api";
import type { Translator } from "../i18n";
import type { RemoteMicInfo } from "../../../shared/types";
import "./RemoteMicPanel.css";

type LanAddress = NonNullable<RemoteMicInfo["lanAddresses"]>[number];
export type LanMicInfo = RemoteMicInfo;

/** 与 Android LanPairing 的原始链接格式一致，避免 URL 规范化掩盖旧链接或别名。 */
function isDirectLink(value: string): boolean {
  const match = /^https:\/\/(\d{1,3}(?:\.\d{1,3}){3}):([1-9]\d{0,4})\/\?t=[0-9a-fA-F]{32}#fp=[0-9a-fA-F]{64}$/.exec(value);
  if (!match || match[0] !== value || Number(match[2]) > 65535) return false;
  if (match[1] === "127.0.0.1") return true;
  const octets = match[1]!.split(".");
  const parts = octets.map(Number);
  if (parts.some((part, index) => part > 255 || String(part) !== octets[index])) return false;
  const [first, second = -1] = parts;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

/** 只展示主进程提供的局域网或 USB 直连二维码。 */
export function lanMicAddresses(info: LanMicInfo): LanAddress[] {
  if (!info.running || info.error || info.pairCode) return [];
  const usable = (item: LanAddress) => isDirectLink(item.url) && item.qrDataUrl.startsWith("data:image/png;base64,") && item.qrDataUrl.length > 22;
  const addresses = (info.lanAddresses ?? []).filter(usable);
  if (addresses.length) return addresses.filter((item, index) => addresses.findIndex((other) => other.url === item.url) === index);
  const fallback = { address: "", label: "", url: info.url, qrDataUrl: info.qrDataUrl };
  if (!usable(fallback)) return [];
  fallback.address = new URL(fallback.url).host;
  fallback.label = fallback.address;
  return [fallback];
}

interface ConnectionProps { t: Translator; remote: LanMicInfo | null; failed?: boolean }

/** 与真实 IPC 订阅分离，便于验证生产连接视图的二维码、链接及各状态。 */
export function RemoteMicConnectionView({ t, remote, failed = false }: ConnectionProps) {
  const prefix = useId();
  const [selectedUrl, setSelectedUrl] = useState("");
  const [copyResult, setCopyResult] = useState<{ text: string; ok: boolean } | null>(null);
  const addresses = remote ? lanMicAddresses(remote) : [];
  const selected = addresses.find((item) => item.url === selectedUrl)
    ?? addresses.find((item) => item.url === remote?.url) ?? addresses[0];
  const unavailable = failed || Boolean(remote?.error) || Boolean(remote?.running && !selected);
  const endpoint = selected && new URL(selected.url);
  const command = endpoint?.hostname === "127.0.0.1" ? `adb reverse tcp:${endpoint.port} tcp:${endpoint.port}` : "";
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyResult({ text, ok: true });
    } catch {
      setCopyResult({ text, ok: false });
    }
  };
  return (
    <div className="remote-mic-panel__lan">
      <div className="remote-mic-panel__detail">{t(command ? "remoteMic.usb" : "settings.remoteMicModeLan")}</div>
      {unavailable && <div className="remote-mic-panel__error remote-mic-panel__service-error" role="alert">{t("remoteMic.unavailable")}</div>}
      {!selected && !unavailable && <p className="remote-mic-panel__detail" role="status">{t("remoteMic.starting")}</p>}
      {selected && (
        <>
          {addresses.length > 1 && (
            <div className="remote-mic-panel__address">
              <label htmlFor={prefix + "-address"}>{t("remoteMic.address")}</label>
              <select id={prefix + "-address"} className="remote-mic-panel__input" value={selected.url} onChange={(event) => setSelectedUrl(event.target.value)}>
                {addresses.map((item) => <option key={item.url} value={item.url}>{item.label || item.address}{item.label && !item.label.includes(item.address) ? " · " + item.address : ""}</option>)}
              </select>
            </div>
          )}
          {command && (
            <div className="remote-mic-panel__link">
              <label htmlFor={prefix + "-command"}>{t("remoteMic.usbSteps")}</label>
              <input id={prefix + "-command"} className="selectable remote-mic-panel__input" readOnly value={command} />
              <button type="button" className="remote-mic-panel__button remote-mic-panel__button--secondary" onClick={() => void copy(command)}>{t("remoteMic.copyCommand")}</button>
              {copyResult?.text === command && <span className="remote-mic-panel__detail" role="status">{t(copyResult.ok ? "remoteMic.commandCopied" : "remoteMic.commandCopyFailed")}</span>}
            </div>
          )}
          <div className="remote-mic-panel__connection">
            <img src={selected.qrDataUrl} alt={t("settings.remoteMicScan")} className="remote-mic-panel__qr" />
            <div className="remote-mic-panel__instructions">
              <div className="remote-mic-panel__scan-title">{t("settings.remoteMicScan")}</div>
              {!command && <div>{t("settings.remoteMicSteps")}</div>}
              <div className="remote-mic-panel__status" role="status">
                <span className={"remote-mic-panel__status-dot" + (remote && remote.clients > 0 ? " remote-mic-panel__status-dot--connected" : "")} aria-hidden="true" />
                {remote && remote.clients > 0 ? t("settings.remoteMicConnected", { n: String(remote.clients) }) : t("settings.remoteMicWaiting")}
              </div>
            </div>
          </div>
          <div className="remote-mic-panel__link">
            <label htmlFor={prefix + "-link"}>{t("remoteMic.link")}</label>
            <textarea id={prefix + "-link"} className="selectable remote-mic-panel__url" rows={3} readOnly value={selected.url} spellCheck={false} />
            <button type="button" className="remote-mic-panel__button remote-mic-panel__button--secondary" onClick={() => void copy(selected.url)}>{t("remoteMic.copy")}</button>
            {copyResult?.text === selected.url && <span className="remote-mic-panel__detail" role="status">{t(copyResult.ok ? "remoteMic.copied" : "remoteMic.copyFailed")}</span>}
            <p className="remote-mic-panel__detail">{t("remoteMic.copyHint")}</p>
          </div>
        </>
      )}
      <details className="remote-mic-panel__help" open={unavailable || undefined}>
        <summary>{t("remoteMic.troubleshoot")}</summary>
        {!command && <p>{t("remoteMic.network")}</p>}
        <p>{t("remoteMic.permissions")}</p>
        <p>{t("remoteMic.certificate")}</p>
      </details>
    </div>
  );
}

export function RemoteMicConnection({ t, enabled }: { t: Translator; enabled: boolean }) {
  const [remote, setRemote] = useState<LanMicInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setRemote(null);
    setFailed(false);
    if (!enabled) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = api.onRemoteMic((info) => {
      receivedUpdate = true;
      if (active) { setRemote(info); setFailed(false); }
    });
    void api.remoteMicInfo().then((info) => {
      if (active && !receivedUpdate) setRemote(info);
    }).catch(() => {
      if (active && !receivedUpdate) setFailed(true);
    });
    return () => { active = false; unsubscribe(); };
  }, [enabled]);
  return enabled ? <RemoteMicConnectionView t={t} remote={remote} failed={failed} /> : null;
}
