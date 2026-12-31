import { useTranslation } from "../../TranslationContext";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { Keyboard } from "lucide-react";
import { shortcutKeyLabel, shortcutLabel } from "./prototypeTypes";
import type { ShortcutAction, ShortcutMap } from "./prototypeTypes";
import { TRANSLATION_TARGET_LANGUAGES, type HotkeyMode, type TranslationTargetLanguage } from "../../../../shared/types";
import "./ShortcutSection.css";

const LANGUAGE_LABELS: Record<TranslationTargetLanguage, string> = {
  en: "English", "zh-CN": "简体中文", "zh-TW": "繁體中文", ja: "日本語",
  ko: "한국어", fr: "Français", de: "Deutsch", es: "Español",
};

const MODIFIER_ORDER = [
  "AltLeft", "AltRight", "ControlLeft", "ControlRight",
  "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight",
];

// 主进程热键挂起兜底超时为 20 秒，编辑态每 10 秒续期避免长停留误触发全局热键。
const CAPTURE_SUSPEND_RENEW_MS = 10_000;

function orderedCodes(codes: Iterable<string>): string[] {
  return [...new Set(codes)].sort((left, right) => {
    const leftIndex = MODIFIER_ORDER.indexOf(left);
    const rightIndex = MODIFIER_ORDER.indexOf(right);
    if (leftIndex < 0 && rightIndex < 0) return left.localeCompare(right);
    return (leftIndex < 0 ? MODIFIER_ORDER.length : leftIndex)
      - (rightIndex < 0 ? MODIFIER_ORDER.length : rightIndex);
  });
}

function sameShortcut(left: string[], right: string[]): boolean {
  const a = orderedCodes(left);
  const b = orderedCodes(right);
  return a.length === b.length && a.every((code, index) => code === b[index]);
}

