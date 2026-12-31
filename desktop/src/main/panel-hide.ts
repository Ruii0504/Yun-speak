import type { BrowserWindow } from "electron";
import type { StatusPayload } from "../shared/types";

export class PanelHideTimer {
  private timer: NodeJS.Timeout | null = null;

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  update(win: BrowserWindow, status: Pick<StatusPayload, "state" | "partial">): void {
    if (status.state !== "idle" || status.partial) {
      this.cancel();
      return;
    }
    if (this.timer || !win.isVisible()) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!win.isDestroyed() && win.isVisible()) win.hide();
    }, 180);
    this.timer.unref?.();
  }
}
