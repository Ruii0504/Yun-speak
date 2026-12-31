import { contextBridge, ipcRenderer } from "electron";
import type { DiagnosisPhoneStage, DiagnosisProcessing, DiagnosisRecognitionVariant, DiagnosisRecord, DiagnosisSummary } from "../shared/recognition-diagnostics";
import type {
  HistoryItem,
  LocalModelStatus,
  RemoteMicInfo,
  SaveTextRequest,
  Settings,
  Stats,
  StatusPayload,
  TranscribeState,
  UpdateCheck,
  UpdateState,
  PunctuationModelStatus,
} from "../shared/types";

export interface InitPayload {
  settings: Settings;
  history: HistoryItem[];
  stats: Stats;
  doubaoReady: boolean;
  holdKeyChoices: string[];
  rewriteKeyChoices: string[];
  status: StatusPayload;
  version: string;
  commit: string;
  systemLocale: string;
}

export interface MicDevice {
  deviceId: string;
  label: string;
}

/** 配置导出/导入结果：canceled=用户在文件对话框取消，invalid=文件不是有效的轻说配置，ignored=导入时被丢弃的字段数 */
export interface ConfigTransferResult {
  ok: boolean;
  canceled?: boolean;
  invalid?: boolean;
  error?: string;
  ignored?: number;
}

