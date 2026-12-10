import { useEffect, useRef, type ReactNode } from "react";
import { ShortcutSection } from "./ShortcutSection";
import { AudioPreferencesSection } from "./AudioPreferencesSection";
import { ModelPreferencesSection } from "./ModelPreferencesSection";
import { GeneralPreferencesSection } from "./GeneralPreferencesSection";
import type { ModelConfig, PrototypePreferences } from "./prototypeTypes";
import "./settings-prototype.css";
export function SettingsPage({ value, onChange, jumpTab, clearJump, onTest, onCaptureChange, remoteMic, error, locked = false, saving = false }: {
  locked?: boolean;
  saving?: boolean;
  value: PrototypePreferences;
  onChange: (value: PrototypePreferences) => void | Promise<void>;
  jumpTab: string | null;
  clearJump: () => void;
  onTest: (kind: "recognition" | "language", config: ModelConfig) => Promise<{ok:boolean;detail:string}>;
  onCaptureChange: (capturing: boolean) => void;
  remoteMic: ReactNode;
  error: string;
}) {
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!jumpTab) return;
    const section = jumpTab.startsWith("voice") ? "settings-audio" : jumpTab.startsWith("model") ? "settings-models" : "settings-shortcuts";
    pageRef.current?.querySelector("#" + section)?.scrollIntoView({ block: "start" });
    clearJump();
  }, [jumpTab, clearJump]);
  return <div className="qs-settings-page" ref={pageRef}>
    <h1>设置</h1>
    {error && <p role="alert" className="qs-settings-error">{error}</p>}
    {locked && <p role="status" className="qs-model-description">{saving ? "设置正在保存，请稍候再修改或测试。" : "录音或处理进行中，结束后可修改设置。"}</p>}
    <fieldset className="qs-settings-sections qs-settings-lock" disabled={locked}>
      <ShortcutSection value={value.shortcuts} onChange={shortcuts => { void Promise.resolve(onChange({...value,shortcuts})).catch(() => undefined); }} onCaptureChange={onCaptureChange} />
      <AudioPreferencesSection value={value.audio} onChange={audio => onChange({...value,audio})} remoteMic={remoteMic} />
      <ModelPreferencesSection value={value.models} onChange={models => onChange({...value,models})} onTest={onTest} locked={locked} />
      <GeneralPreferencesSection theme={value.theme} onThemeChange={theme => { void Promise.resolve(onChange({...value,theme})).catch(() => undefined); }} />
    </fieldset>
  </div>;
}
