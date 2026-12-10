import log from "electron-log/main.js";
import { UiohookKey, uIOhook, type UiohookKeyboardEvent, type UiohookMouseEvent } from "uiohook-napi";
import { matchesHotkeyBinding, parseHotkeyBinding, sameHotkeyBinding, type HotkeyBinding } from "./hotkey-binding";

/**
 * 全局热键（uiohook 键盘/鼠标钩子）：
 * - 长按键：按住说话、松手结束；按住不满判定时长算误触，直接忽略。
 * - 长按位也可以是鼠标侧键（Mouse4/Mouse5），适合手一直在鼠标上的场景。
 * - 改写键：按住对着选中的文字说指令（改写/翻译），松手替换选区。
 */

export interface HotkeyHandlers {
  onHoldStart(rewrite: boolean): void;
  onHoldEnd(rewrite: boolean): void;
  /** 单次短按被防误触吞掉，给出按住说话提示。 */
  onShortTapHint(): void;
  /** 按下瞬间就回调（判定时长之前），用于抢跑建联 */
  onWarmUp(): void;
  /** 物理上按满了判定时长，但主线程卡顿导致按下/松开事件一起迟到、录音从未开始 */
  onHoldStarved(): void;
  /** 录音中按 Esc 取消；返回是否真的取消了会话（否则 Esc 保持系统默认行为） */
  onEscape(): boolean;
}

const KEY_NAMES: Record<string, number> = {
  RightCtrl: UiohookKey.CtrlRight,
  LeftCtrl: UiohookKey.Ctrl,
  RightAlt: UiohookKey.AltRight,
  LeftAlt: UiohookKey.Alt,
  RightShift: UiohookKey.ShiftRight,
  LeftShift: UiohookKey.Shift,
  LeftMeta: UiohookKey.Meta,
  RightMeta: UiohookKey.MetaRight,
  Backspace: UiohookKey.Backspace,
  Enter: UiohookKey.Enter,
  PageUp: UiohookKey.PageUp,
  PageDown: UiohookKey.PageDown,
  End: UiohookKey.End,
  Home: UiohookKey.Home,
  ArrowLeft: UiohookKey.ArrowLeft,
  ArrowRight: UiohookKey.ArrowRight,
  ArrowUp: UiohookKey.ArrowUp,
  ArrowDown: UiohookKey.ArrowDown,
  Insert: UiohookKey.Insert,
  Delete: UiohookKey.Delete,
  NumLock: UiohookKey.NumLock,
  ScrollLock: UiohookKey.ScrollLock,
  PrintScreen: UiohookKey.PrintScreen,
  Semicolon: UiohookKey.Semicolon,
  Equal: UiohookKey.Equal,
  Comma: UiohookKey.Comma,
  Minus: UiohookKey.Minus,
  Period: UiohookKey.Period,
  Slash: UiohookKey.Slash,
  BracketLeft: UiohookKey.BracketLeft,
  Backslash: UiohookKey.Backslash,
  BracketRight: UiohookKey.BracketRight,
  Quote: UiohookKey.Quote,
  NumpadMultiply: UiohookKey.NumpadMultiply,
  NumpadAdd: UiohookKey.NumpadAdd,
  NumpadSubtract: UiohookKey.NumpadSubtract,
  NumpadDecimal: UiohookKey.NumpadDecimal,
  NumpadDivide: UiohookKey.NumpadDivide,
  NumpadEnter: UiohookKey.NumpadEnter,
  Space: UiohookKey.Space,
  CapsLock: UiohookKey.CapsLock,
  Tab: UiohookKey.Tab,
  Backquote: UiohookKey.Backquote,
  ...Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [String(i), UiohookKey[i as 0]]),
  ),
  ...Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => [`Numpad${i}`, UiohookKey[`Numpad${i}` as "Numpad0"]]),
  ),
  ...Object.fromEntries(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => [c, UiohookKey[c as "A"]]),
  ),
  ...Object.fromEntries(
    Array.from({ length: 24 }, (_, i) => [`F${i + 1}`, UiohookKey[`F${i + 1}` as "F1"]]),
  ),
};

