import type { ConfigTransferResult } from "../preload";
import type { Settings } from "../shared/types";
import type { parseConfigImport } from "./store";

interface ConfigImportDependencies {
  chooseFile: () => Promise<{ canceled: boolean; filePaths: string[] }>;
  readFile: (path: string) => Promise<string>;
  parse: typeof parseConfigImport;
  applySettingsPatch: (patch: Partial<Settings>) => Promise<Settings>;
  onError: (error: unknown) => void;
}

/** Same handler used by config:import, with IO injected for local regression tests. */
export function createConfigImportHandler(deps: ConfigImportDependencies): () => Promise<ConfigTransferResult> {
  return async () => {
    try {
      const res = await deps.chooseFile();
      const filePath = res.filePaths[0];
      if (res.canceled || !filePath) return { ok: false, canceled: true };
      const parsed = deps.parse(await deps.readFile(filePath));
      if (!parsed || Object.keys(parsed.settings).length === 0) return { ok: false, invalid: true };
      await deps.applySettingsPatch(parsed.settings);
      return { ok: true, ignored: parsed.ignored };
    } catch (error) {
      deps.onError(error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}
