import { useTranslation } from "../../TranslationContext";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { BrainCircuit, CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { SettingsDialog } from "./SettingsDialog";
import { SeedAsrFields } from "./SeedAsrFields";
import { isFireRedModel, isSherpaModel } from "../../../../shared/localModels";
import { recognitionProviders, SEED_RESOURCE_DURATION, SEED_RESOURCE_CONCURRENT, seedCredentialError, localizedRecognitionError } from "../../lib/recognitionConfig";
import type { ModelConfig, PrototypePreferences } from "./prototypeTypes";
import { ASR_PRESETS, LLM_PRESETS, isModelInPreset, matchPresetByUrl, normalizePresetBaseUrl, shouldClearApiKeyOnUrlChange } from "../../lib/modelPresets";
import "./ModelPreferencesSection.css";

type ModelKind = keyof PrototypePreferences["models"];
type FieldErrors = { url?: string; model?: string; credentials?: string };
type TestFeedback = { status: "pending" | "success" | "error"; detail: string };


function redactTestDetail(t: ReturnType<typeof useTranslation>, detail: string, configs: ModelConfig[]): string {
  return localizedRecognitionError(t, detail, ...configs.map(config => ({ ...config, asrApiKey: config.apiKey }))).trim();
}

export function ModelPreferencesSection({ value, localModel, recognitionLanguage, onChange, onTest, locked = false }: {
  locked?: boolean;
  value: PrototypePreferences["models"];
  localModel: string;
  recognitionLanguage: string;
  onChange: (value: PrototypePreferences["models"], recognitionLanguage: string) => boolean | void | Promise<boolean | void>;
  onTest?: (kind: "recognition" | "language", config: ModelConfig) => Promise<{ ok: boolean; detail: string }>;
}) {
  const t = useTranslation();
  const MODEL_OPTIONS: { kind: ModelKind; label: string; description: string }[] = [
    { kind: "recognition", label: t("ui.asrModel"), description: t("ui.asrHelp") },
    { kind: "language", label: t("ui.llm"), description: t("ui.llmHelp") },
  ];
  const id = useId();
  const [editing, setEditing] = useState<ModelKind | null>(null);
  const [draft, setDraft] = useState<ModelConfig>({ url: "", apiKey: "", model: "" });
  const [draftLanguage, setDraftLanguage] = useState(recognitionLanguage);
  const [presetId, setPresetId] = useState("custom_openai");
  const [customModelMode, setCustomModelMode] = useState(false);
  const [keyBoundUrl, setKeyBoundUrl] = useState("");
  const [showAddress, setShowAddress] = useState(false);
  const [keyCleared, setKeyCleared] = useState(false);
  const [showApiKey, setShowApiKey] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [testFeedback, setTestFeedback] = useState<TestFeedback | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState("");
  const revision = useRef(0);
  const pendingTest = useRef<number | null>(null);
  const saving = useRef(false);
  const urlInput = useRef<HTMLInputElement>(null);
  const modelInput = useRef<HTMLInputElement>(null);
  const activeModel = MODEL_OPTIONS.find(option => option.kind === editing);
  const presets = editing === "recognition" ? ASR_PRESETS : LLM_PRESETS;
  const preset = presets.find(option => option.id === presetId) ?? matchPresetByUrl(presets, draft.url);
  const isTesting = testFeedback?.status === "pending";
  const isSeed = editing === "recognition" && draft.provider === "seed-asr";
  const isFireRed = draft.provider === "local" && isFireRedModel(localModel);
  const isWhisper = draft.provider === "local" && !isSherpaModel(localModel);
  const genericFields = editing === "language" || !draft.provider || draft.provider === "openai";
  const recognitionUnchanged = editing === "recognition" && JSON.stringify(draft) === JSON.stringify(value.recognition);
  const seedSaved = isSeed && recognitionUnchanged;
  const providerSaved = editing !== "recognition" || (draft.provider ?? "openai") === (value.recognition.provider ?? "openai");
  const canTest = providerSaved && (genericFields || (isSeed && seedSaved));

  useEffect(() => () => { revision.current += 1; }, []);

  useLayoutEffect(() => {
    if (fieldErrors.url) urlInput.current?.focus();
    else if (fieldErrors.model) modelInput.current?.focus();
  }, [fieldErrors]);

  useLayoutEffect(() => {
    if (customModelMode) modelInput.current?.focus();
  }, [customModelMode]);

  function clearFeedback() {
    revision.current += 1;
    pendingTest.current = null;
    setTestFeedback(null);
    setSaveError(null);
    setSaveNotice("");
  }

  function openModel(kind: ModelKind) {
    if (saving.current || pendingTest.current !== null || locked) return;
    clearFeedback();
    setFieldErrors({});
    const config = value[kind];
    const selected = matchPresetByUrl(kind === "recognition" ? ASR_PRESETS : LLM_PRESETS, config.url);
    setPresetId(selected.id);
    setCustomModelMode(!isModelInPreset(selected, config.model));
    const savedUrl = normalizePresetBaseUrl(config.url);
    setKeyBoundUrl(savedUrl);
    setShowAddress(savedUrl !== selected.url);
    setKeyCleared(false);
    setDraft({ ...config });
    setDraftLanguage(recognitionLanguage);
    setShowApiKey(false);
    setEditing(kind);
  }

  function closeModel() {
    if (saving.current || pendingTest.current !== null) return;
    clearFeedback();
    setEditing(null);
    setDraft({ url: "", apiKey: "", model: "" });
  }

  function updateAddress(url: string, model = draft.model) {
    if (!editing || saving.current || pendingTest.current !== null || locked) return;
    clearFeedback();
    const clearKey = !!draft.apiKey && normalizePresetBaseUrl(url) !== keyBoundUrl;
    if (clearKey) setKeyCleared(true);
    setDraft({ ...draft, url, model, apiKey: clearKey ? "" : draft.apiKey });
    setFieldErrors({});
  }

  function updateDraft(field: keyof ModelConfig, nextValue: string) {
    if (saving.current || pendingTest.current !== null || locked) return;
    clearFeedback();
    if (field === "apiKey") {
      setKeyBoundUrl(normalizePresetBaseUrl(draft.url));
      setKeyCleared(false);
    }
    setDraft(current => ({ ...current, [field]: nextValue }));
    setFieldErrors(current => ({ ...current, credentials: undefined, ...(field === "url" || field === "model" ? { [field]: undefined } : {}) }));
  }

  function validateDraft(): ModelConfig | null {
    const config: ModelConfig = { ...draft, url: draft.url.trim(), apiKey: draft.apiKey.trim(), model: draft.model.trim() };
    if (editing) {
      const saved = value[editing];
      if (shouldClearApiKeyOnUrlChange(saved.url, saved.apiKey, config.url, config.apiKey)) {
        config.apiKey = "";
        setDraft({ ...draft, apiKey: "" });
        setKeyCleared(true);
        if (genericFields) return null;
      }
    }
    if (editing === "recognition") {
      config.seedAsrAuthMode = draft.seedAsrAuthMode ?? "api-key";
      config.seedAsrApiKey = draft.seedAsrApiKey?.trim() ?? "";
      config.seedAsrAppId = draft.seedAsrAppId?.trim() ?? "";
      config.seedAsrAccessToken = draft.seedAsrAccessToken?.trim() ?? "";
      config.seedAsrResourceId = draft.seedAsrResourceId || SEED_RESOURCE_DURATION;
      if (isSeed) {
        const credentials = seedCredentialError(config, t) || (![SEED_RESOURCE_DURATION, SEED_RESOURCE_CONCURRENT].includes(config.seedAsrResourceId) ? t("ui.resourceRequired") : "");
        setFieldErrors(credentials ? { credentials } : {});
        return credentials ? null : config;
      }
      if (!genericFields) { setFieldErrors({}); return config; }
    }
    const errors: FieldErrors = {};
    if (!config.url) {
      errors.url = t("ui.urlRequired");
    } else {
      try {
        const url = new URL(config.url);
        if (!(["http:", "https:"].includes(url.protocol) && url.hostname)) {
          errors.url = t("ui.urlInvalid");
        }
      } catch {
        errors.url = t("ui.urlInvalid");
      }
    }
    if (!config.model) errors.model = t("ui.nameRequired");
    setFieldErrors(errors);
    if (errors.url || errors.model) {
      if (errors.url) setShowAddress(true);
      return null;
    }
    return config;
  }

  async function testModel() {
    if (!onTest || !editing || locked || !canTest || saving.current || pendingTest.current !== null) return;
    const config = validateDraft();
    if (!config) return;
    setSaveError(null);
    const request = ++revision.current;
    pendingTest.current = request;
    setTestFeedback({ status: "pending", detail: t("ui.checking") });
    try {
      const result = await onTest(editing, { ...config });
      if (revision.current !== request) return;
      setTestFeedback({
        status: result.ok ? "success" : "error",
        detail: redactTestDetail(t, result.detail, [draft, value.recognition, value.language]),
      });
    } catch (cause) {
      if (revision.current === request) {
        setTestFeedback({ status: "error", detail: redactTestDetail(t, cause instanceof Error ? cause.message : t("ui.checkFailed"), [draft, value.recognition, value.language]) });
      }
    } finally {
      if (pendingTest.current === request) pendingTest.current = null;
    }
  }

  async function saveModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || locked || saving.current || pendingTest.current !== null) return;
    const nextLanguage = editing === "recognition" && !isSeed && !isFireRed ? draftLanguage : recognitionLanguage;
    const languageOnly = recognitionUnchanged && nextLanguage !== recognitionLanguage;
    const config = languageOnly ? value.recognition : validateDraft();
    if (!config) return;
    clearFeedback();
    const request = revision.current;
    saving.current = true;
    setIsSaving(true);
    try {
      const saved = await onChange(languageOnly ? value : { ...value, [editing]: config }, nextLanguage);
      if (revision.current === request) {
        if (saved === false) setSaveError(t("ui.saveFailed"));
        else if (isSeed) { setDraft(config); setSaveNotice(t("ui.modelSaved")); }
        else { setEditing(null); setDraft({ url: "", apiKey: "", model: "" }); }
      }
    } catch (cause) {
      if (revision.current === request) setSaveError(redactTestDetail(t, cause instanceof Error ? cause.message : t("ui.saveFailed"), [draft, value.recognition, value.language]));
    } finally {
      saving.current = false;
      if (revision.current === request) setIsSaving(false);
    }
  }

  return (
    <section id="settings-models" className="qs-settings-section" aria-labelledby={id + "-heading"}>
      <h2 id={id + "-heading"} className="qs-settings-section-heading">
        <BrainCircuit size={20} aria-hidden="true" />
        <span>{t("ui.models")}</span>
      </h2>
      {MODEL_OPTIONS.map(option => (
        <div key={option.kind} className="qs-settings-row qs-model-row">
          <div className="qs-model-copy">
            <span className="qs-settings-label">{option.label}</span>
            <p id={id + "-" + option.kind + "-description"} className="qs-model-description">{option.kind === "recognition" ? (recognitionProviders(t).find(provider => provider.value === value.recognition.provider)?.label ?? option.description) : option.description}</p>
          </div>
          <button type="button" className="qs-settings-button" aria-label={t("ui.configureModel", { name: option.label })} aria-describedby={id + "-" + option.kind + "-description"} onClick={() => openModel(option.kind)} disabled={locked}>
            {t("ui.customize")}
          </button>
        </div>
      ))}
      {locked && <p className="qs-model-description" role="status">{t("ui.modelLocked")}</p>}
      {activeModel && (
        <SettingsDialog title={t("ui.configureModel", { name: activeModel.label })} onClose={closeModel}>
          <form className="qs-model-form" onSubmit={saveModel} noValidate aria-busy={isSaving}>
            <div className="qs-model-scroll">
            <fieldset className="qs-settings-dialog__body qs-model-fields" disabled={isSaving || isTesting || locked}>
              <legend className="qs-model-sr-only">{activeModel.label}{t("ui.configuration")}</legend>
              {editing === "recognition" && <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-provider"}>{t("ui.provider")}</label>
                <select id={id + "-provider"} className="qs-settings-input" value={draft.provider ?? "openai"} onChange={event => { updateDraft("provider", event.target.value); setFieldErrors({}); }}>
                  {recognitionProviders(t).map(provider => <option key={provider.value} value={provider.value}>{provider.label}</option>)}
                </select>
              </div>}
              {editing === "recognition" && !isSeed && <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-recognition-language"}>{t("settings.asrLanguage")}</label>
                <select id={id + "-recognition-language"} className="qs-settings-input"
                  value={isFireRed ? "auto" : draftLanguage} disabled={isFireRed}
                  aria-describedby={isFireRed || isWhisper ? id + "-language-hint" : undefined}
                  onChange={event => { clearFeedback(); setDraftLanguage(event.target.value); }}>
                  <option value="auto">{t(isFireRed ? "settings.asrLanguageFireRedAuto" : "settings.asrLanguageAuto")}</option>
                  {!isFireRed && <>
                    <option value="zh">{t("ui.langZh")}</option>
                    <option value="en">{t("ui.langEn")}</option>
                    <option value="ja">{t("ui.langJa")}</option>
                    <option value="ko">{t("ui.langKo")}</option>
                    <option value="yue" disabled={isWhisper}>{t("ui.langYue")}</option>
                  </>}
                </select>
                {(isFireRed || isWhisper) && <p id={id + "-language-hint"} className="qs-model-description">
                  {t(isFireRed ? "settings.asrLanguageFireRedHint" : "settings.asrLanguageYueWhisperHint")}
                </p>}
              </div>}
              {isSeed && <SeedAsrFields id={id} value={draft} onChange={updateDraft} />}
              {fieldErrors.credentials && <p className="qs-model-field-error" role="alert">{fieldErrors.credentials}</p>}
              {!genericFields && !isSeed && <p className="qs-model-description">{t("ui.providerHelp")}</p>}
              {genericFields && <>
              <div className="qs-model-field">
                <div className="qs-model-heading">
                  <label className="qs-settings-label" htmlFor={id + "-preset"}>1. {t("ui.chooseProvider")}</label>
                  {!preset.isCustom && <button type="button" className="qs-model-address-toggle" aria-expanded={showAddress} onClick={() => setShowAddress(!showAddress)}>
                    {t(showAddress ? "ui.hideAddress" : "ui.showAddress")}
                  </button>}
                </div>
                <select id={id + "-preset"} className="qs-settings-input" value={preset.id} onChange={event => {
                  const selected = presets.find(option => option.id === event.target.value);
                  if (!selected) return;
                  setPresetId(selected.id);
                  setCustomModelMode(!!selected.isCustom);
                  setShowAddress(!!selected.isCustom);
                  if (!selected.isCustom) updateAddress(selected.url, selected.models[0]);
                }}>
                  {presets.map(option => <option key={option.id} value={option.id}>{t(option.label)}</option>)}
                </select>
              </div>
              {(preset.isCustom || showAddress) && <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-url"}>{t("ui.baseUrl")}</label>
                <p id={id + "-url-help"} className="qs-model-description">{t("ui.endpointHelp")}</p>
                <input
                  ref={urlInput}
                  id={id + "-url"}
                  className="qs-settings-input"
                  type="url"
                  required
                  value={draft.url}
                  onChange={event => updateAddress(event.target.value)}
                  placeholder="https://api.example.com/v1"
                  aria-describedby={id + "-url-help" + (fieldErrors.url ? " " + id + "-url-error" : "")}
                  aria-invalid={fieldErrors.url ? true : undefined}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                {fieldErrors.url && <p id={id + "-url-error"} className="qs-model-field-error" role="alert">{fieldErrors.url}</p>}
              </div>}
              <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-api-key"}>2. API Key</label>
                <p id={id + "-api-key-help"} className="qs-model-description">{t("ui.authHelp")}</p>
                <div className="qs-model-key-input">
                  <input
                    id={id + "-api-key"}
                    className="qs-settings-input"
                    type={showApiKey ? "text" : "password"}
                    value={draft.apiKey}
                    onChange={event => updateDraft("apiKey", event.target.value)}
                    placeholder={t("ui.optionalAuth")}
                    aria-describedby={id + "-api-key-help"}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="qs-settings-icon-button qs-model-password-toggle"
                    aria-label={showApiKey ? t("ui.hideAuth") : t("ui.showAuth")}
                    aria-pressed={showApiKey}
                    aria-controls={id + "-api-key"}
                    onClick={() => setShowApiKey(current => !current)}
                  >
                    {showApiKey ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                  </button>
                </div>
                {keyCleared && <p className="qs-model-field-error" role="alert">{t("ui.addressChanged")}</p>}
              </div>
              </>}
              <div className="qs-model-connection">
                <div className="qs-model-test-row">
                  <button type="button" className="qs-settings-button qs-model-test" onClick={testModel} disabled={!onTest || isTesting || !canTest} aria-describedby={id + "-test-help"}>
                    {isTesting ? t("ui.testing") : t("ui.testConnection")}
                  </button>
                  <p id={id + "-test-help"} className="qs-model-description">{!onTest ? t("ui.testUnavailable") : !providerSaved ? t("ui.saveProvider") : isSeed ? (seedSaved ? t("ui.testOfficial") : t("ui.saveOfficial")) : genericFields ? (editing === "recognition" ? t("ui.testAudio") : t("ui.testCurrent")) : t("ui.checkHome")}</p>
                </div>
                <div aria-live="polite" aria-atomic="true">
                  {testFeedback && (
                    <div className="qs-model-feedback" data-status={testFeedback.status}>
                      {testFeedback.status === "pending"
                        ? <LoaderCircle size={17} className="qs-model-spinner" aria-hidden="true" />
                        : testFeedback.status === "success" ? <CircleCheck size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
                      <div>
                        {testFeedback.status !== "pending" && <strong>{testFeedback.status === "success" ? t("ui.success") : t("ui.failure")}</strong>}
                        {testFeedback.detail && <p>{testFeedback.detail}</p>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {genericFields && <>
              <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-model-select"}>3. {t("ui.model")}</label>
                <select id={id + "-model-select"} className="qs-settings-input" value={customModelMode ? "__custom__" : draft.model}
                  onChange={event => {
                    const custom = event.target.value === "__custom__";
                    setCustomModelMode(custom);
                    updateDraft("model", custom ? "" : event.target.value);
                  }}>
                  {preset.models.map(model => <option key={model} value={model}>{model}</option>)}
                  <option value="__custom__">{t("ui.customModel")}</option>
                </select>
                {customModelMode && <>
                <label className="qs-model-sr-only" htmlFor={id + "-model"}>{t("ui.modelId")}</label>
                <p id={id + "-model-help"} className="qs-model-description">{t("ui.modelHelp")}</p>
                <input
                  ref={modelInput}
                  id={id + "-model"}
                  className="qs-settings-input"
                  type="text"
                  required
                  value={draft.model}
                  onChange={event => updateDraft("model", event.target.value)}
                  placeholder={t("ui.modelHint")}
                  aria-describedby={id + "-model-help" + (fieldErrors.model ? " " + id + "-model-error" : "")}
                  aria-invalid={fieldErrors.model ? true : undefined}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                {fieldErrors.model && <p id={id + "-model-error"} className="qs-model-field-error" role="alert">{fieldErrors.model}</p>}
                </>}
              </div>
              </>}
              {saveNotice && <p className="qs-model-description" role="status">{saveNotice}</p>}
              {saveError && <p className="qs-model-feedback" role="alert">{saveError}</p>}
            </fieldset>
            </div>
            <div className="qs-settings-dialog__footer">
              <button type="button" className="qs-settings-button" onClick={closeModel} disabled={isSaving || isTesting}>{t("common.cancel")}</button>
              <button type="submit" className="qs-settings-button qs-settings-button--primary" disabled={isSaving || isTesting || locked}>{isSaving ? t("diagnosis.legacy.saving") : t("ui.save")}</button>
            </div>
          </form>
        </SettingsDialog>
      )}
    </section>
  );
}
