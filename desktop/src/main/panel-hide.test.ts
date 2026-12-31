import type { BrowserWindow } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PanelHideTimer } from "./panel-hide";

const idle = { state: "idle", partial: "" } as const;
const win = {
  isDestroyed: vi.fn(() => false),
  isVisible: vi.fn(() => true),
  hide: vi.fn(),
};
const panel = win as unknown as BrowserWindow;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

it("waits for the fade and ignores duplicate idle broadcasts", () => {
  const timer = new PanelHideTimer();
  timer.update(panel, idle);
  vi.advanceTimersByTime(100);
  timer.update(panel, idle);
  vi.advanceTimersByTime(79);
  expect(win.hide).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(win.hide).toHaveBeenCalledOnce();
  win.isVisible.mockReturnValueOnce(false);
  timer.update(panel, idle);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  { state: "connecting", partial: "" },
  { state: "recording", partial: "" },
  { state: "error", partial: "" },
  { state: "idle", partial: "New caption" },
] as const)("cancels a pending hide on $state with partial '$partial'", status => {
  const timer = new PanelHideTimer();
  timer.update(panel, idle);
  vi.advanceTimersByTime(100);
  timer.update(panel, status);
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(180);
  expect(win.hide).not.toHaveBeenCalled();
});

it("clears the pending hide on teardown", () => {
  const timer = new PanelHideTimer();
  timer.update(panel, idle);
  timer.cancel();
  expect(vi.getTimerCount()).toBe(0);
});
