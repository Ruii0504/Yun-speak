import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { BrainCircuit, CircleAlert, CircleCheck, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { SettingsDialog } from "./SettingsDialog";
import { SeedAsrFields } from "./SeedAsrFields";
import { RECOGNITION_PROVIDERS, SEED_RESOURCE_DURATION, SEED_RESOURCE_CONCURRENT, seedCredentialError, redactRecognitionError } from "../../lib/recognitionConfig";
import type { ModelConfig, PrototypePreferences } from "./prototypeTypes";
import "./ModelPreferencesSection.css";

type ModelKind = keyof PrototypePreferences["models"];
type FieldErrors = { url?: string; model?: string; credentials?: string };
type TestFeedback = { status: "pending" | "success" | "error"; detail: string };

const MODEL_OPTIONS: { kind: ModelKind; label: string; description: string; placeholder: string }[] = [
  { kind: "recognition", label: "语音识别模型", description: "将录音转换为文字。", placeholder: "https://api.example.com/v1/audio/transcriptions" },
  { kind: "language", label: "大语言模型", description: "将口述整理成清晰的 Agent 请求，保留原意与约束。", placeholder: "https://api.example.com/v1/chat/completions" },
];

function redactTestDetail(detail: string, configs: ModelConfig[]): string {
  return redactRecognitionError(detail, ...configs.map(config => ({ ...config, asrApiKey: config.apiKey }))).trim();
}

export function ModelPreferencesSection({ value, onChange, onTest, locked = false }: {
  locked?: boolean;
  value: PrototypePreferences["models"];
  onChange: (value: PrototypePreferences["models"]) => void | Promise<void>;
  onTest?: (kind: "recognition" | "language", config: ModelConfig) => Promise<{ ok: boolean; detail: string }>;
}) {
  const id = useId();
  const [editing, setEditing] = useState<ModelKind | null>(null);
  const [draft, setDraft] = useState<ModelConfig>({ url: "", apiKey: "", model: "" });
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
  const isTesting = testFeedback?.status === "pending";
  const isSeed = editing === "recognition" && draft.provider === "seed-asr";
  const genericFields = editing === "language" || !draft.provider || draft.provider === "openai";
  const seedSaved = isSeed && JSON.stringify(draft) === JSON.stringify(value.recognition);
  const providerSaved = editing !== "recognition" || (draft.provider ?? "openai") === (value.recognition.provider ?? "openai");
  const canTest = providerSaved && (genericFields || (isSeed && seedSaved));

  useEffect(() => () => { revision.current += 1; }, []);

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
    setDraft({ ...value[kind] });
    setShowApiKey(false);
    setEditing(kind);
  }

  function closeModel() {
    if (saving.current || pendingTest.current !== null) return;
    clearFeedback();
    setEditing(null);
    setDraft({ url: "", apiKey: "", model: "" });
  }

  function updateDraft(field: keyof ModelConfig, nextValue: string) {
    if (saving.current || pendingTest.current !== null || locked) return;
    clearFeedback();
    setDraft(current => ({ ...current, [field]: nextValue }));
    setFieldErrors(current => ({ ...current, credentials: undefined, ...(field === "url" || field === "model" ? { [field]: undefined } : {}) }));
  }

  function validateDraft(): ModelConfig | null {
    const config: ModelConfig = { ...draft, url: draft.url.trim(), apiKey: draft.apiKey.trim(), model: draft.model.trim() };
    if (editing === "recognition") {
      config.seedAsrAuthMode = draft.seedAsrAuthMode ?? "api-key";
      config.seedAsrApiKey = draft.seedAsrApiKey?.trim() ?? "";
      config.seedAsrAppId = draft.seedAsrAppId?.trim() ?? "";
      config.seedAsrAccessToken = draft.seedAsrAccessToken?.trim() ?? "";
      config.seedAsrResourceId = draft.seedAsrResourceId || SEED_RESOURCE_DURATION;
      if (isSeed) {
        const credentials = seedCredentialError(config) || (![SEED_RESOURCE_DURATION, SEED_RESOURCE_CONCURRENT].includes(config.seedAsrResourceId) ? "请选择已开通的资源规格。" : "");
        setFieldErrors(credentials ? { credentials } : {});
        return credentials ? null : config;
      }
      if (!genericFields) { setFieldErrors({}); return config; }
    }
    const errors: FieldErrors = {};
    if (!config.url) {
      errors.url = "请输入接口地址。";
    } else {
      try {
        const url = new URL(config.url);
        if (!(["http:", "https:"].includes(url.protocol) && url.hostname)) {
          errors.url = "请填写有效的 HTTP 或 HTTPS 地址。";
        }
      } catch {
        errors.url = "请填写有效的 HTTP 或 HTTPS 地址。";
      }
    }
    if (!config.model) errors.model = "请输入模型名称。";
    setFieldErrors(errors);
    if (errors.url || errors.model) {
      (errors.url ? urlInput : modelInput).current?.focus();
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
    setTestFeedback({ status: "pending", detail: "正在测试连接…" });
    try {
      const result = await onTest(editing, { ...config });
      if (revision.current !== request) return;
      setTestFeedback({
        status: result.ok ? "success" : "error",
        detail: redactTestDetail(result.detail, [draft, value.recognition, value.language]),
      });
    } catch (cause) {
      if (revision.current === request) {
        setTestFeedback({ status: "error", detail: redactTestDetail(cause instanceof Error ? cause.message : "连接测试未完成，请重试。", [draft, value.recognition, value.language]) });
      }
    } finally {
      if (pendingTest.current === request) pendingTest.current = null;
    }
  }

  async function saveModel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || locked || saving.current || pendingTest.current !== null) return;
    const config = validateDraft();
    if (!config) return;
    clearFeedback();
    const request = revision.current;
    saving.current = true;
    setIsSaving(true);
    try {
      await onChange({ ...value, [editing]: config });
      if (revision.current === request) {
        if (isSeed) { setDraft(config); setSaveNotice("已保存，可点击测试连接。"); }
        else { setEditing(null); setDraft({ url: "", apiKey: "", model: "" }); }
      }
    } catch (cause) {
      if (revision.current === request) setSaveError(redactTestDetail(cause instanceof Error ? cause.message : "保存失败，请重试。", [draft, value.recognition, value.language]));
    } finally {
      saving.current = false;
      if (revision.current === request) setIsSaving(false);
    }
  }

  return (
    <section id="settings-models" className="qs-settings-section" aria-labelledby={id + "-heading"}>
      <h2 id={id + "-heading"} className="qs-settings-section-heading">
        <BrainCircuit size={20} aria-hidden="true" />
        <span>语音模型</span>
      </h2>
      {MODEL_OPTIONS.map(option => (
        <div key={option.kind} className="qs-settings-row qs-model-row">
          <div className="qs-model-copy">
            <span className="qs-settings-label">{option.label}</span>
            <p id={id + "-" + option.kind + "-description"} className="qs-model-description">{option.kind === "recognition" ? (RECOGNITION_PROVIDERS.find(provider => provider.value === value.recognition.provider)?.label ?? option.description) : option.description}</p>
          </div>
          <button type="button" className="qs-settings-button" aria-label={"自定义" + option.label} aria-describedby={id + "-" + option.kind + "-description"} onClick={() => openModel(option.kind)} disabled={locked}>
            自定义
          </button>
        </div>
      ))}
      {locked && <p className="qs-model-description" role="status">录音或处理进行中，完成后可修改和测试模型。</p>}
      {activeModel && (
        <SettingsDialog title={"自定义" + activeModel.label} onClose={closeModel}>
          <form className="qs-model-form" onSubmit={saveModel} noValidate aria-busy={isSaving}>
            <div className="qs-model-scroll">
            <fieldset className="qs-settings-dialog__body qs-model-fields" disabled={isSaving || isTesting || locked}>
              <legend className="qs-model-sr-only">{activeModel.label}配置</legend>
              {editing === "recognition" && <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-provider"}>识别通道</label>
                <select id={id + "-provider"} className="qs-settings-input" value={draft.provider ?? "openai"} onChange={event => { updateDraft("provider", event.target.value); setFieldErrors({}); }}>
                  {RECOGNITION_PROVIDERS.map(provider => <option key={provider.value} value={provider.value}>{provider.label}</option>)}
                </select>
              </div>}
              {isSeed && <SeedAsrFields id={id} value={draft} onChange={updateDraft} />}
              {fieldErrors.credentials && <p className="qs-model-field-error" role="alert">{fieldErrors.credentials}</p>}
              {!genericFields && !isSeed && <p className="qs-model-description">切换后将使用已有的本地模型或网页登录状态。此处无需填写 API 凭证；先保存通道，再在首页完成下载或登录。</p>}
              {genericFields && <>
              <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-url"}>接口地址</label>
                <p id={id + "-url-help"} className="qs-model-description">填写服务的完整 HTTP(S) 接口地址。</p>
                <input
                  ref={urlInput}
                  id={id + "-url"}
                  className="qs-settings-input"
                  type="url"
                  required
                  value={draft.url}
                  onChange={event => updateDraft("url", event.target.value)}
                  placeholder={activeModel.placeholder}
                  aria-describedby={id + "-url-help" + (fieldErrors.url ? " " + id + "-url-error" : "")}
                  aria-invalid={fieldErrors.url ? true : undefined}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                {fieldErrors.url && <p id={id + "-url-error"} className="qs-model-field-error" role="alert">{fieldErrors.url}</p>}
              </div>
              <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-api-key"}>API Key</label>
                <p id={id + "-api-key-help"} className="qs-model-description">用于服务鉴权，无需密钥的本地服务可留空。</p>
                <div className="qs-model-key-input">
                  <input
                    id={id + "-api-key"}
                    className="qs-settings-input"
                    type={showApiKey ? "text" : "password"}
                    value={draft.apiKey}
                    onChange={event => updateDraft("apiKey", event.target.value)}
                    placeholder="输入 API Key（可选）"
                    aria-describedby={id + "-api-key-help"}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="qs-settings-icon-button qs-model-password-toggle"
                    aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                    aria-pressed={showApiKey}
                    aria-controls={id + "-api-key"}
                    onClick={() => setShowApiKey(current => !current)}
                  >
                    {showApiKey ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
                  </button>
                </div>
              </div>
              <div className="qs-model-field">
                <label className="qs-settings-label" htmlFor={id + "-model"}>模型名称</label>
                <p id={id + "-model-help"} className="qs-model-description">填写服务提供的模型标识。</p>
                <input
                  ref={modelInput}
                  id={id + "-model"}
                  className="qs-settings-input"
                  type="text"
                  required
                  value={draft.model}
                  onChange={event => updateDraft("model", event.target.value)}
                  placeholder="输入模型名称"
                  aria-describedby={id + "-model-help" + (fieldErrors.model ? " " + id + "-model-error" : "")}
                  aria-invalid={fieldErrors.model ? true : undefined}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
                {fieldErrors.model && <p id={id + "-model-error"} className="qs-model-field-error" role="alert">{fieldErrors.model}</p>}
              </div>
              </>}
              <div className="qs-model-connection">
                <div className="qs-model-test-row">
                  <button type="button" className="qs-settings-button qs-model-test" onClick={testModel} disabled={!onTest || isTesting || !canTest} aria-describedby={id + "-test-help"}>
                    {isTesting ? "测试中…" : "测试连接"}
                  </button>
                  <p id={id + "-test-help"} className="qs-model-description">{!onTest ? "连接测试暂不可用。" : !providerSaved ? "请先保存识别通道的变更，再测试连接。" : isSeed ? (seedSaved ? "联网发送合成探针音频，测试已保存的官方凭证，可能计费。" : "请先保存，再测试官方凭证。") : genericFields ? (editing === "recognition" ? "向所填接口发送合成探针音频，可能计费；不会保存配置。" : "联网测试当前配置，可能计费；不会保存配置。") : "此通道请通过首页检查可用状态。"}</p>
                </div>
                <div aria-live="polite" aria-atomic="true">
                  {testFeedback && (
                    <div className="qs-model-feedback" data-status={testFeedback.status}>
                      {testFeedback.status === "pending"
                        ? <LoaderCircle size={17} className="qs-model-spinner" aria-hidden="true" />
                        : testFeedback.status === "success" ? <CircleCheck size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
                      <div>
                        {testFeedback.status !== "pending" && <strong>{testFeedback.status === "success" ? "连接成功" : "连接失败"}</strong>}
                        {testFeedback.detail && <p>{testFeedback.detail}</p>}
                      </div>
                    </div>
                  )}
                </div>
              </div>
              {saveNotice && <p className="qs-model-description" role="status">{saveNotice}</p>}
              {saveError && <p className="qs-model-feedback" role="alert">{saveError}</p>}
            </fieldset>
            </div>
            <div className="qs-settings-dialog__footer">
              <button type="button" className="qs-settings-button" onClick={closeModel} disabled={isSaving || isTesting}>取消</button>
              <button type="submit" className="qs-settings-button qs-settings-button--primary" disabled={isSaving || isTesting || locked}>{isSaving ? "保存中…" : "保存"}</button>
            </div>
          </form>
        </SettingsDialog>
      )}
    </section>
  );
}
