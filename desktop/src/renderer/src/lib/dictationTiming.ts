import { getT, type Translator } from "../i18n";

/** A history read never owns the diagnosis/audio lock; late reads are discarded. */
export class DictationTimingRefresh {
  private generation = 0;
  private pending = false;

  invalidate(): void { this.generation += 1; }

  async read<T>(load: () => Promise<T>, available: () => boolean): Promise<T | undefined> {
    if (this.pending || !available()) return undefined;
    this.pending = true;
    const generation = this.generation;
    try {
      const result = await load();
      return generation === this.generation && available() ? result : undefined;
    } catch (cause) {
      if (generation === this.generation && available()) throw cause;
      return undefined;
    } finally {
      this.pending = false;
    }
  }
}

export function formatDictationMs(value: number | undefined, t: Translator = getT("zh-CN", "zh-CN")): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
    ? `${Math.round(value).toLocaleString(t("voice.locale"))} ms`
    : t("diagnosis.legacy.notRecorded");
}
