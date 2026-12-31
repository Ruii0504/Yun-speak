// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordState } from "../../../shared/types";
import { captionStep, commonPrefixLength, useCaptionTypewriter } from "./captionTypewriter";

it("counts complete Unicode code points and accelerates beyond twelve pending characters", () => {
  expect(commonPrefixLength("A😀𠀀旧", Array.from("A😀𠀀新"))).toBe(3);
  expect(captionStep(12, 64).count).toBe(0);
  expect(captionStep(12, 65).count).toBe(1);
  expect(captionStep(18, 50).count).toBe(1);
  expect(captionStep(24, 65).count).toBe(2);
  expect(captionStep(48, 33).count).toBeGreaterThan(1);
  expect(captionStep(2, 500).count).toBe(2);
});

describe("caption typewriter", () => {
  const host = document.createElement("div");
  let root: ReturnType<typeof createRoot>;
  let frame: FrameRequestCallback | undefined;
  const motion = Object.assign(new EventTarget(), { matches: false });
  const renderLog: string[] = [];

  function Caption({ text, state, exiting }: { text: string; state: RecordState; exiting: boolean }) {
    const { shownText } = useCaptionTypewriter(text, state, exiting);
    renderLog.push(shownText);
    return shownText;
  }

  function render(text: string, state: RecordState = "recording", exiting = false) {
    renderLog.length = 0;
    act(() => root.render(createElement(Caption, { text, state, exiting })));
  }

  function tick(now: number) {
    const callback = frame!;
    frame = undefined;
    act(() => callback(now));
  }

  beforeEach(() => {
    motion.matches = false;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => motion);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      expect(frame).toBeUndefined();
      frame = callback;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    expect(frame).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("reveals whole characters, rolls back on correction and stops when caught up", () => {
    render("😀𠀀旧尾");
    tick(0);
    tick(65);
    expect(host.textContent).toBe("😀");
    tick(130);
    expect(host.textContent).toBe("😀𠀀");
    tick(195);
    render("😀𠀀新尾");
    expect(renderLog[0]).toBe("😀𠀀");
    tick(260);
    expect(host.textContent).toBe("😀𠀀新");
    tick(325);
    expect(host.textContent).toBe("😀𠀀新尾");
    expect(frame).toBeUndefined();
  });

  it("carries fractional frame time across steps at 60 Hz", () => {
    render("abcdefghij");
    for (let i = 0; i <= 39; i++) tick(i * 1000 / 60);
    expect(host.textContent).toBe("abcdefghij");
    expect(frame).toBeUndefined();
  });

  it.each(["idle", "error"] as const)("resets immediately on %s and the next recording", state => {
    render("abc");
    tick(0);
    tick(65);
    render("abc", state);
    expect(host.textContent).toBe("");
    expect(frame).toBeUndefined();
    render("abc", "connecting");
    expect(renderLog[0]).toBe("");
    render("");
    expect(frame).toBeUndefined();
  });

  it("shows the final text on the first exit render and clears the next session", () => {
    render("abc");
    tick(0);
    tick(65);
    render("final text", "polishing");
    expect(host.textContent).toBe("");
    render("final text", "polishing", true);
    expect(renderLog[0]).toBe("final text");
    expect(frame).toBeUndefined();
    render("abc");
    expect(renderLog[0]).toBe("");
  });

  it("respects live reduced-motion changes and cancels outstanding frames", () => {
    render("abc");
    act(() => {
      motion.matches = true;
      motion.dispatchEvent(new Event("change"));
    });
    expect(host.textContent).toBe("abc");
    expect(frame).toBeUndefined();
    render("abcd");
    expect(host.textContent).toBe("abcd");
    expect(frame).toBeUndefined();
    act(() => {
      motion.matches = false;
      motion.dispatchEvent(new Event("change"));
    });
    render("abcde");
    expect(host.textContent).toBe("abcd");
    expect(frame).toBeDefined();
  });
});
