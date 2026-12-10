import { LOCAL_MODELS } from "../../../shared/localModels";

/** 本地模型的用户可读名，如「FireRedASR (740MB)」；清单外的 id 原样返回 */
export function localModelLabel(id: string, withSize = true): string {
  const m = LOCAL_MODELS.find((x) => x.id === id);
  if (!m) return id;
  return withSize ? `${m.name} (${m.size})` : m.name;
}