const KEYCODE_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(KEY_NAMES).map(([name, code]) => [code, name]),
);
/** uiohook 与 DOM 编号不同：左/右/中分别为 1/2/3，侧键为 4/5。 */
const MOUSE_BUTTONS: Record<string, number> = {
  MouseLeft: 1, MouseRight: 2, MouseMiddle: 3, MouseBack: 4, MouseForward: 5,
};
const MOUSE_BUTTON_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(MOUSE_BUTTONS).map(([name, button]) => [button, name]),
);

export function validHoldHotkey(binding: string): boolean {
  return parseHotkeyBinding(binding, KEY_NAMES, MOUSE_BUTTONS) !== null;
}

export const HOLD_KEY_CHOICES = [
  "RightCtrl",
  "LeftCtrl",
  "RightAlt",
  "RightShift",
  "CapsLock",
  "F1",
  "F2",
  "F3",
  "F4",
  "F8",
  "F9",
  "F10",
  "MouseBack",
  "MouseForward",
  "MouseMiddle",
];

export const REWRITE_KEY_CHOICES = ["Off", ...HOLD_KEY_CHOICES];

// Alt+Space 是 Windows 系统菜单键（弹出窗口菜单并进入菜单模态），不作为可选项

// 打字误触（快速敲击相邻键时蹭到 RightCtrl）通常短于 ~50ms；60ms 以上的短按更像
// 「故意按了但没按住」，值得给一条可教学的提示，而不是静默吞掉让用户以为应用没反应
const SHORT_TAP_HINT_MS = 60;

/** 定时器没跑成但按键时长超出判定值这么多，才算主线程卡顿饿掉了一次长按（排除卡着阈值的短敲 + 定时器抖动） */
const STARVED_MARGIN_MS = 200;

export class HotkeyManager {
  private holdBinding: HotkeyBinding | null = { keys: [UiohookKey.CtrlRight], buttons: [] };
  private rewriteBinding: HotkeyBinding | null = null;
  private readonly pressedKeys = new Set<number>();
  private readonly pressedButtons = new Set<number>();
  // 重配/挂起时仍按住的键：必须先松开，不能把恢复后的 repeat 当作新按下。
  private readonly suppressedKeys = new Set<number>();
  private readonly suppressedButtons = new Set<number>();
  private suspended = false;
  private holdDelayMs = 120;
  private holdTimer: NodeJS.Timeout | null = null;
  private holdActive = false;
  private holdPressed = false;
  /** 长按键按下时刻（uiohook 事件自带的系统时间戳，不受主线程卡顿影响） */
  private holdDownTime = 0;
  private rewriteTimer: NodeJS.Timeout | null = null;
  private rewriteActive = false;
  private rewritePressed = false;
  private started = false;
  private capture: ((name: string | null) => void) | null = null;
  /** 刚被录制的键：松开前吃掉系统 key repeat 的 keydown，避免误触发录音 */
  private captureSwallowKeycode = -1;
  private captureSwallowMouseButton = 0;
  private readonly keyDownListener = (ev: UiohookKeyboardEvent): void => this.onKeyDown(ev);
  private readonly keyUpListener = (ev: UiohookKeyboardEvent): void => this.onKeyUp(ev);
  private readonly mouseDownListener = (ev: UiohookMouseEvent): void => this.onMouseDown(ev);
  private readonly mouseUpListener = (ev: UiohookMouseEvent): void => this.onMouseUp(ev);

  constructor(private handlers: HotkeyHandlers) {}

  configure(
    hotkeyHold: string,
    holdDelayMs: number,
    hotkeyRewrite = "Off",
  ): void {
    this.capture?.(null);
    this.resetInputState();
    this.holdBinding = parseHotkeyBinding(hotkeyHold, KEY_NAMES, MOUSE_BUTTONS);
    if (!this.holdBinding) log.warn(`Unsupported hold hotkey disabled: ${hotkeyHold}`);
    this.rewriteBinding = !hotkeyRewrite || hotkeyRewrite === "Off"
      ? null : parseHotkeyBinding(hotkeyRewrite, KEY_NAMES, MOUSE_BUTTONS);
    if (hotkeyRewrite && hotkeyRewrite !== "Off" && !this.rewriteBinding) {
      log.warn(`Unsupported rewrite hotkey disabled: ${hotkeyRewrite}`);
    }
    if (sameHotkeyBinding(this.holdBinding, this.rewriteBinding)) this.rewriteBinding = null;
    this.holdDelayMs = holdDelayMs;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    uIOhook.on("keydown", this.keyDownListener);
    uIOhook.on("keyup", this.keyUpListener);
    uIOhook.on("mousedown", this.mouseDownListener);
    uIOhook.on("mouseup", this.mouseUpListener);
    uIOhook.start();
  }

