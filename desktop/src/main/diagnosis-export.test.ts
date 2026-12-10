import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diagnosisExportTimestamp, exportToTimestampDirectory, resolveDiagnosticsExportDir } from "./diagnosis-export";
let temp: string | undefined;
afterEach(async () => { if (temp) await fs.rm(temp, { recursive: true, force: true }); temp = undefined; });
describe("fixed diagnostics exports", () => {
  it("uses the configured directory without changing it", () => {
    expect(resolveDiagnosticsExportDir({ diagnosticsExportDir: join(tmpdir(), "selected") }, tmpdir())).toBe(join(tmpdir(), "selected"));
  });
  it("trims whitespace around absolute configuration", () => {
    const directory = process.platform === "win32" ? "C:\\exports" : "/exports";
    expect(resolveDiagnosticsExportDir({ diagnosticsExportDir: " " + directory + " " }, tmpdir())).toBe(directory);
  });
  it.each([undefined, "", "   "])("uses Documents for empty/unset %s", diagnosticsExportDir => {
    expect(resolveDiagnosticsExportDir({ diagnosticsExportDir }, tmpdir())).toBe(join(tmpdir(), "轻说诊断导出"));
  });
  it("rejects relative configuration", () => { expect(() => resolveDiagnosticsExportDir({ diagnosticsExportDir: "relative" }, tmpdir())).toThrow("absolute"); });
  it("formats local time and atomically adds -2 and -3 without overwriting", async () => {
    temp = await fs.mkdtemp(join(tmpdir(), "diagnosis-export-test-"));
    const now = new Date(2026, 0, 2, 3, 4, 5);
    expect(diagnosisExportTimestamp(now)).toBe("20260102-030405");
    const parent = join(temp, "new-parent");
    const write = async (dest: string) => { await fs.mkdir(dest); await fs.writeFile(join(dest, "marker"), "preserved"); };
    expect(await exportToTimestampDirectory(parent, write, now)).toBe(join(parent, "20260102-030405"));
    expect(await exportToTimestampDirectory(parent, write, now)).toBe(join(parent, "20260102-030405-2"));
    expect(await exportToTimestampDirectory(parent, write, now)).toBe(join(parent, "20260102-030405-3"));
    expect(await fs.readFile(join(parent, "20260102-030405/marker"), "utf8")).toBe("preserved");
  });
  it("stops after 100 conflicts and identifies parent and final candidate", async () => {
    temp = await fs.mkdtemp(join(tmpdir(), "diagnosis-export-test-"));
    let attempts = 0;
    let last = "";
    const result = exportToTimestampDirectory(temp, async dest => {
      attempts++; last = dest;
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    }, new Date(2026, 0, 2, 3, 4, 5));
    await expect(result).rejects.toThrow(temp);
    await expect(result).rejects.toThrow("20260102-030405-100");
    expect(attempts).toBe(100);
    expect(last).toBe(join(temp, "20260102-030405-100"));
  });
  it("propagates non-collision failures with full destination", async () => {
    temp = await fs.mkdtemp(join(tmpdir(), "diagnosis-export-test-"));
    await expect(exportToTimestampDirectory(temp, async () => { throw new Error("denied"); }, new Date(2026, 0, 2, 3, 4, 5))).rejects.toThrow("20260102-030405: denied");
  });
});
