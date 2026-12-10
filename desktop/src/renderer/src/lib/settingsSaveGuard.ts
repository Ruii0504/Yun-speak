/** Owned by App so a page remount cannot bypass an unfinished settings save. */
export class SettingsSaveGuard {
  private pending = false;

  assertIdle(): void {
    if (this.pending) throw new Error("设置正在保存，请稍候再修改或测试。");
  }

  async run<T>(save: () => Promise<T>): Promise<T> {
    this.assertIdle();
    this.pending = true;
    try { return await save(); }
    finally { this.pending = false; }
  }
}
