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
function configure(hold = "RightAlt+RightCtrl", rewrite = "Off", mode: "toggle" | "hold" = "hold"): void {
  manager.configure(hold, delay, rewrite, "Off", mode);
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
    onHoldStart: vi.fn(), onHoldEnd: vi.fn(), onToggle: vi.fn(),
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
    down(last); down(first);
    vi.advanceTimersByTime(delay * 2);
    expect(handlers.onWarmUp).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldStart).toHaveBeenCalledTimes(1);
    up(first);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
    up(last); up(first);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it.each([K.Ctrl, K.Space])("release either component ends once (%i)", (released) => {
    configure("LeftCtrl+Space");
    down(K.Ctrl); down(K.Space);
    vi.advanceTimersByTime(delay);
    up(released);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
    up(K.Ctrl); up(K.Space);
    expect(handlers.onHoldEnd).toHaveBeenCalledTimes(1);
  });

  it("requires the correct side and does not mistake unrelated keys for the hold key", () => {
    down(K.Alt); down(K.CtrlRight); down(K.A);
    vi.advanceTimersByTime(delay * 2);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.AltRight);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
  });

  it("supports three components including DOM digit and Meta names", () => {
    configure("LeftMeta+1+A");
    down(K.Meta); down(K[1]);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    down(K.A);
    vi.advanceTimersByTime(delay);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
    up(K[1]);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
    up(K.B);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    up(K.CtrlRight);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
    mouseUp(button);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
  });
});

