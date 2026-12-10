import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  globalShortcut: { register: vi.fn(() => true), unregisterAll: vi.fn() },
}));
vi.mock("electron-log/main.js", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("uiohook-napi", async () => {
  const { EventEmitter } = await import("node:events");
  const { readFileSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { runInNewContext } = await import("node:vm");
  // 使用已安装库的完整键码表，只替换原生钩子，测试不会加载或启动本机键盘钩子。
  const source = readFileSync(createRequire(import.meta.url).resolve("uiohook-napi"), "utf8");
  const table = source.match(/exports\.UiohookKey = (\{[\s\S]*?\n\});/);
  if (!table) throw new Error("uiohook key constants not found");
  return {
    UiohookKey: runInNewContext("(" + table[1] + ")"),
    uIOhook: Object.assign(new EventEmitter(), { start: vi.fn(), stop: vi.fn() }),
  };
});

import { globalShortcut } from "electron";
import log from "electron-log/main.js";
import { UiohookKey as K, uIOhook } from "uiohook-napi";
import { HotkeyManager, type HotkeyHandlers } from "./hotkey";
import { matchesHotkeyBinding, parseHotkeyBinding, sameHotkeyBinding } from "./hotkey-binding";

let handlers: HotkeyHandlers;
let manager: HotkeyManager;
const delay = 120;
function configure(hold = "RightAlt+RightCtrl", rewrite = "Off"): void {
  manager.configure(hold, delay, rewrite);
}
function down(keycode: number, altKey = false): void {
  uIOhook.emit("keydown", { keycode, time: Date.now(), altKey });
}
function up(keycode: number): void {
  uIOhook.emit("keyup", { keycode, time: Date.now() });
}
function mouseDown(button: number): void {
  uIOhook.emit("mousedown", { button, time: Date.now() });
}
function mouseUp(button: number): void {
  uIOhook.emit("mouseup", { button, time: Date.now() });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  vi.clearAllMocks();
  handlers = {
    onHoldStart: vi.fn(), onHoldEnd: vi.fn(),
    onShortTapHint: vi.fn(), onWarmUp: vi.fn(), onHoldStarved: vi.fn(),
    onEscape: vi.fn(() => false),
  };
  manager = new HotkeyManager(handlers);
  configure();
  manager.start();
});
afterEach(() => {
  manager.stop();
  vi.useRealTimers();
});

describe("hold combinations", () => {
  it.each([
    ["RightAlt+RightCtrl", K.AltRight, K.CtrlRight],
    ["RightAlt+RightCtrl", K.CtrlRight, K.AltRight],
    ["LeftCtrl+Space", K.Ctrl, K.Space],
    ["LeftCtrl+Space", K.Space, K.Ctrl],
  ])("%s starts only after both components (%i, %i)", (binding, first, last) => {
    configure(binding);
    down(first);
    vi.advanceTimersByTime(delay * 2);
    expect(handlers.onWarmUp).not.toHaveBeenCalled();
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(last);
    expect(handlers.onWarmUp).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(delay - 1);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
    down(last); down(first);
    vi.advanceTimersByTime(delay * 2);
    expect(handlers.onWarmUp).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    up(first);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
    up(last); up(first);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it.each([K.Ctrl, K.Space])("release either component ends once (%i)", (released) => {
    configure("LeftCtrl+Space");
    down(K.Ctrl); down(K.Space);
    vi.advanceTimersByTime(delay);
    up(released);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
    up(K.Ctrl); up(K.Space);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it("requires the correct side and does not mistake unrelated keys for the hold key", () => {
    down(K.Alt); down(K.CtrlRight); down(K.A);
    vi.advanceTimersByTime(delay * 2);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.AltRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("cancels the delay if a component is released and rearms on a fresh complete chord", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(30);
    up(K.AltRight);
    vi.advanceTimersByTime(delay * 2);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    down(K.CtrlRight); // Repeat of a component still held cannot complete the chord.
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.AltRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("supports three components including DOM digit and Meta names", () => {
    configure("LeftMeta+1+A");
    down(K.Meta); down(K[1]);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.A);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
    up(K[1]);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each(["Unknown+RightCtrl", "RightCtrl+", "", "RightCtrl+RightCtrl", "Escape"]) (
    "rejects %s without falling back to RightCtrl", (binding) => {
      configure(binding);
      down(K.CtrlRight);
      vi.advanceTimersByTime(delay);
      expect(handlers.onHoldStart).not.toHaveBeenCalled();
      expect(handlers.onWarmUp).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalled();
    },
  );

  it("preserves the single RightCtrl binding without unrelated-key retriggers", () => {
    configure("RightCtrl");
    down(K.A);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    down(K.B); down(K.B);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
    up(K.B);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    up(K.CtrlRight);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("mouse combinations", () => {
  it.each([
    ["MouseLeft", 1], ["MouseRight", 2], ["MouseMiddle", 3],
    ["MouseBack", 4], ["MouseForward", 5],
  ])("supports LeftCtrl+%s in either press order", (name, button) => {
    configure("LeftCtrl+" + name);
    mouseDown(button);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.Ctrl);
    vi.advanceTimersByTime(delay);
    mouseDown(button); down(K.Ctrl);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
    mouseUp(button);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
    up(K.Ctrl);
    down(K.Ctrl); mouseDown(button);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(2);
    up(K.Ctrl);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(2);
  });

  it("supports mouse-only combinations and releases on either button", () => {
    configure("MouseBack+MouseForward");
    mouseDown(4);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    mouseDown(5);
    vi.advanceTimersByTime(delay);
    mouseUp(4); mouseUp(5);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
  });
});

describe("state cleanup and suspension", () => {
  it("configure ends an active hold and forgets old pressed components", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    configure("LeftCtrl+Space");
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
    down(K.Space);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    up(K.CtrlRight); up(K.AltRight);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(1);
    down(K.Ctrl);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(2);
  });

  it.each(["configure", "stop", "suspend", "capture"])("%s clears pending hold/rewrite timers", async (action) => {
    configure("RightCtrl", "F8");
    down(K.CtrlRight);
    vi.advanceTimersByTime(70);
    up(K.CtrlRight);
    vi.mocked(handlers.onShortTapHint).mockClear();
    down(K.F8); // Pending rewrite timer.
    if (action === "configure") configure();
    if (action === "stop") manager.stop();
    if (action === "suspend") manager.setSuspended(true);
    if (action === "capture") {
      const captured = manager.captureNext();
      down(K.Escape);
      expect(await captured).toBeNull();
    }
    vi.advanceTimersByTime(1000);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    expect(handlers.onShortTapHint).not.toHaveBeenCalled();
  });

  it("suspension cancels an active session through onEscape and suppresses every hotkey", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    vi.mocked(handlers.onEscape).mockReturnValue(true);
    manager.setSuspended(true);
    manager.setSuspended(true);
    expect(handlers.onEscape).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    up(K.CtrlRight); down(K.CtrlRight); down(K.Q, true); down(K[1], true);
    mouseDown(4);
    vi.advanceTimersByTime(1000);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    manager.setSuspended(false);
    down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    down(K.AltRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    up(K.CtrlRight); up(K.AltRight);
    down(K.CtrlRight); down(K.AltRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(2);
  });

  it("suspension falls back to a paired end when cancellation does not handle the session", () => {
    configure("RightCtrl", "F8");
    down(K.F8);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(true);
    manager.setSuspended(true);
    expect(handlers.onEscape).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(true);
    up(K.F8);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it("ignores repeats of keys and mouse buttons pressed while settings capture is suspended", () => {
    configure("LeftCtrl+MouseLeft");
    manager.setSuspended(true);
    down(K.Ctrl); mouseDown(1);
    configure("LeftCtrl+MouseLeft");
    manager.setSuspended(false);
    down(K.Ctrl); mouseDown(1);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    up(K.Ctrl); mouseUp(1);
    down(K.Ctrl); mouseDown(1);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("stop ends an active session and restart does not duplicate listeners", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    manager.stop(); manager.stop();
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(false);
    expect(uIOhook.listenerCount("keydown")).toBe(0);
    manager.start();
    expect(uIOhook.listenerCount("keydown")).toBe(1);
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(2);
  });

  it("Escape keeps held components consumed until a real release", () => {
    configure("RightCtrl");
    down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    vi.mocked(handlers.onEscape).mockReturnValue(true);
    down(K.Escape); down(K.CtrlRight); down(K.A);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    up(K.CtrlRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(2);
  });

  it("Escape cancellation does not send end or act on residual releases", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    vi.mocked(handlers.onEscape).mockReturnValue(true);
    down(K.Escape);
    up(K.AltRight); up(K.CtrlRight);
    vi.advanceTimersByTime(1000);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    expect(handlers.onShortTapHint).not.toHaveBeenCalled();
  });
});

describe("legacy hotkeys and capture", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9] as const)("leaves Alt+%i unhandled", (digit) => {
    configure("RightCtrl", "F8");
    const keycode = K[digit];
    // Cover both the physical Alt state and events carrying only the Alt flag.
    down(K.Alt); down(keycode); down(keycode);
    up(keycode); up(K.Alt);
    down(keycode, true); up(keycode);
    vi.advanceTimersByTime(1000);
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
    expect(globalShortcut.register).not.toHaveBeenCalled();
  });

  it("captures Alt+1 as an ordinary digit without activating a shortcut", async () => {
    const captured = manager.captureNext();
    down(K[1], true);
    expect(await captured).toBe("1");
    down(K[1], true);
    vi.advanceTimersByTime(1000);
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
    up(K[1]);
  });

  it("preserves rewrite and leaves the removed Alt shortcut inactive", () => {
    configure("RightCtrl", "F8");
    down(K.F8); vi.advanceTimersByTime(delay); down(K.F8); up(K.F8);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(true);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith(true);
    down(K.Alt); down(K.Q); down(K.Q);
    up(K.Q); down(K.Q);
  });

  it("two short taps never start a recording", () => {
    for (let i = 0; i < 2; i++) {
      down(K.AltRight); down(K.CtrlRight);
      vi.advanceTimersByTime(70);
      up(K.CtrlRight); up(K.AltRight);
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(500);
    expect(handlers.onShortTapHint).toHaveBeenCalledTimes(2);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
  });

  it("preserves the short-tap hint and starved hold detection", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(70);
    up(K.AltRight); up(K.CtrlRight);
    vi.advanceTimersByTime(400);
    expect(handlers.onShortTapHint).toHaveBeenCalledTimes(1);
    down(K.AltRight); down(K.CtrlRight);
    vi.setSystemTime(Date.now() + delay + 200);
    up(K.CtrlRight);
    expect(handlers.onHoldStarved).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
  });

  it("captures a keyboard key and swallows repeat until released", async () => {
    configure("RightCtrl");
    const captured = manager.captureNext();
    down(K.CtrlRight);
    expect(await captured).toBe("RightCtrl");
    configure("RightCtrl"); // Saving the captured setting must retain repeat suppression.
    down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    up(K.CtrlRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("captures mouse buttons without activating the captured binding", async () => {
    configure("MouseLeft");
    const captured = manager.captureNext();
    mouseDown(1);
    expect(await captured).toBe("MouseLeft");
    configure("MouseLeft");
    mouseDown(1);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    mouseUp(1); mouseDown(1);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("cancels capture on Escape, timeout, configure and stop", async () => {
    let captured = manager.captureNext();
    down(K.Escape);
    expect(await captured).toBeNull();
    captured = manager.captureNext(10);
    vi.advanceTimersByTime(10);
    expect(await captured).toBeNull();
    captured = manager.captureNext();
    configure();
    expect(await captured).toBeNull();
    captured = manager.captureNext();
    manager.stop();
    expect(await captured).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("disables rewrite when its reordered binding equals hold", () => {
    configure("RightAlt+RightCtrl", "RightCtrl+RightAlt");
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("does not register an application-wide toggle shortcut", () => {
    configure("RightCtrl", "F8");
    down(K.Alt); down(K.Q); down(K.Q); up(K.Q); up(K.Alt);
    vi.advanceTimersByTime(1000);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    expect(globalShortcut.register).not.toHaveBeenCalled();
  });
});

describe("binding validation", () => {
  const keys = { RightCtrl: 1, LeftCtrl: 2 };
  const buttons = { MouseLeft: 1 };
  it("keeps mouse and keyboard codes independent and normalizes component order", () => {
    const binding = parseHotkeyBinding(" RightCtrl + MouseLeft ", keys, buttons);
    expect(binding).toEqual({ keys: [1], buttons: [1] });
    expect(matchesHotkeyBinding(binding, new Set([1]), new Set())).toBe(false);
    expect(matchesHotkeyBinding(binding, new Set([1]), new Set([1]))).toBe(true);
    expect(sameHotkeyBinding(binding, parseHotkeyBinding("MouseLeft+RightCtrl", keys, buttons))).toBe(true);
  });
  it.each(["", "+RightCtrl", "RightCtrl+", "RightCtrl++MouseLeft", "Unknown", "toString", "RightCtrl+RightCtrl"])(
    "rejects invalid binding %s", (value) => {
      expect(parseHotkeyBinding(value, keys, buttons)).toBeNull();
      expect(matchesHotkeyBinding(null, new Set([1]), new Set([1]))).toBe(false);
    },
  );
});
