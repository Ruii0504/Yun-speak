import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { getT } from "./i18n";
import type { StatusPayload, UiLanguage } from "../../shared/types";
import { panelStageText } from "./lib/voiceStage";
import { useCaptionTypewriter } from "./lib/captionTypewriter";
import "./global.css";

const BAR_COUNT = 5;
const CAPTION_LINE_PX = 19;
const MIC_SILENT_PEAK = 0.003;
const MIC_SILENT_HINT_MS = 1500;

/** 贴屏幕顶部或底部居中的悬浮条，消费真实阶段、partial 和电平。 */
function Panel() {
  const [panel, setPanel] = useState<{ status: StatusPayload; exiting: boolean } | null>(null);
  const status = panel?.status;
  const exiting = panel?.exiting ?? false;
  const [levels, setLevels] = useState<number[]>(() => new Array(BAR_COUNT).fill(0.08));
  const [lang, setLang] = useState<{ ui: UiLanguage; system: string }>({ ui: "system", system: "zh-CN" });
  const [captionLines, setCaptionLines] = useState(3);
  const [panelPosition, setPanelPosition] = useState<"auto" | "top" | "bottom">("auto");
  const [captionOverflow, setCaptionOverflow] = useState(false);
  const [releaseMark, setReleaseMark] = useState(false);
  const levelRef = useRef(0);
  const captionRef = useRef<HTMLDivElement | null>(null);
  const previousState = useRef<StatusPayload["state"] | null>(null);
  const [micSilent, setMicSilent] = useState(false);
  const recStartRef = useRef(0);
  const maxLevelRef = useRef(0);

  useEffect(() => {
    void api.init().then(data => {
      setLang({ ui: data.settings.uiLanguage, system: data.systemLocale });
      setCaptionLines(data.settings.captionLines || 3);
      setPanelPosition(data.settings.panelPosition || "auto");
    });
    const offSettings = api.onSettings(({ settings }) => {
      setLang(prev => ({ ...prev, ui: settings.uiLanguage }));
      setCaptionLines(settings.captionLines || 3);
      setPanelPosition(settings.panelPosition || "auto");
    });
    const offStatus = api.onStatus(payload => {
      if (payload.state === "idle" && !payload.partial) {
        setPanel(prev => prev && { ...prev, exiting: true });
      } else {
        setPanel({ status: payload, exiting: false });
      }
    });
    const offLevel = api.onLevel(level => {
      levelRef.current = level;
      if (level > maxLevelRef.current) maxLevelRef.current = level;
    });
    return () => { offSettings(); offStatus(); offLevel(); };
  }, []);

  useEffect(() => {
    if (!exiting) return;
    const timer = window.setTimeout(() => {
      setPanel(prev => prev?.exiting ? null : prev);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [exiting]);

  const quietMode = status?.quietMode ?? false;
  const recording = status?.state === "recording" || status?.state === "connecting";
  const working = status?.state === "transcribing" || status?.state === "polishing";
  const { shownText, reducedMotion } = useCaptionTypewriter(status?.partial ?? "", status?.state ?? "idle", exiting);
  const showCursor = !exiting && !reducedMotion && (recording || status?.state === "transcribing");

  useEffect(() => {
    const state = status?.state ?? null;
    const before = previousState.current;
    previousState.current = state;
    if ((before === "recording" || before === "connecting") && (state === "transcribing" || state === "polishing" || state === "idle")) {
      setReleaseMark(true);
      const timer = window.setTimeout(() => setReleaseMark(false), 160);
      return () => window.clearTimeout(timer);
    }
    setReleaseMark(false);
  }, [status?.state]);

  useEffect(() => {
    if (!recording) { setMicSilent(false); return; }
    recStartRef.current = Date.now();
    maxLevelRef.current = 0;
    const timer = window.setInterval(() => {
      const level = Math.min(1, 0.08 + levelRef.current * (quietMode ? 32 : 1.6));
      const shape = [0.56, 0.82, 1, 0.78, 0.48];
      setLevels(shape.map(multiplier => Math.max(0.08, Math.min(1, level * multiplier))));
      const silent = Date.now() - recStartRef.current > MIC_SILENT_HINT_MS && maxLevelRef.current < (quietMode ? 8 / 32768 : MIC_SILENT_PEAK);
      setMicSilent(prev => prev === silent ? prev : silent);
    }, 60);
    return () => { window.clearInterval(timer); setLevels(new Array(BAR_COUNT).fill(0.08)); };
  }, [recording, quietMode]);

  useEffect(() => {
    const el = captionRef.current;
    if (!el) { setCaptionOverflow(false); return; }
    el.scrollTop = el.scrollHeight;
    setCaptionOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [shownText, captionLines, showCursor]);

  const t = getT(lang.ui, lang.system);
  if (!status) return null;
  const positionClass = panelPosition === "top" ? "panel-position-top" : "panel-position-bottom";
  const showPanel = recording || working || status.state === "error" || releaseMark;

  return (
    <div className={`qs-panel ${positionClass}${exiting ? " is-exiting" : ""}`} inert={exiting}>
      {shownText && <div ref={captionRef} className="qs-panel-caption" style={{ maxHeight: captionLines * CAPTION_LINE_PX + 16, maskImage: captionOverflow ? "linear-gradient(to bottom, transparent 0, black 16px, black 100%)" : undefined }}>
        {shownText}{showCursor && <span className="qs-panel-cursor" aria-hidden="true" />}
      </div>}
      {recording && micSilent && <div className="qs-panel-hint qs-panel-hint-warning">{t(status.captureSource === "phone" ? "panel.phoneMicSilent" : "panel.micSilent")}</div>}
      {showPanel && <div className={`qs-panel-bar${releaseMark ? " is-release" : ""}`}>
        {releaseMark ? <span className="qs-panel-brand" aria-label={t("app.name")}><i /><i /><i /><i /><i /></span> : recording ? <div className="qs-panel-levels" aria-label={t("voice.level")}>{levels.map((value, index) => <i key={index} style={{ height: `${Math.max(4, value * 30)}px` }} />)}</div> : working ? <Loader2 size={16} className="qs-panel-loader" aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
        {recording && <span className="qs-panel-stage">{panelStageText(t, status, true)}</span>}
        {working && <span className="qs-panel-stage">{panelStageText(t, status, true)}</span>}
        {status.state === "error" && <>
          <span className="qs-panel-error" title={status.message}>{status.message || t("panel.error")}</span>
          {status.canRetry && <button type="button" className="qs-panel-retry" onClick={() => void api.retryRecord()}>{t("voice.retry")}</button>}
          <button type="button" className="qs-panel-cancel" aria-label={t("ui.dismissError")} title={t("ui.dismissError")} onClick={() => void api.dismissError()}><X size={15} /></button>
        </>}
        {recording && <button type="button" className="qs-panel-cancel" aria-label={t("panel.cancel")} title={t("panel.cancel")} onClick={() => void api.cancelRecord()}><X size={15} /></button>}
      </div>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Panel />);
