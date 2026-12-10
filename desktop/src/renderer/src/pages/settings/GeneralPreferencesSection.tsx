import { useId } from "react";
import { Monitor } from "lucide-react";
import type { Settings } from "../../../../shared/types";
import "./GeneralPreferencesSection.css";

export function GeneralPreferencesSection({ theme, onThemeChange }: {
  theme: Settings["theme"];
  onThemeChange: (theme: Settings["theme"]) => void;
}) {
  const id = useId();
  return (
    <section id="settings-general" className="qs-settings-section" aria-labelledby={id + "-heading"}>
      <h2 id={id + "-heading"} className="qs-settings-section-heading">
        <Monitor size={20} aria-hidden="true" />
        <span>常规</span>
      </h2>
      <div className="qs-settings-row qs-general-row">
        <div className="qs-general-copy">
          <label className="qs-settings-label" htmlFor={id + "-theme"}>外观</label>
          <p id={id + "-theme-description"} className="qs-general-description">选择界面明暗，或随系统外观自动切换。</p>
        </div>
        <select
          id={id + "-theme"}
          className="qs-settings-input qs-general-theme-select"
          aria-describedby={id + "-theme-description"}
          value={theme}
          onChange={event => onThemeChange(event.target.value as Settings["theme"])}
        >
          <option value="system">跟随系统</option>
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </div>
    </section>
  );
}