export function ShortcutSection({ value, mode, translationTargetLanguage, onTargetLanguageChange, onChange, onModeChange, onCaptureChange }: {
  value: ShortcutMap;
  mode: HotkeyMode;
  translationTargetLanguage: TranslationTargetLanguage;
  onTargetLanguageChange: (language: TranslationTargetLanguage) => void;
  onChange: (value: ShortcutMap) => void;
  onModeChange: (mode: HotkeyMode) => void;
  onCaptureChange?: (capturing: boolean) => void;
}) {
  const t = useTranslation();
  const ACTIONS: { id: ShortcutAction; label: string; description: string }[] = [
    { id: "dictation", label: t("ui.dictate"), description: t(mode === "hold" ? "ui.dictateHoldHelp" : "ui.dictateHelp") },
    { id: "translation", label: t("ui.translate"), description: t("ui.translateHelp") },
  ];
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null);
  const [draft, setDraft] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const pressed = useRef(new Set<string>());
  const chord = useRef(new Set<string>());
  const leftControlAt = useRef<number | null>(null);
  const ignoreMouseClick = useRef(false);
  const buttons = useRef<Partial<Record<ShortcutAction, HTMLButtonElement>>>({});
  const captureActive = capturing !== null;

  useEffect(() => {
    if (!captureActive) return;
    onCaptureChange?.(true);
    const timer = window.setInterval(() => {
      onCaptureChange?.(true);
    }, CAPTURE_SUSPEND_RENEW_MS);
    return () => {
      window.clearInterval(timer);
      onCaptureChange?.(false);
    };
  }, [captureActive, onCaptureChange]);

  function clearCapture() {
    pressed.current.clear();
    chord.current.clear();
    leftControlAt.current = null;
    setDraft([]);
    setError(null);
    setCapturing(null);
  }

  useEffect(() => {
    if (!capturing) return;
    // A system shortcut or switching windows must not leave held keys behind.
    window.addEventListener("blur", clearCapture);
    return () => window.removeEventListener("blur", clearCapture);
  }, [capturing]);

  function beginCapture(action: ShortcutAction) {
    clearCapture();
    ignoreMouseClick.current = false;
    setCapturing(action);
    buttons.current[action]?.focus({ preventScroll: true });
  }

  function addCode(code: string) {
    if (pressed.current.has(code)) return;
    if (!pressed.current.size) {
      chord.current.clear();
      setError(null);
    }
    pressed.current.add(code);
    chord.current.add(code);
    setDraft(orderedCodes(chord.current));
  }

  function releaseCode(code: string) {
    if (!pressed.current.delete(code) || pressed.current.size || !capturing) return;
    const next = orderedCodes(chord.current);
    chord.current.clear();
    leftControlAt.current = null;
    if (!next.length) return;
    const conflict = ACTIONS.find(action => action.id !== capturing && sameShortcut(next, value[action.id]));
    if (conflict) {
      setError(t("ui.conflict", { name: conflict.label }));
      return;
    }
    onChange({ ...value, [capturing]: next });
    clearCapture();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!capturing) return;
    if (event.code === "Tab") {
      clearCapture();
      return; // Keep normal focus navigation, including Shift + Tab.
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.code === "Escape") {
      clearCapture();
      return;
    }
    if (event.repeat || event.nativeEvent.isComposing || !event.code || event.code === "Unidentified") return;
    if (event.code === "ControlLeft") leftControlAt.current = event.timeStamp;
    // Windows may emit a synthetic Left Ctrl immediately before AltGr.
    // Preserve an independently held Ctrl and always preserve Right Ctrl.
    if (event.code === "AltRight" && event.getModifierState("AltGraph")
      && leftControlAt.current !== null && event.timeStamp - leftControlAt.current <= 30) {
      pressed.current.delete("ControlLeft");
      chord.current.delete("ControlLeft");
      leftControlAt.current = null;
    }
    addCode(event.code);
  }

  function handleKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
    if (!capturing || event.code === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    releaseCode(event.code);
  }

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!capturing) {
      ignoreMouseClick.current = false;
      return;
    }
    if (event.pointerType !== "mouse" || event.button < 0 || event.button > 4) return;
    event.preventDefault();
    event.stopPropagation();
    // Suppress the click following a captured left-button release, which
    // would otherwise immediately reopen the editor after saving.
    if (event.button === 0) ignoreMouseClick.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    addCode(`Mouse${event.button}`);
  }

  function handlePointerUp(event: PointerEvent<HTMLButtonElement>) {
    if (!capturing || event.pointerType !== "mouse") return;
    event.preventDefault();
    event.stopPropagation();
    releaseCode(`Mouse${event.button}`);
  }

  return (
    <section id="settings-shortcuts" className="qs-settings-section qs-shortcut-section" aria-labelledby="qs-shortcut-heading">
      <h2 id="qs-shortcut-heading" className="qs-settings-section-heading">
        <Keyboard size={19} aria-hidden="true" />
        {t("ui.shortcuts")}
      </h2>
      <p id="qs-shortcut-instructions" className="qs-shortcut-sr-only">
        {t("ui.shortcutHelp")}
      </p>
      <div className="qs-shortcut-rows">
        <div className="qs-settings-row qs-shortcut-row">
          <div className="qs-shortcut-copy">
            <span id="qs-shortcut-label-mode" className="qs-shortcut-label">{t("ui.hotkeyMode")}</span>
            <p id="qs-shortcut-description-mode" className="qs-shortcut-description">{t("ui.hotkeyModeHelp")}</p>
          </div>
          <div className="qs-shortcut-controls">
            <div
              className="qs-shortcut-mode"
              role="radiogroup"
              aria-labelledby="qs-shortcut-label-mode"
              aria-describedby="qs-shortcut-description-mode"
            >
              {(["toggle", "hold"] as const).map(option => (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={mode === option}
                  className={`qs-shortcut-mode-option${mode === option ? " is-active" : ""}`}
                  onClick={() => { if (mode !== option) onModeChange(option); }}
                >
                  {t(option === "toggle" ? "ui.hotkeyModeToggle" : "ui.hotkeyModeHold")}
                </button>
              ))}
            </div>
          </div>
        </div>
        {ACTIONS.map(action => {
          const active = capturing === action.id;
          const codes = active ? draft : value[action.id];
          const errorId = `qs-shortcut-error-${action.id}`;
          return (
            <div key={action.id} className="qs-settings-row qs-shortcut-row">
              <div className="qs-shortcut-copy">
                <span id={`qs-shortcut-label-${action.id}`} className="qs-shortcut-label">{action.label}</span>
                <p id={`qs-shortcut-description-${action.id}`} className="qs-shortcut-description">{action.description}</p>
              </div>
              <div className="qs-shortcut-controls">
                <div className="qs-shortcut-editor">
                  <button
                    ref={element => { if (element) buttons.current[action.id] = element; }}
                    type="button"
                    className={`qs-shortcut-keybox${active ? " qs-shortcut-keybox-capturing" : ""}${active && error ? " qs-shortcut-keybox-error" : ""}`}
                    aria-label={active ? t("ui.editing", { name: action.label, binding: codes.length ? shortcutLabel(codes, t) : t("ui.waiting") }) : t("ui.changeBinding", { name: action.label, binding: shortcutLabel(codes, t) })}
                    aria-describedby={`qs-shortcut-description-${action.id}${active ? ` qs-shortcut-instructions${error ? ` ${errorId}` : ""}` : ""}`}
                    aria-pressed={active}
                    aria-invalid={active && !!error ? true : undefined}
                    title={active ? t("ui.escape") : t("ui.changeShortcut")}
                    onClick={event => {
                      if (ignoreMouseClick.current && event.detail > 0) {
                        ignoreMouseClick.current = false;
                        return;
                      }
                      if (!active) beginCapture(action.id);
                    }}
                    onKeyDown={active ? handleKeyDown : undefined}
                    onKeyUp={active ? handleKeyUp : undefined}
                    onPointerDown={event => { if (active) handlePointerDown(event); else ignoreMouseClick.current = false; }}
                    onPointerUp={active ? handlePointerUp : undefined}
                    onPointerCancel={() => { if (active) clearCapture(); }}
                    onContextMenu={event => { if (active) event.preventDefault(); }}
                    onBlur={event => {
                      const cancel = event.relatedTarget as HTMLElement | null;
                      if (active && cancel?.dataset.shortcutCancel !== action.id) clearCapture();
                    }}
                  >
                    {active && !codes.length
                      ? <span className="qs-shortcut-placeholder">{t("ui.press")}</span>
                      : codes.map(code => <kbd key={code} className="qs-shortcut-key">{shortcutKeyLabel(code, t)}</kbd>)}
                  </button>
                  {active && (
                    <button
                      type="button"
                      className="qs-settings-icon-button qs-shortcut-cancel"
                      data-shortcut-cancel={action.id}
                      aria-label={t("ui.cancelBinding", { name: action.label })}
                      onClick={() => {
                        clearCapture();
                        buttons.current[action.id]?.focus({ preventScroll: true });
                      }}
                      onKeyDown={event => {
                        if (event.code === "Escape") {
                          event.preventDefault();
                          clearCapture();
                          buttons.current[action.id]?.focus({ preventScroll: true });
                        }
                      }}
                      onBlur={event => {
                        if (event.relatedTarget !== buttons.current[action.id]) clearCapture();
                      }}
                    >{t("common.cancel")}</button>
                  )}
                </div>
                {active && error && <p id={errorId} className="qs-shortcut-error" role="alert">{error}</p>}
              </div>
            </div>
          );
        })}
        <div className="qs-settings-row qs-shortcut-row">
          <div className="qs-shortcut-copy">
            <label htmlFor="qs-translation-language" className="qs-shortcut-label">{t("ui.translationTargetLanguage")}</label>
            <p id="qs-translation-help" className="qs-shortcut-description">{t("ui.translationTargetLanguageHelp")}</p>
          </div>
          <div className="qs-shortcut-controls">
            <select
              id="qs-translation-language"
              aria-describedby="qs-translation-help"
              value={translationTargetLanguage}
              onChange={event => onTargetLanguageChange(event.target.value as TranslationTargetLanguage)}
            >
              {TRANSLATION_TARGET_LANGUAGES.map(language => (
                <option key={language} value={language}>{LANGUAGE_LABELS[language]}</option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </section>
  );
}