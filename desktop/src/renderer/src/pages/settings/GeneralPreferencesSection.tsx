import { useTranslation } from "../../TranslationContext";
import { useId } from "react";
import { ChevronRight, Monitor } from "lucide-react";
import type { Settings } from "../../../../shared/types";
import "./GeneralPreferencesSection.css";

export function GeneralPreferencesSection({ version, onUpdates, theme, onThemeChange }: {
  version: string;
  onUpdates: () => void;
  theme: Settings["theme"];
  onThemeChange: (theme: Settings["theme"]) => void;
}) {
  const t = useTranslation();
  const id = useId();
  return (
    <section id="settings-general" className="qs-settings-section" aria-labelledby={id + "-heading"}>
      <h2 id={id + "-heading"} className="qs-settings-section-heading">
        <Monitor size={20} aria-hidden="true" />
        <span>{t("ui.general")}</span>
      </h2>
      <div className="qs-settings-row qs-general-row">
        <div className="qs-general-copy">
          <label className="qs-settings-label" htmlFor={id + "-theme"}>{t("ui.appearance")}</label>
          <p id={id + "-theme-description"} className="qs-general-description">{t("ui.themeHelp")}</p>
        </div>
        <select
          id={id + "-theme"}
          className="qs-settings-input qs-general-theme-select"
          aria-describedby={id + "-theme-description"}
          value={theme}
          onChange={event => onThemeChange(event.target.value as Settings["theme"])}
        >
          <option value="system">{t("ui.system")}</option>
          <option value="light">{t("ui.light")}</option>
          <option value="dark">{t("ui.dark")}</option>
        </select>
      </div>
      <div className="qs-settings-row qs-general-row" id="settings-updates">
        <span>{t("ui.updates")}</span>
        <button type="button" className="qs-settings-button" onClick={onUpdates} aria-label={`${t("ui.updates")} · v${version}`}>
          v{version}<ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
