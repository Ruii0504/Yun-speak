import { useTranslation } from "../../TranslationContext";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ShortcutSection } from "./ShortcutSection";
import { AudioPreferencesSection } from "./AudioPreferencesSection";
import { ModelPreferencesSection } from "./ModelPreferencesSection";
import { GeneralPreferencesSection } from "./GeneralPreferencesSection";
import type { ModelConfig, PrototypePreferences } from "./prototypeTypes";
import { AboutTab, type AboutProps } from "./AboutTab";
import { SettingsDialog } from "./SettingsDialog";
import "./settings-prototype.css";

export function settingsTarget(tab: string) {
  if (tab === "general#updates" || tab === "about") return "settings-updates";
  if (tab === "voice#remote-mic") return "settings-phone";
  if (tab.startsWith("general")) return "settings-general";
  if (tab.startsWith("voice")) return "settings-audio";
  if (tab.startsWith("model")) return "settings-models";
  return "settings-shortcuts";
}

export function SettingsPage({ about, value, onChange, jumpTab, clearJump, onTest, onCaptureChange, remoteMic, error, locked = false, saving = false }: {
  about: AboutProps;
  locked?: boolean;
  saving?: boolean;
  value: PrototypePreferences;
  onChange: (value: PrototypePreferences) => boolean | void | Promise<boolean | void>;
  jumpTab: string | null;
  clearJump: () => void;
  onTest: (kind: "recognition" | "language", config: ModelConfig) => Promise<{ok:boolean;detail:string}>;
  onCaptureChange: (capturing: boolean) => void;
  remoteMic: ReactNode;
  error: string;
}) {
  const t = useTranslation();
  const [showUpdates, setShowUpdates] = useState(false);
  const sections = [
    ["settings-shortcuts", t("ui.shortcuts")], ["settings-audio", t("ui.audio")],
    ["settings-models", t("ui.models")], ["settings-general", t("ui.general")],
  ] as const;
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!jumpTab) return;
    const section = settingsTarget(jumpTab);
    if (section === "settings-updates") setShowUpdates(true);
    pageRef.current?.querySelector("#" + section)?.scrollIntoView({ block: "start" });
    clearJump();
  }, [jumpTab, clearJump]);
  return <div className="qs-settings-page" ref={pageRef}>
    <header className="qs-page-bar">
      <h1>{t("nav.settings")}</h1>
      <nav aria-label={t("nav.settings")} className="qs-section-links">
        {sections.map(([id, label]) => <button key={id} type="button" onClick={() => pageRef.current?.querySelector("#" + id)?.scrollIntoView({ block: "start" })}>{label}</button>)}
      </nav>
    </header>
    {error && <p role="alert" className="qs-settings-error">{error}</p>}
    {locked && <p role="status" className="qs-model-description">{saving ? t("ui.savingBusy") : t("ui.locked")}</p>}
    <fieldset className="qs-settings-sections qs-settings-lock" disabled={locked}>
      <ShortcutSection
        value={value.shortcuts}
        mode={value.hotkeyMode}
        translationTargetLanguage={value.translationTargetLanguage}
        onTargetLanguageChange={translationTargetLanguage => { void Promise.resolve(onChange({...value,translationTargetLanguage})).catch(() => undefined); }}
        onChange={shortcuts => { void Promise.resolve(onChange({...value,shortcuts})).catch(() => undefined); }}
        onModeChange={hotkeyMode => { void Promise.resolve(onChange({...value,hotkeyMode})).catch(() => undefined); }}
        onCaptureChange={onCaptureChange}
      />
      <AudioPreferencesSection value={value.audio} onChange={async audio => { await onChange({...value,audio}); }} remoteMic={remoteMic} />
      <ModelPreferencesSection value={value.models} localModel={value.localModel} recognitionLanguage={value.recognitionLanguage}
        onChange={(models, recognitionLanguage) => onChange({...value,models,recognitionLanguage})} onTest={onTest} locked={locked} />
      <GeneralPreferencesSection version={about.version} onUpdates={() => setShowUpdates(true)} theme={value.theme} onThemeChange={theme => { void Promise.resolve(onChange({...value,theme})).catch(() => undefined); }} />
    </fieldset>
    {showUpdates && <SettingsDialog title={t("ui.updates")} onClose={() => setShowUpdates(false)}>
      <div className="qs-about qs-workspace"><AboutTab {...about} /></div>
    </SettingsDialog>}
  </div>;
}
