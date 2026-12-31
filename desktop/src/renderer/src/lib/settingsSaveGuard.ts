import { getT, type Translator } from "../i18n";
/** Owned by App so a page remount cannot bypass an unfinished settings save. */
export class SettingsSaveGuard {
  private pending = false;

  assertIdle(t: Translator = getT("zh-CN", "zh-CN")): void {
    if (this.pending) throw new Error(t("ui.savingBusy"));
  }

  async run<T>(save: () => Promise<T>, t: Translator = getT("zh-CN", "zh-CN")): Promise<T> {
    this.assertIdle(t);
    this.pending = true;
    try { return await save(); }
    finally { this.pending = false; }
  }
}
