import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { Keyboard } from "lucide-react";
import { shortcutKeyLabel, shortcutLabel } from "./prototypeTypes";
import type { ShortcutAction, ShortcutMap } from "./prototypeTypes";
import "./ShortcutSection.css";

const ACTIONS: { id: ShortcutAction; label: string; description: string }[] = [
  { id: "dictation", label: "口述", description: "按住快捷键录音，松开后将文字输入到光标处。" },
  { id: "translation", label: "翻译", description: "翻译功能尚未启用。" },
  { id: "question", label: "问任何问题", description: "问答功能尚未启用。" },
];
const MODIFIER_ORDER = [
  "AltLeft", "AltRight", "ControlLeft", "ControlRight",
  "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight",
];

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

export function ShortcutSection({ value, onChange, onCaptureChange }: {
  value: ShortcutMap;
  onChange: (value: ShortcutMap) => void;
  onCaptureChange?: (capturing: boolean) => void;
}) {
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
    return () => onCaptureChange?.(false);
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
      setError(`与“${conflict.label}”快捷键重复，请重新输入`);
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
        快捷键
      </h2>
      <p id="qs-shortcut-instructions" className="qs-shortcut-sr-only">
        按下按键或鼠标按钮，全部松开后保存。Esc 取消，Tab 离开编辑。
      </p>
      <div className="qs-shortcut-rows">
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
                    aria-label={active ? `更改${action.label}快捷键，${codes.length ? shortcutLabel(codes) : "等待输入"}` : `更改${action.label}快捷键，当前 ${shortcutLabel(codes)}`}
                    aria-describedby={`qs-shortcut-description-${action.id}${active ? ` qs-shortcut-instructions${error ? ` ${errorId}` : ""}` : ""}`}
                    aria-pressed={active}
                    aria-invalid={active && !!error ? true : undefined}
                    title={active ? "Esc 取消" : "更改快捷键"}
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
                      ? <span className="qs-shortcut-placeholder">按下按键或鼠标按钮</span>
                      : codes.map(code => <kbd key={code} className="qs-shortcut-key">{shortcutKeyLabel(code)}</kbd>)}
                  </button>
                  {active && (
                    <button
                      type="button"
                      className="qs-settings-icon-button qs-shortcut-cancel"
                      data-shortcut-cancel={action.id}
                      aria-label={`取消更改${action.label}快捷键`}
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
                    >取消</button>
                  )}
                </div>
                {active && error && <p id={errorId} className="qs-shortcut-error" role="alert">{error}</p>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}