describe("state cleanup and suspension", () => {
  it("configure ends an active hold and forgets old pressed components", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    configure("LeftCtrl+Space");
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("rewrite");
    manager.setSuspended(true);
    expect(handlers.onEscape).toHaveBeenCalledTimes(1);
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("rewrite");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
  });

  it("stop ends an active session and restart does not duplicate listeners", () => {
    down(K.AltRight); down(K.CtrlRight);
    vi.advanceTimersByTime(delay);
    manager.stop(); manager.stop();
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("rewrite");
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("rewrite");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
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
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("hold");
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

describe("toggle mode", () => {
  it("triggers immediately on keydown, ignores key-repeat, ignores release, and triggers again on second press", () => {
    configure("RightCtrl", "F8", "toggle");
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    expect(handlers.onToggle).toHaveBeenLastCalledWith("hold");
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    expect(handlers.onWarmUp).not.toHaveBeenCalled();

    // Key-repeat while held must not retrigger toggle.
    down(K.CtrlRight);
    down(K.CtrlRight);
    vi.advanceTimersByTime(delay + 300);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);

    // Releasing the key only resets the pressed lock; never emits holdEnd, shortTapHint, or holdStarved.
    vi.setSystemTime(Date.now() + 70);
    up(K.CtrlRight);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    expect(handlers.onShortTapHint).not.toHaveBeenCalled();
    expect(handlers.onHoldStarved).not.toHaveBeenCalled();

    // Second press triggers toggle again immediately (0ms delay).
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(2);
    expect(handlers.onToggle).toHaveBeenLastCalledWith("hold");
    vi.setSystemTime(Date.now() + delay + 400);
    up(K.CtrlRight);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    expect(handlers.onShortTapHint).not.toHaveBeenCalled();
    expect(handlers.onHoldStarved).not.toHaveBeenCalled();
    expect(globalShortcut.register).not.toHaveBeenCalled();
  });

  it("triggers chord immediately on completing edge, ignores component repeats, and rearms after releasing either key", () => {
    configure("RightAlt+RightCtrl", "Off", "toggle");
    down(K.AltRight);
    expect(handlers.onToggle).not.toHaveBeenCalled();
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    expect(handlers.onToggle).toHaveBeenLastCalledWith("hold");

    // Repeats of either component while chord is held do not retrigger.
    down(K.CtrlRight);
    down(K.AltRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);

    // Releasing one component clears the pressed lock without ending recording.
    up(K.CtrlRight);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();

    // Pressing completing component again triggers the second toggle edge.
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(2);
    up(K.CtrlRight);
    up(K.AltRight);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
  });

  it("supports mouse buttons and keyboard+mouse chords in toggle mode", () => {
    configure("LeftCtrl+MouseBack", "Off", "toggle");
    down(K.Ctrl);
    expect(handlers.onToggle).not.toHaveBeenCalled();
    mouseDown(4);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    expect(handlers.onToggle).toHaveBeenLastCalledWith("hold");
    mouseDown(4);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    mouseUp(4);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    mouseDown(4);
    expect(handlers.onToggle).toHaveBeenCalledTimes(2);
    mouseUp(4);
    up(K.Ctrl);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
  });

  it("routes rewrite binding through onToggle with the same press-edge semantics", () => {
    configure("RightCtrl", "F8", "toggle");
    down(K.F8);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    expect(handlers.onToggle).toHaveBeenLastCalledWith("rewrite");
    down(K.F8);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    up(K.F8);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    down(K.F8);
    expect(handlers.onToggle).toHaveBeenCalledTimes(2);
    expect(handlers.onToggle).toHaveBeenLastCalledWith("rewrite");
    up(K.F8);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
  });

  it("preserves capture swallow, suspension, Escape, and stop semantics in toggle mode", async () => {
    configure("RightCtrl", "F8", "toggle");
    const captured = manager.captureNext();
    down(K.CtrlRight);
    expect(await captured).toBe("RightCtrl");
    configure("RightCtrl", "F8", "toggle");
    down(K.CtrlRight); // Swallowed key-repeat from capture must not toggle.
    expect(handlers.onToggle).not.toHaveBeenCalled();
    up(K.CtrlRight);
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    up(K.CtrlRight);

    // Suspended keys pressed during settings capture stay suppressed until released after resume.
    manager.setSuspended(true);
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    manager.setSuspended(false);
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(1);
    up(K.CtrlRight);
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(2);

    // Escape cancels and keeps held key consumed until release.
    vi.mocked(handlers.onEscape).mockReturnValue(true);
    down(K.Escape);
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(2);
    up(K.CtrlRight);
    down(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledTimes(3);

    manager.stop();
    expect(uIOhook.listenerCount("keydown")).toBe(0);
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
  });
});

describe("translation bindings", () => {
  it.each(["hold", "toggle"] as const)("routes all three actions in %s mode", mode => {
    manager.configure("RightCtrl", delay, "F8", "RightAlt", mode);
    const keys = [K.CtrlRight, K.F8, K.AltRight];
    for (const [index, key] of keys.entries()) {
      down(key);
      if (mode === "toggle") expect(handlers.onToggle).toHaveBeenCalledTimes(index + 1);
      down(key);
      vi.advanceTimersByTime(delay - 1);
      if (mode === "hold") expect(handlers.onHoldStart).toHaveBeenCalledTimes(vi.mocked(handlers.onHoldEnd).mock.calls.length);
      vi.advanceTimersByTime(1);
      up(key);
    }
    const calls = [["hold"], ["rewrite"], ["translation"]];
    if (mode === "toggle") {
      expect(vi.mocked(handlers.onToggle!).mock.calls).toEqual(calls);
      expect(handlers.onHoldEnd).not.toHaveBeenCalled();
    } else {
      expect(vi.mocked(handlers.onHoldStart).mock.calls).toEqual(calls);
      expect(vi.mocked(handlers.onHoldEnd).mock.calls).toEqual(calls);
    }
    expect(globalShortcut.register).not.toHaveBeenCalled();
  });

  it.each([
    ["RightAlt+RightCtrl", "RightCtrl+RightAlt", "RightCtrl+RightAlt", "hold"],
    ["F8", "RightCtrl+RightAlt", "RightAlt+RightCtrl", "translation"],
  ])("resolves reordered duplicates with priority for %s", (hold, rewrite, translation, expected) => {
    manager.configure(hold, delay, rewrite, translation, "toggle");
    down(K.CtrlRight);
    down(K.AltRight);
    expect(handlers.onToggle).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("cancels the pending toggle when RightCtrl+T completes", () => {
    manager.configure("RightCtrl", delay, "F8", "RightCtrl+T", "toggle");
    down(K.CtrlRight);
    expect(handlers.onToggle).not.toHaveBeenCalled();
    down(K.T);
    expect(handlers.onToggle).toHaveBeenCalledExactlyOnceWith("translation");
    up(K.T);
    up(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledExactlyOnceWith("translation");
  });

  it("cancels a deferred toggle on Escape even when no recording is active", () => {
    manager.configure("RightCtrl", delay, "F8", "RightCtrl+T", "toggle");
    vi.mocked(handlers.onEscape).mockReturnValue(false);
    down(K.CtrlRight);
    down(K.Escape);
    up(K.Escape);
    up(K.CtrlRight);
    expect(handlers.onEscape).toHaveBeenCalledOnce();
    expect(handlers.onToggle).not.toHaveBeenCalled();
    down(K.CtrlRight);
    up(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledExactlyOnceWith("hold");
  });

  it("toggles a standalone RightCtrl on release when it prefixes a chord", () => {
    manager.configure("RightCtrl", delay, "F8", "RightCtrl+T", "toggle");
    down(K.CtrlRight);
    down(K.CtrlRight);
    expect(handlers.onToggle).not.toHaveBeenCalled();
    up(K.CtrlRight);
    expect(handlers.onToggle).toHaveBeenCalledExactlyOnceWith("hold");
  });

  it("gives a completed chord priority on the same toggle press", () => {
    manager.configure("RightAlt", delay, "F8", "RightCtrl+RightAlt", "toggle");
    down(K.CtrlRight);
    down(K.AltRight);
    up(K.CtrlRight);
    up(K.AltRight);
    expect(handlers.onToggle).toHaveBeenCalledExactlyOnceWith("translation");
  });

  it("prefers a chord to its pending single key or mouse button", () => {
    manager.configure("RightAlt", delay, "MouseBack", "RightCtrl+RightAlt+MouseBack");
    down(K.AltRight);
    down(K.CtrlRight);
    mouseDown(4);
    vi.advanceTimersByTime(delay);
    mouseUp(4);
    up(K.AltRight);
    expect(handlers.onHoldStart).toHaveBeenCalledExactlyOnceWith("translation");
    expect(handlers.onHoldEnd).toHaveBeenCalledExactlyOnceWith("translation");
  });

  it.each(["stop", "suspend", "capture", "escape"])("clears a pending translation on %s", action => {
    manager.configure("RightCtrl", delay, "F8", "RightAlt");
    down(K.AltRight);
    if (action === "stop") manager.stop();
    if (action === "suspend") manager.setSuspended(true);
    if (action === "capture") void manager.captureNext();
    if (action === "escape") {
      vi.mocked(handlers.onEscape).mockReturnValue(true);
      down(K.Escape);
    }
    vi.advanceTimersByTime(delay);
    up(K.AltRight);
    expect(handlers.onHoldStart).not.toHaveBeenCalled();
    expect(handlers.onHoldEnd).not.toHaveBeenCalled();
  });
});
