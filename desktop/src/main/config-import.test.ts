import { describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";
import { createConfigImportHandler } from "./config-import";

function fixture() {
  const patch = { quietProcessing: "highpass-gain" } as const;
  const deps = {
    chooseFile: vi.fn(async () => ({ canceled: false, filePaths: ["temporary-config.json"] })),
    readFile: vi.fn(async () => JSON.stringify({ app: "qingshuo", settings: patch })),
    parse: vi.fn((_raw: string): { settings: Partial<Settings>; ignored: number } | null => ({ settings: patch, ignored: 1 })),
    applySettingsPatch: vi.fn(async (_patch: Partial<Settings>) => patch as Settings),
    onError: vi.fn(),
  };
  return { deps, run: createConfigImportHandler(deps) };
}

describe("config import IPC handler", () => {
  it("returns the existing failure result instead of rejecting when applying settings throws", async () => {
    const { deps, run } = fixture();
    const error = new Error("桌面处理设置未能保存，请检查应用数据目录是否可写。");
    deps.applySettingsPatch.mockRejectedValueOnce(error);
    await expect(run()).resolves.toEqual({ ok: false, error: error.message });
    expect(deps.applySettingsPatch).toHaveBeenCalledExactlyOnceWith({ quietProcessing: "highpass-gain" });
    expect(deps.onError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("preserves success and ignored-field feedback after applying settings", async () => {
    const { deps, run } = fixture();
    await expect(run()).resolves.toEqual({ ok: true, ignored: 1 });
    expect(deps.applySettingsPatch).toHaveBeenCalledTimes(1);
    expect(deps.onError).not.toHaveBeenCalled();
  });

  it("does not read or apply settings when the file dialog is canceled", async () => {
    const { deps, run } = fixture();
    deps.chooseFile.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    await expect(run()).resolves.toEqual({ ok: false, canceled: true });
    expect(deps.readFile).not.toHaveBeenCalled();
    expect(deps.applySettingsPatch).not.toHaveBeenCalled();
  });

  it.each([null, { settings: {}, ignored: 0 }])("returns invalid without applying empty or invalid imports: %j", async parsed => {
    const { deps, run } = fixture();
    deps.parse.mockReturnValueOnce(parsed);
    await expect(run()).resolves.toEqual({ ok: false, invalid: true });
    expect(deps.applySettingsPatch).not.toHaveBeenCalled();
  });

  it.each(["chooseFile", "readFile", "parse"] as const)("returns the existing failure result on %s errors", async stage => {
    const { deps, run } = fixture();
    const error = new Error("injected " + stage + " failure");
    deps[stage].mockImplementationOnce(() => { throw error; });
    await expect(run()).resolves.toEqual({ ok: false, error: error.message });
    expect(deps.applySettingsPatch).not.toHaveBeenCalled();
    expect(deps.onError).toHaveBeenCalledExactlyOnceWith(error);
  });
});
