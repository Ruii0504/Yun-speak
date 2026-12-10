import type { QingshuoApi } from "../../../preload/index";
import type { DiagnosisPhoneStage } from "../../../shared/recognition-diagnostics";

const methods = ["diagnosisStatus", "diagnosisArm", "diagnosisDisarm", "diagnosisList", "diagnosisGet", "diagnosisAudio", "diagnosisRecognize", "diagnosisExpected", "diagnosisDelete"] as const;
export type DiagnosisApi = Omit<Pick<QingshuoApi, typeof methods[number]>, "diagnosisArm"> & {
  diagnosisExportDir?: QingshuoApi["diagnosisExportDir"];
  diagnosisPickExportDir?: QingshuoApi["diagnosisPickExportDir"];
  diagnosisArm(rawPhoneAudio?: boolean): ReturnType<QingshuoApi["diagnosisArm"]>;
};

export interface DiagnosisPhoneApi {
  diagnosisStageAudio(id: string, stage: DiagnosisPhoneStage): Promise<ArrayBuffer>;
  diagnosisExport(id: string): Promise<string | false>;
}

/** Feature-detect the new methods on the same bridge as the base diagnosis API. */
export function diagnosisPhoneApi(): (DiagnosisApi & DiagnosisPhoneApi) | undefined {
  const api = diagnosisApi();
  if ("diagnosisStageAudio" in api && typeof api.diagnosisStageAudio === "function"
    && "diagnosisExport" in api && typeof api.diagnosisExport === "function") return api as DiagnosisApi & DiagnosisPhoneApi;
}
function isDiagnosisApi(value: unknown): value is DiagnosisApi {
  return typeof value === "object" && value !== null && methods.every(key => key in value && typeof Reflect.get(value, key) === "function");
}
// Runtime detection supports both bridge names without asserting shared record shapes.
export function diagnosisApi(): DiagnosisApi {
  const host: Window & { api?: unknown } = window;
  if (isDiagnosisApi(host.api)) return host.api;
  if (isDiagnosisApi(host.qingshuo)) return host.qingshuo;
  throw new Error("当前版本的诊断接口尚未就绪，请更新或重新打开应用后重试。");
}

/** Resolve history only when requested; importing Diagnosis must not access window. */
export function diagnosisHistory(): ReturnType<QingshuoApi["history"]> {
  const host: Window & { api?: unknown } = window;
  if (isHistoryApi(host.api)) return host.api.history();
  if (isHistoryApi(host.qingshuo)) return host.qingshuo.history();
  throw new Error("当前版本的历史接口尚未就绪，请更新或重新打开应用后重试。");
}
function isHistoryApi(value: unknown): value is Pick<QingshuoApi, "history"> {
  return typeof value === "object" && value !== null && "history" in value && typeof Reflect.get(value, "history") === "function";
}