  stop(): void {
    this.capture?.(null);
    this.resetInputState();
    this.captureSwallowKeycode = -1;
    this.captureSwallowMouseButton = 0;
    this.suppressedKeys.clear();
    this.suppressedButtons.clear();
    if (!this.started) return;
    this.started = false;
    uIOhook.removeListener("keydown", this.keyDownListener);
    uIOhook.removeListener("keyup", this.keyUpListener);
    uIOhook.removeListener("mousedown", this.mouseDownListener);
    uIOhook.removeListener("mouseup", this.mouseUpListener);
    uIOhook.stop();
  }

  /** 设置页录制 DOM 快捷键期间调用；挂起取消当前长按，恢复时从空按键状态开始。 */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    this.resetInputState(suspended);
  }

  private resetInputState(cancel = false, preservePressed = false): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    if (this.rewriteTimer) clearTimeout(this.rewriteTimer);
    this.holdTimer = this.rewriteTimer = null;
    const holdActive = this.holdActive;
    const rewriteActive = this.rewriteActive;
    this.holdActive = this.rewriteActive = this.holdPressed = this.rewritePressed = false;
    this.holdDownTime = 0;
    if (!preservePressed) {
      for (const key of this.pressedKeys) this.suppressedKeys.add(key);
      for (const button of this.pressedButtons) this.suppressedButtons.add(button);
      this.pressedKeys.clear();
      this.pressedButtons.clear();
    }
    // 取消接口未接住会话时仍配对发出 end，避免录音一直等不到松键。
    if (cancel && (holdActive || rewriteActive) && this.handlers.onEscape()) return;
    if (holdActive) this.handlers.onHoldEnd(false);
    if (rewriteActive) this.handlers.onHoldEnd(true);
  }

  /**
   * 录制下一次按键/鼠标侧键作为长按位；Esc 或超时取消，录制期间不触发热键。
   * 不支持的键（长按位只收单键）返回 "unsupported"，由设置页就地提示而不是静默失败。
   */
  captureNext(timeoutMs = 10000): Promise<string | null> {
    this.capture?.(null);
    this.resetInputState(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.capture === done) this.capture = null;
        resolve(null);
      }, timeoutMs);
      const done = (name: string | null): void => {
        clearTimeout(timer);
        this.capture = null;
        resolve(name);
      };
      this.capture = done;
    });
  }

  private onMouseDown(ev: UiohookMouseEvent): void {
    const button = ev.button as number;
    if (this.capture) {
      const name = MOUSE_BUTTON_NAMES[button];
      if (name) {
        this.captureSwallowMouseButton = button;
        this.capture(name);
      } else this.capture("unsupported");
      return;
    }
    if (this.suspended) {
      this.suppressedButtons.add(button);
      return;
    }
    if (this.suppressedButtons.has(button) || button === this.captureSwallowMouseButton || this.pressedButtons.has(button)) return;
    this.pressedButtons.add(button);
    if (this.holdBinding?.buttons.includes(button) && this.matches(this.holdBinding)) this.pressHold(ev.time);
    else if (this.rewriteBinding?.buttons.includes(button) && this.matches(this.rewriteBinding)) this.pressRewrite();
  }

  private onMouseUp(ev: UiohookMouseEvent): void {
    const button = ev.button as number;
    this.suppressedButtons.delete(button);
    if (button === this.captureSwallowMouseButton) this.captureSwallowMouseButton = 0;
    this.pressedButtons.delete(button);
    this.releaseIncompleteBindings(ev.time);
  }

  private matches(binding: HotkeyBinding | null): boolean {
    return matchesHotkeyBinding(binding, this.pressedKeys, this.pressedButtons);
  }

  private releaseIncompleteBindings(time: number): void {
    if (this.holdPressed && !this.matches(this.holdBinding)) this.releaseHold(time);
    if (this.rewritePressed && !this.matches(this.rewriteBinding)) this.releaseRewrite();
  }

  private pressHold(time: number): void {
    if (this.holdPressed) return; // 系统 key repeat
    this.holdPressed = true;
    this.holdDownTime = time;
    log.info("hotkey hold: down");
    this.handlers.onWarmUp();
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      if (this.suspended || !this.holdPressed || !this.matches(this.holdBinding)) return;
      this.holdActive = true;
      log.info("hotkey hold: start");
      this.handlers.onHoldStart(false);
    }, this.holdDelayMs);
  }

  private releaseHold(time: number): void {
    if (!this.holdPressed) return; // 没按下过的松键（合成输入残留的孤儿 keyup）
    this.holdPressed = false;
    const heldMs = time - this.holdDownTime;
    log.info(`hotkey hold: up (timer=${!!this.holdTimer} active=${this.holdActive} held=${heldMs}ms)`);
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
      if (heldMs >= this.holdDelayMs + STARVED_MARGIN_MS) {
        // 按键时间戳显示用户确实按满了，只是主线程卡住让定时器没跑成、按下松开一起到：
        // 录音根本没开始，不能当误触静默吞掉，不再启动录音
        log.warn(`hotkey hold: starved (held ${heldMs}ms, timer never fired)`);
        this.handlers.onHoldStarved();
        return;
      }
      if (heldMs >= SHORT_TAP_HINT_MS) this.handlers.onShortTapHint();
      return;
    }
    if (this.holdActive) {
      this.holdActive = false;
      this.handlers.onHoldEnd(false);
    }
  }

  private pressRewrite(): void {
    if (this.rewritePressed) return;
    this.rewritePressed = true;
    this.rewriteTimer = setTimeout(() => {
      this.rewriteTimer = null;
      if (this.suspended || !this.rewritePressed || !this.matches(this.rewriteBinding)) return;
      this.rewriteActive = true;
      this.handlers.onHoldStart(true);
    }, this.holdDelayMs);
  }

  private releaseRewrite(): void {
    this.rewritePressed = false;
    if (this.rewriteTimer) {
      clearTimeout(this.rewriteTimer);
      this.rewriteTimer = null;
      return;
    }
    if (this.rewriteActive) {
      this.rewriteActive = false;
      this.handlers.onHoldEnd(true);
    }
  }

  private onKeyDown(ev: UiohookKeyboardEvent): void {
    if (this.capture) {
      if (ev.keycode === UiohookKey.Escape) this.capture(null);
      else {
        const name = KEYCODE_NAMES[ev.keycode];
        if (name) {
          this.captureSwallowKeycode = ev.keycode;
          this.capture(name);
        } else {
          this.capture("unsupported");
        }
      }
      return;
    }
    if (this.suspended) {
      this.suppressedKeys.add(ev.keycode);
      return;
    }
    if (this.suppressedKeys.has(ev.keycode) || ev.keycode === this.captureSwallowKeycode || this.pressedKeys.has(ev.keycode)) return;
    this.pressedKeys.add(ev.keycode);
    if (ev.keycode === UiohookKey.Escape) {
      // 取消后清掉本次按住状态：随后的松键不再触发落字/改写。
      if (this.handlers.onEscape()) {
        this.holdActive = this.rewriteActive = false;
        // 保留物理按下状态到松键，避免取消后 key repeat 立即重新开始录音。
        this.resetInputState(false, true);
      }
      return;
    }
    if (this.holdBinding?.keys.includes(ev.keycode) && this.matches(this.holdBinding)) {
      this.pressHold(ev.time);
      return;
    }
    if (this.rewriteBinding?.keys.includes(ev.keycode) && this.matches(this.rewriteBinding)) {
      this.pressRewrite();
      return;
    }
  }

  private onKeyUp(ev: UiohookKeyboardEvent): void {
    this.suppressedKeys.delete(ev.keycode);
    this.pressedKeys.delete(ev.keycode);
    if (ev.keycode === this.captureSwallowKeycode) {
      this.captureSwallowKeycode = -1;
      return;
    }
    this.releaseIncompleteBindings(ev.time);
  }
}