const api = {
  init: (): Promise<InitPayload> => ipcRenderer.invoke("app:init"),
  diagnosisStatus: (): Promise<{ armed: boolean; source?: "phone" | "desktop" }> => ipcRenderer.invoke("diagnosis:status"),
  diagnosisArm: (rawPhoneAudio = false): Promise<{ armed: boolean }> => ipcRenderer.invoke("diagnosis:arm", rawPhoneAudio),
  diagnosisDisarm: (): Promise<{ armed: boolean }> => ipcRenderer.invoke("diagnosis:disarm"),
  diagnosisList: (): Promise<DiagnosisSummary[]> => ipcRenderer.invoke("diagnosis:list"),
  diagnosisGet: (id: string): Promise<DiagnosisRecord> => ipcRenderer.invoke("diagnosis:get", id),
  diagnosisAudio: (id: string, processing: DiagnosisProcessing): Promise<string> => ipcRenderer.invoke("diagnosis:audio", id, processing),
  diagnosisStageAudio: (id: string, stage: DiagnosisPhoneStage): Promise<ArrayBuffer> => ipcRenderer.invoke("diagnosis:stage-audio", id, stage),
  diagnosisExportDir: (): Promise<string> => ipcRenderer.invoke("diagnosis:exportDir"),
  diagnosisPickExportDir: (): Promise<string | undefined> => ipcRenderer.invoke("diagnosis:pickExportDir"),
  diagnosisExport: (id: string): Promise<string | false> => ipcRenderer.invoke("diagnosis:export", id),
  diagnosisRecognize: (id: string, processing: DiagnosisRecognitionVariant): Promise<DiagnosisRecord> => ipcRenderer.invoke("diagnosis:recognize", id, processing),
  diagnosisExpected: (id: string, text: string): Promise<DiagnosisRecord> => ipcRenderer.invoke("diagnosis:expected", id, text),
  diagnosisDelete: (id: string): Promise<void> => ipcRenderer.invoke("diagnosis:delete", id),
  updateSettings: (patch: Partial<Settings>): Promise<Settings> =>
    ipcRenderer.invoke("settings:update", patch),
  captureHotkey: (): Promise<string | null> => ipcRenderer.invoke("hotkey:capture"),
  history: (): Promise<HistoryItem[]> => ipcRenderer.invoke("history:list"),
  clearHistory: (): Promise<HistoryItem[]> => ipcRenderer.invoke("history:clear"),
  deleteHistory: (ids: string[]): Promise<HistoryItem[]> => ipcRenderer.invoke("history:delete", ids),
  restoreHistory: (item: HistoryItem, index: number): Promise<HistoryItem[]> =>
    ipcRenderer.invoke("history:restore", item, index),
  retryableRecording: (): Promise<StatusPayload["retryableRecording"]> => ipcRenderer.invoke("history:retryable"),
  retryHistory: (id: string): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("history:retry", id),
  correctHistory: (id: string, text: string): Promise<HistoryItem[]> =>
    ipcRenderer.invoke("history:correct", id, text),
  stats: (): Promise<Stats> => ipcRenderer.invoke("stats:get"),
  doubaoReady: (): Promise<boolean> => ipcRenderer.invoke("doubao:ready"),
  activateDoubao: (): Promise<void> => ipcRenderer.invoke("doubao:activate"),
  chatgptReady: (): Promise<boolean> => ipcRenderer.invoke("chatgpt:ready"),
  loginChatgpt: (): Promise<void> => ipcRenderer.invoke("chatgpt:login"),
  testChatgpt: (): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("chatgpt:test"),
  testDoubao: (): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("doubao:test"),
  cancelRecord: (): Promise<void> => ipcRenderer.invoke("record:cancel"),
  dismissError: (): Promise<void> => ipcRenderer.invoke("record:dismiss-error"),
  retryRecord: (): Promise<boolean> => ipcRenderer.invoke("record:retry"),
  micList: (): Promise<MicDevice[]> => ipcRenderer.invoke("mic:list"),
  micTest: (on: boolean): Promise<void> => ipcRenderer.invoke("mic:test", on),
  testPolish: (config?: { url: string; apiKey: string; model: string }): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("polish:test", config),
  testAsr: (config?: { url: string; apiKey: string; model: string }): Promise<{ ok: boolean; detail: string }> => ipcRenderer.invoke("asr:test", config),
  suspendHotkeys: (suspended: boolean): Promise<void> => ipcRenderer.invoke("hotkey:suspend", suspended),
  minimize: (): Promise<void> => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: (): Promise<void> => ipcRenderer.invoke("window:maximize"),
  close: (): Promise<void> => ipcRenderer.invoke("window:close"),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("open:external", url),
  openLogs: (): Promise<void> => ipcRenderer.invoke("log:open"),
  /** 检查更新（四态：available / releaseOnly / upToDate / failed）；下载/安装状态经 onUpdateState 推送。目标由主进程 check 决定 */
  updateCheck: (): Promise<UpdateCheck> => ipcRenderer.invoke("update:check"),
  updateState: (): Promise<UpdateState | null> => ipcRenderer.invoke("update:state"),
  updateDownload: (): Promise<void> => ipcRenderer.invoke("update:download"),
  updateCancel: (): Promise<void> => ipcRenderer.invoke("update:cancel"),
  updateInstall: (): Promise<void> => ipcRenderer.invoke("update:install"),
  onUpdateState: (fn: (s: UpdateState) => void) => {
    const listener = (_e: unknown, s: UpdateState) => fn(s);
    ipcRenderer.on("update:state", listener);
    return () => {
      ipcRenderer.removeListener("update:state", listener);
    };
  },
  localModels: (): Promise<Array<{ id: string; size: string }>> => ipcRenderer.invoke("local:models"),
  localModelStatus: (model: string): Promise<LocalModelStatus> => ipcRenderer.invoke("local:status", model),
  localModelDownload: (model: string): Promise<LocalModelStatus> => ipcRenderer.invoke("local:download", model),
  localModelCancelDownload: (): Promise<void> => ipcRenderer.invoke("local:cancelDownload"),
  localModelDelete: (model: string): Promise<LocalModelStatus> => ipcRenderer.invoke("local:delete", model),
  resetSettings: (): Promise<Settings> => ipcRenderer.invoke("settings:reset"),
  exportConfig: (): Promise<ConfigTransferResult> => ipcRenderer.invoke("config:export"),
  importConfig: (): Promise<ConfigTransferResult> => ipcRenderer.invoke("config:import"),
  /** 原生「另存为」写文本文件；用户取消或写入失败（主进程已弹提示）返回 false */
  saveTextFile: (req: SaveTextRequest): Promise<boolean> => ipcRenderer.invoke("file:saveText", req),
  factoryReset: (): Promise<void> => ipcRenderer.invoke("app:factoryReset"),
  onLocalModel: (fn: (s: LocalModelStatus) => void) => {
    const listener = (_e: unknown, s: LocalModelStatus) => fn(s);
    ipcRenderer.on("local:model", listener);
    return () => {
      ipcRenderer.removeListener("local:model", listener);
    };
  },
  remoteMicInfo: (): Promise<RemoteMicInfo> => ipcRenderer.invoke("remotemic:info"),
  onRemoteMic: (fn: (s: RemoteMicInfo) => void) => {
    const listener = (_e: unknown, s: RemoteMicInfo) => fn(s);
    ipcRenderer.on("remotemic:info", listener);
    return () => {
      ipcRenderer.removeListener("remotemic:info", listener);
    };
  },
  transcribeStart: (samples: ArrayBuffer, fileName?: string): Promise<TranscribeState> =>
    ipcRenderer.invoke("transcribe:start", samples, fileName),
  transcribeCancel: (): Promise<void> => ipcRenderer.invoke("transcribe:cancel"),
  transcribeState: (): Promise<TranscribeState> => ipcRenderer.invoke("transcribe:state"),
  onTranscribeState: (fn: (s: TranscribeState) => void) => {
    const listener = (_e: unknown, s: TranscribeState) => fn(s);
    ipcRenderer.on("transcribe:state", listener);
    return () => {
      ipcRenderer.removeListener("transcribe:state", listener);
    };
  },
  punctStatus: (): Promise<PunctuationModelStatus> => ipcRenderer.invoke("punct:status"),
  punctDownload: (): Promise<PunctuationModelStatus> => ipcRenderer.invoke("punct:download"),
  onPunctStatus: (fn: (s: PunctuationModelStatus) => void) => {
    const listener = (_e: unknown, s: PunctuationModelStatus) => fn(s);
    ipcRenderer.on("punct:status", listener);
    return () => {
      ipcRenderer.removeListener("punct:status", listener);
    };
  },

  onStatus: (fn: (payload: StatusPayload) => void) => {
    const listener = (_e: unknown, payload: StatusPayload) => fn(payload);
    ipcRenderer.on("status", listener);
    return () => ipcRenderer.removeListener("status", listener);
  },
  onSettings: (fn: (payload: { settings: Settings }) => void) => {
    const listener = (_e: unknown, payload: { settings: Settings }) => fn(payload);
    ipcRenderer.on("settings", listener);
    return () => ipcRenderer.removeListener("settings", listener);
  },
  onLevel: (fn: (level: number) => void) => {
    const listener = (_e: unknown, level: number) => fn(level);
    ipcRenderer.on("level", listener);
    return () => ipcRenderer.removeListener("level", listener);
  },
  onGoto: (fn: (payload: { page: string; tab?: string }) => void) => {
    const listener = (_e: unknown, payload: { page: string; tab?: string }) => fn(payload);
    ipcRenderer.on("goto", listener);
    return () => ipcRenderer.removeListener("goto", listener);
  },
  onToast: (fn: (payload: { title: string; body: string; actionLabel?: string }) => void) => {
    const listener = (_e: unknown, payload: { title: string; body: string; actionLabel?: string }) =>
      fn(payload);
    ipcRenderer.on("toast", listener);
    return () => ipcRenderer.removeListener("toast", listener);
  },
  toastAction: () => ipcRenderer.send("toast:action"),
  toastHover: (hovering: boolean) => ipcRenderer.send("toast:hover", hovering),
};

export type QingshuoApi = typeof api;

contextBridge.exposeInMainWorld("qingshuo", api);
