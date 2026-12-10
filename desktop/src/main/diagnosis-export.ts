import * as fs from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Settings } from "../shared/types";

/** Empty or whitespace-only preferences use the platform Documents directory. */
export function resolveDiagnosticsExportDir(settings: Pick<Settings, "diagnosticsExportDir">, documents: string): string {
  const configured = settings.diagnosticsExportDir;
  const trimmed = typeof configured === "string" ? configured.trim() : "";
  const directory = trimmed ? trimmed : join(documents, "轻说诊断导出");
  if (!isAbsolute(directory)) throw new Error("Diagnostics export directory must be an absolute path: " + directory);
  return directory;
}
export function diagnosisExportTimestamp(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}
/** The writer atomically creates the destination; EEXIST is never an overwrite. */
export async function exportToTimestampDirectory(parent: string, writer: (dest: string) => Promise<unknown>, now = new Date()): Promise<string> {
  await fs.mkdir(parent, { recursive: true });
  const stamp = diagnosisExportTimestamp(now);
  for (let suffix = 1; suffix <= 100; suffix++) {
    const dest = join(parent, stamp + (suffix === 1 ? "" : `-${suffix}`));
    try { await writer(dest); return dest; }
    catch (error) {
      if (["EEXIST", "EXPORT_EXISTS"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
      throw new Error(`Cannot export diagnostics to ${dest}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  throw new Error(`Diagnostics export collision limit (100) reached in parent ${parent}; last candidate: ${stamp}-100`);
}
