import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixture = vi.hoisted(() => ({ userData: "", appData: "" }));
vi.mock("electron", () => {
  const app = {
    getPath: (name: string) => (name === "appData" ? fixture.appData : fixture.userData),
    setPath: vi.fn(),
    getLocale: () => "zh-CN",
    getVersion: () => "0.20.1",
  };
  return { app, default: { app, ipcMain: { on: vi.fn() } } };
});
vi.mock("electron-log/main.js", () => ({ default: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// electron-store 只是 Electron 到 Conf 的适配层：用真实 Conf + 显式临时 cwd，
// 让「坏配置时应用用默认值继续」这条断言跑在真实落盘路径上。
vi.mock("electron-store", async () => {
  const { default: Conf } = await import("conf");
  return {
    default: class extends Conf {
      constructor(options: { name: string; defaults: Record<string, unknown>; clearInvalidConfig: boolean }) {
        super({ cwd: fixture.userData, configName: options.name, defaults: options.defaults, clearInvalidConfig: options.clearInvalidConfig });
      }
    },
  };
});

const roots: string[] = [];
function freshUserData(): string {
  const root = mkdtempSync(join(tmpdir(), "qingshuo-migrate-"));
  roots.push(root);
  fixture.appData = root;
  fixture.userData = join(root, "userData");
  mkdirSync(fixture.userData, { recursive: true });
  return fixture.userData;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("portable data directory rename SpeakType-data -> Qingshuo-data", () => {
  it("renames the pre-rename directory in place and points userData at the new name", async () => {
    const root = mkdtempSync(join(tmpdir(), "qingshuo-portable-"));
    roots.push(root);
    fixture.appData = root;
    fixture.userData = join(root, "userData");
    mkdirSync(fixture.userData, { recursive: true });
    const exeDir = join(root, "app");
    const legacyDir = join(exeDir, "SpeakType-data");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, "qingshuo.json"), '{"settings":{}}', "utf8");
    const previous = process.env["PORTABLE_EXECUTABLE_FILE"];
    process.env["PORTABLE_EXECUTABLE_FILE"] = join(exeDir, "Qingshuo.exe");
    try {
      vi.resetModules();
      const { app } = await import("electron");
      await import("./migrate");

      // 目录整体改名：原文件跟过去，旧目录不再存在
      expect(existsSync(join(exeDir, "Qingshuo-data", "qingshuo.json"))).toBe(true);
      expect(existsSync(legacyDir)).toBe(false);
      expect(vi.mocked(app.setPath)).toHaveBeenCalledWith("userData", join(exeDir, "Qingshuo-data"));
    } finally {
      if (previous === undefined) delete process.env["PORTABLE_EXECUTABLE_FILE"];
      else process.env["PORTABLE_EXECUTABLE_FILE"] = previous;
    }
  });
});

describe("config file rename speaktype.json -> qingshuo.json", () => {
  it("copies the legacy file verbatim, credentials included, and leaves the old file in place", async () => {
    const userData = freshUserData();
    const legacy = JSON.stringify(
      { settings: { theme: "dark", polishApiKey: "fixture-polish-key", asrApiKey: "fixture-asr-key" }, history: [], stats: {} },
      null,
      2,
    );
    writeFileSync(join(userData, "speaktype.json"), legacy, "utf8");

    vi.resetModules();
    await import("./migrate");

    // 新文件生成且内容与旧文件逐字节一致（凭据字段一并带过去）
    expect(existsSync(join(userData, "qingshuo.json"))).toBe(true);
    expect(readFileSync(join(userData, "qingshuo.json"), "utf8")).toBe(legacy);
    expect(JSON.parse(readFileSync(join(userData, "qingshuo.json"), "utf8"))).toEqual(JSON.parse(legacy));
    // 旧文件仍在，未被删除或移动，留作回滚
    expect(existsSync(join(userData, "speaktype.json"))).toBe(true);
    expect(readFileSync(join(userData, "speaktype.json"), "utf8")).toBe(legacy);
  });

  it("does not create a new file and does not throw when the legacy file is invalid JSON", async () => {
    const userData = freshUserData();
    const broken = '{"settings": {';
    writeFileSync(join(userData, "speaktype.json"), broken, "utf8");

    vi.resetModules();
    await expect(import("./migrate")).resolves.toBeDefined();

    expect(existsSync(join(userData, "qingshuo.json"))).toBe(false);
    // 旧文件原样保留，探测标记已写：坏文件只解析一次
    expect(readFileSync(join(userData, "speaktype.json"), "utf8")).toBe(broken);
    expect(existsSync(join(userData, "qingshuo-config-migrated.json"))).toBe(true);

    // 应用照常启动：store 用默认值建出全新的 qingshuo.json
    const { getSettings } = await import("./store");
    expect(getSettings()).toMatchObject({ hotkeyRewrite: "F8", quietMode: false, autoPaste: true });
    expect(existsSync(join(userData, "qingshuo.json"))).toBe(true);
  });
});
