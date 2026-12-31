import { useTranslation } from "../../TranslationContext";
import { SEED_RESOURCE_CONCURRENT, SEED_RESOURCE_DURATION } from "../../lib/recognitionConfig";
import type { ModelConfig } from "./prototypeTypes";

export function SeedAsrFields({ id, value, onChange }: { id: string; value: ModelConfig; onChange: (field: keyof ModelConfig, value: string) => void }) {
  const t = useTranslation();
  const legacy = value.seedAsrAuthMode === "legacy";
  return <>
    <p className="qs-model-description">{t("ui.seedHelp")}</p>
    <div className="qs-model-field">
      <label className="qs-settings-label" htmlFor={id + "-auth"}>{t("ui.auth")}</label>
      <select id={id + "-auth"} className="qs-settings-input" value={value.seedAsrAuthMode ?? "api-key"} onChange={e => onChange("seedAsrAuthMode", e.target.value)}>
        <option value="api-key">{t("ui.modern")}</option>
        <option value="legacy">{t("ui.legacy")}</option>
      </select>
    </div>
    {legacy ? <>
      <div className="qs-model-field">
        <label className="qs-settings-label" htmlFor={id + "-app-id"}>APP ID</label>
        <input id={id + "-app-id"} className="qs-settings-input" value={value.seedAsrAppId ?? ""} onChange={e => onChange("seedAsrAppId", e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
      </div>
      <div className="qs-model-field">
        <label className="qs-settings-label" htmlFor={id + "-token"}>Access Token</label>
        <input id={id + "-token"} className="qs-settings-input" type="password" value={value.seedAsrAccessToken ?? ""} onChange={e => onChange("seedAsrAccessToken", e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
      </div>
    </> : <div className="qs-model-field">
      <label className="qs-settings-label" htmlFor={id + "-seed-key"}>API Key</label>
      <input id={id + "-seed-key"} className="qs-settings-input" type="password" value={value.seedAsrApiKey ?? ""} onChange={e => onChange("seedAsrApiKey", e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
    </div>}
    <div className="qs-model-field">
      <label className="qs-settings-label" htmlFor={id + "-resource"}>{t("ui.resource")}</label>
      <select id={id + "-resource"} className="qs-settings-input" value={value.seedAsrResourceId || SEED_RESOURCE_DURATION} onChange={e => onChange("seedAsrResourceId", e.target.value)}>
        <option value={SEED_RESOURCE_DURATION}>{SEED_RESOURCE_DURATION}{t("ui.duration")}</option>
        <option value={SEED_RESOURCE_CONCURRENT}>{SEED_RESOURCE_CONCURRENT}{t("ui.concurrent")}</option>
      </select>
      <p className="qs-model-description">{t("ui.resourceHelp")}</p>
    </div>
  </>;
}
