import { PcmPipeDecoder } from "./pcm-transport";
// 必须最先 import：完全重置的 userData 擦除要在任何 store/日志初始化之前
import "./reset";
// 在任何 electron-store 实例化（会立即写出默认 qingshuo.json）之前完成旧配置迁移
import "./migrate";
import { BrowserWindow, Menu, Tray, app, dialog, ipcMain, nativeTheme, shell, systemPreferences } from "electron";
import { basename, join } from "node:path";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import log from "electron-log/main.js";
import pkg from "../../package.json";
import { initializeAppIcon, getTrayIcon, PRODUCT_NAME } from "./app-icon";

// 构建时由 electron.vite.config.ts 的 define 注入的 git 短 commit
declare const __COMMIT__: string;
import type { HistoryItem, SaveTextRequest, Settings, StatusPayload } from "../shared/types";
import { Dictation, clearFailedAudio, createToggleHotkeyHandler } from "./dictation";
import { PanelHideTimer } from "./panel-hide";
import { stopWatch } from "./watchedit";
import { disposeEscBlock } from "./escblock";
import { chatgptLoggedIn, closeChatgptBridge, showChatgptLogin, testChatgpt } from "./chatgpt";
import { closeBridge, ensureBridge, hasAppKey, onAppKeyCaptured, showBridge, testDoubao } from "./doubao";
import { HOLD_KEY_CHOICES, REWRITE_KEY_CHOICES, HotkeyManager, validHoldHotkey } from "./hotkey";
import { t } from "./i18n";
import { testAsr } from "./asr";
import { seedAsrConfigured, validateAsrSettingsPatch } from "../shared/asr-config";
import { createRecognitionDiagnostics } from "./recognition-diagnostics";
import { resolveDiagnosticsExportDir } from "./diagnosis-export";
import { registerDiagnosisIpc } from "./diagnosis-ipc";
import { createConfigImportHandler } from "./config-import";
import { MicrophoneTestState } from "./microphone-test-state";
import { AVAILABLE_LOCAL_MODELS, cancelLocalModelDownload, deleteLocalModel, downloadLocalModel, isSherpaModel, localModelStatus, onLocalModelStatus, prewarmSherpa, releaseSherpaWorker, stopLocalServer, streamingModelReady } from "./localasr";
import { prewarmStreamingCaptions, releaseStreamingWorker } from "./streaming-asr";
import { describeInstancePath, startInstanceGuard } from "./instance-guard";
import { STREAMING_CAPTIONS } from "../shared/localModels";
import { initMuteRecovery } from "./mute";
import { downloadPunct, onPunctStatus, punctStatus } from "./punct";
import { cancelTranscribe, onTranscribeState, startTranscribe, transcribeState } from "./transcribe";
import {
  announceUpdateIfNewer,
  cancelUpdateDownload,
  checkUpdate,
  downloadUpdate,
  installUpdate,
  latestReleaseTag,
  onUpdateState,
  updateState,
} from "./updater";
import { testPolish } from "./polish";
import {
  broadcastToPhones,
  configureRemoteMic,
  refreshRemoteMicQr,
  refreshRemoteMicConfig,
  remoteMicInfo,
  startRemoteMic,
  stopRemoteMic,
} from "./remotemic";
import {
  buildConfigExport,
  clearHistory,
  deleteHistory,
  getHistory,
  getSettings,
  getStats,
  onPersistError,
  parseConfigImport,
  resetSettingsToDefaults,
  restoreHistory,
  setSettings,
  updateHistoryItem,
  wasHistoryRecovered,
  wasStoreRecovered,
} from "./store";
import {
  createMainWindow,
  createPanelWindow,
  createRecorderWindow,
  createToastWindow,
  dockPanel,
  dockToast,
} from "./windows";

initializeAppIcon();
log.initialize();
log.info(`轻说 ${app.isPackaged ? app.getVersion() : pkg.version} starting`, { packaged: app.isPackaged, executable: process.execPath });

// 崩溃兜底：任何未捕获异常都落日志并弹窗告知日志位置，避免静默秒退
process.on("uncaughtException", (error) => {
  log.error("uncaughtException", error);
  try {
    dialog.showErrorBox(
      PRODUCT_NAME,
      `${error instanceof Error ? error.message : String(error)}\n\nLog: ${log.transports.file.getFile().path}`,
    );
  } catch {
    // dialog 在 app ready 前也可用；仅在极端情况下忽略
  }
  app.exit(1);
});
process.on("unhandledRejection", (reason) => {
  log.error("unhandledRejection", reason);
});

// 隐藏自验参数：--test-crash 人为触发未捕获异常，用于验收崩溃兜底链路
if (process.argv.includes("--test-crash")) {
  setTimeout(() => {
    throw new Error("轻说 --test-crash: intentional crash for verifying the crash guard");
  }, 3000);
}

const single = app.requestSingleInstanceLock();
if (!single) app.quit();

const isMac = process.platform === "darwin";
// 带 pid 防多实例撞名（单实例锁之外的短暂共存窗口）；Windows 命名管道，macOS 走 unix socket 文件
const PCM_PIPE = isMac
  ? join(tmpdir(), `qingshuo-pcm-${process.pid}.sock`)
  : `\\\\.\\pipe\\qingshuo-pcm-${process.pid}`;
// 停录后空闲多久回收录音窗口：短于连续口述的自然间隔会白重建，过长则内存迟迟不归还
const RECORDER_RECYCLE_IDLE_MS = 30_000;

let mainWin: BrowserWindow | null = null;
let panelWin: BrowserWindow | null = null;
const panelHide = new PanelHideTimer();
let toastWin: BrowserWindow | null = null;
let recorderWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let toastTimer: NodeJS.Timeout | null = null;
let recorderRecycleTimer: NodeJS.Timeout | null = null;
let recorderRequest = 0;
const drainRequests = new Map<number, (token: number) => void>();

/** Marker travels after the final PCM bytes on the same pipe. */
function drainRecorder(expectedToken?: number): Promise<void> {
  const win = recorderWin;
  if (!win || win.isDestroyed()) return Promise.reject(new Error("录音窗口尚未就绪。"));
  const id = ++recorderRequest;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { drainRequests.delete(id); reject(new Error("录音收尾超时，请重试。")); }, 2500);
    drainRequests.set(id, token => { clearTimeout(timer); drainRequests.delete(id); if (expectedToken !== undefined && token !== expectedToken) reject(new Error("录音会话不匹配。")); else resolve(); });
    win.webContents.send("recorder:flush", id, expectedToken);
  });
}

function recorderRequestReply<T>(request: string, response: string, payload?: object, signal?: AbortSignal): Promise<T> {
  const win = recorderWin;
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return Promise.reject(new Error("录音设备尚未就绪，请稍后重试。"));
  const id = ++recorderRequest;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      ipcMain.removeListener(response, reply); ipcMain.removeListener("recorder:error", failed);
      win.removeListener("closed", gone); win.webContents.removeListener("render-process-gone", gone);
      signal?.removeEventListener("abort", aborted);
    };
    const reply = (event: Electron.IpcMainEvent, value: T, replyId: number) => { if (event.sender !== win.webContents || replyId !== id) return; cleanup(); resolve(value); };
    const failed = (event: Electron.IpcMainEvent, message: string, replyId?: number) => { if (event.sender !== win.webContents || replyId !== id) return; cleanup(); reject(new Error(message === "@micDenied" ? t("error.micDenied") : message === "@micNotFound" ? t("error.micNotFound") : message)); };
    const gone = () => { cleanup(); reject(new Error("录音窗口已关闭，请重试。")); };
    const aborted = () => { cleanup(); reject(signal?.reason ?? new Error("麦克风请求已取消。")); };
    const timer = setTimeout(() => { cleanup(); reject(new Error("麦克风请求超时，请检查系统麦克风权限。")); }, 10000);
    ipcMain.on(response, reply); ipcMain.on("recorder:error", failed);
    win.once("closed", gone); win.webContents.once("render-process-gone", gone);
    signal?.addEventListener("abort", aborted, { once: true });
    try { win.webContents.send(request, { ...payload, requestId: id }); }
    catch (error) { cleanup(); reject(error); }
  });
}
// 录音渲染进程的原生内存随录音时长缓慢累积且停录后不归还：
// 空闲一段时间后整窗重建（隐藏窗口，重建对用户无感）把内存还给系统
function scheduleRecorderRecycle(): void {
  if (recorderRecycleTimer) clearTimeout(recorderRecycleTimer);
  recorderRecycleTimer = setTimeout(() => {
    recorderRecycleTimer = null;
    if (quitting || microphoneTest.isOccupied() || dictation.isBusy()) return;
    const old = recorderWin;
    recorderWin = createRecorderWindow(PCM_PIPE);
    if (old && !old.isDestroyed()) old.destroy();
  }, RECORDER_RECYCLE_IDLE_MS);
}

function cancelRecorderRecycle(): void {
  if (recorderRecycleTimer) clearTimeout(recorderRecycleTimer);
  recorderRecycleTimer = null;
}

function broadcast(payload: StatusPayload): void {
  if (payload.state === "idle" || payload.state === "error") scheduleRecorderRecycle();
  else cancelRecorderRecycle();
  for (const win of [mainWin, panelWin]) {
    if (win && !win.isDestroyed()) win.webContents.send("status", payload);
  }
  broadcastToPhones(payload);
  if (quitting || !panelWin || panelWin.isDestroyed()) return;
  panelHide.update(panelWin, payload);
  if ((payload.state !== "idle" || payload.partial) && !panelWin.isVisible()) {
    dockPanel(panelWin);
    panelWin.showInactive();
  }
}

let toastAction: (() => void) | null = null;

function showToast(
  title: string,
  body: string,
  action?: { label: string; run: () => void },
  durationMs?: number,
): void {
  if (!toastWin || toastWin.isDestroyed()) return;
  toastAction = action?.run ?? null;
  toastWin.webContents.send("toast", { title, body, actionLabel: action?.label });
  dockToast(toastWin);
  toastWin.showInactive();
  if (toastTimer) clearTimeout(toastTimer);
  // 带操作按钮的 toast 停留久一点，给用户点击时间
  toastTimer = setTimeout(() => toastWin?.hide(), durationMs ?? (action ? 6000 : 4000));
}

/** 文件写入失败按 errno 归类成可行动提示；未知错误原样透出便于排障 */
function humanSaveError(error: unknown): string {
  const code = error instanceof Error && "code" in error ? String((error as NodeJS.ErrnoException).code) : "";
  if (code === "ENOSPC") return t("toast.exportNoSpace");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return t("toast.exportNoAccess");
  if (code === "EBUSY") return t("toast.exportInUse");
  return error instanceof Error ? error.message : String(error);
}

// 悬停暂停自动隐藏，移开后短暂宽限再收起
ipcMain.on("toast:hover", (_e, hovering: boolean) => {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = hovering ? null : setTimeout(() => toastWin?.hide(), 2000);
});

ipcMain.on("toast:action", () => {
  const run = toastAction;
  toastAction = null;
  if (toastTimer) clearTimeout(toastTimer);
  toastWin?.hide();
  run?.();
});

const diagnostics = createRecognitionDiagnostics(join(app.getPath("userData"), "recognition-diagnostics"));

const dictation = new Dictation({
  saveDiagnosis: value => diagnostics.saveCapture(value),
  onDiagnosisConsentChanged: refreshRemoteMicConfig,
  discardDiagnosis: id => diagnostics.remove(id),
  recorder: () => recorderWin,
  drainRecorder: token => drainRecorder(token),
  broadcast,
  pushSettings: () => pushSettings(),
  showToast,
  openModelSettings: (tab = "model") => {
    showMain();
    mainWin?.webContents.send("goto", { page: "settings", tab });
  },
});

const microphoneTest = new MicrophoneTestState({
  unavailable: () => quitting || dictation.isBusy() || dictation.diagnosisStatus().armed,
  start: signal => {
    cancelRecorderRecycle();
    const settings = getSettings();
    return recorderRequestReply<void>("recorder:start", "recorder:ready", {
      deviceId: settings.micDeviceId, quietMode: true, echoCancellation: settings.quietEchoCancellation !== false,
    }, signal);
  },
  stop: () => !recorderWin || recorderWin.isDestroyed()
    ? Promise.resolve()
    : recorderRequestReply<void>("recorder:stop", "recorder:stopped"),
  reset: () => {
    // A timeout is not proof of inactivity. Destroy the old renderer before releasing ownership.
    const old = recorderWin;
    if (old && !old.isDestroyed()) old.destroy();
    recorderWin = null;
    if (!quitting) {
      try { recorderWin = createRecorderWindow(PCM_PIPE); }
      catch (error) { log.warn("recorder recreation failed", error); }
    }
  },
});

function stopMicrophoneTest(): Promise<void> {
  return microphoneTest.stop().finally(() => scheduleRecorderRecycle());
}

function cancelMicrophoneTest(): void {
  if (!microphoneTest.isTesting()) return;
  void stopMicrophoneTest().catch(() => showToast(t("toast.micUnavailable"), "停止麦克风测试失败，请重试停止。"));
}

configureRemoteMic({
  diagnosisConsent: () => dictation.diagnosisConsent(),
  captureEvidence: value => dictation.remoteCaptureEvidence(value),
  start: (capture) => microphoneTest.runRecording(() => {
    const starting = dictation.start(true);
    dictation.remoteCaptureStarted(capture);
    return starting;
  }),
  stop: () => microphoneTest.isTesting() ? Promise.resolve() : dictation.stop(),
  cancel: () => { if (!microphoneTest.isTesting()) dictation.cancel(); },
  pushPcm: (frame, sequence) => {
    dictation.remoteCapturePcm(frame, sequence);
    let peak = 0;
    for (const sample of frame) peak = Math.max(peak, Math.abs(sample) / 32768);
    for (const win of [panelWin, mainWin]) if (win && !win.isDestroyed()) win.webContents.send("level", peak);
  },
  drained: (samples, firstFrameMs, timing) => dictation.remoteCaptureDrained(samples, firstFrameMs, timing),
  isBusy: () => microphoneTest.isOccupied() || dictation.isBusy(),
  onClients: (count) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("remotemic:info", { ...remoteMicInfo(), clients: count });
  },
});

/** 启停手机麦克风服务，失败时把错误推给设置页 */
let remoteMicSync: Promise<void> = Promise.resolve();
function syncRemoteMic(enabled: boolean): Promise<void> {
  remoteMicSync = remoteMicSync.catch(() => undefined).then(() => applyRemoteMic(enabled));
  return remoteMicSync;
}
async function applyRemoteMic(enabled: boolean): Promise<void> {
  try {
    await stopRemoteMic();
    // The current product exposes LAN only. Keep saved relay credentials for a future release.
    if (enabled) await startRemoteMic("lan");
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("remotemic:info", remoteMicInfo());
  } catch (error) {
    log.warn("remote mic failed", error);
    if (mainWin && !mainWin.isDestroyed()) {
      mainWin.webContents.send("remotemic:info", {
        ...remoteMicInfo(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

const handleToggleHotkey = createToggleHotkeyHandler({
  dictation,
  microphoneTest,
  onMicUnavailable: () => showToast(t("toast.micUnavailable"), "请先关闭麦克风测试，再开始录音；若测试已关闭，请重试录音。"),
});

const hotkeys = new HotkeyManager({
  onWarmUp: () => { if (!microphoneTest.isTesting()) dictation.warmUp(); },
  onHoldStart: (action) => {
    if (microphoneTest.isTesting()) return;
    void microphoneTest.runRecording(() => action === "rewrite" ? dictation.startRewrite()
      : action === "translation" ? dictation.startTranslation() : dictation.start())
      .catch(() => showToast(t("toast.micUnavailable"), "请先关闭麦克风测试，再开始录音；若测试已关闭，请重试录音。"));
  },
  onHoldEnd: (action) => { if (!microphoneTest.isTesting()) void dictation.stop(action); },
  onToggle: (action) => {
    void handleToggleHotkey(action).catch(error => log.error("hotkey toggle failed", error));
  },
  onEscape: () => {
    if (microphoneTest.isTesting()) { cancelMicrophoneTest(); return true; }
    return dictation.cancelByKey();
  },
  onHoldStarved: () => showToast(t("toast.holdMissed"), t("toast.holdMissedBody")),
  onShortTapHint: () => showToast(t("toast.holdTooShort"), t("toast.holdTooShortBody")),
});

// Chromium 原生弹层（select 下拉等）配色跟 nativeTheme 走而非页面 CSS：
// 主题设置同步到 themeSource，深色主题下弹层不再偶发浅色
function applyNativeTheme(theme: Settings["theme"]): void {
  nativeTheme.themeSource = theme;
}

function applyHotkeys(settings: Settings): void {
  dictation.cancelPendingStart();
  hotkeys.configure(
    settings.hotkeyHold,
    settings.holdDelayMs,
    settings.hotkeyRewrite,
    settings.hotkeyTranslation,
    settings.hotkeyMode,
  );
}

const MAC_ACCESSIBILITY_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
const ACCESSIBILITY_POLL_MS = 2000;

/**
 * macOS 上 uiohook 的全局键盘钩子依赖「辅助功能」授权：未授权时 uIOhook.start() 抛
 * UIOHOOK_ERROR_AXAPI_DISABLED。这里不让它打断启动链，而是弹引导并轮询授权状态，
 * 用户在系统设置里勾上后热键自动接上，免重启。
 */
function startHotkeys(): void {
  if (isMac && !systemPreferences.isTrustedAccessibilityClient(false)) {
    log.warn("accessibility not trusted; global hotkeys deferred until granted");
    void dialog
      .showMessageBox({
        type: "warning",
        title: t("mac.accessibilityTitle"),
        message: t("mac.accessibilityTitle"),
        detail: t("mac.accessibilityBody"),
        buttons: [t("mac.openAccessibility"), t("mac.later")],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) void shell.openExternal(MAC_ACCESSIBILITY_URL);
      });
    const timer = setInterval(() => {
      if (!systemPreferences.isTrustedAccessibilityClient(false)) return;
      clearInterval(timer);
      log.info("accessibility granted; starting global hotkeys");
      startHotkeys();
    }, ACCESSIBILITY_POLL_MS);
    return;
  }
  try {
    hotkeys.start();
  } catch (error) {
    if (!isMac) throw error;
    log.error("global hotkey hook failed to start", error);
    dialog.showErrorBox(t("mac.accessibilityTitle"), `${t("mac.accessibilityBody")}\n\n${String(error)}`);
  }
}

/** 广播设置；发起修改的窗口已乐观更新，跳过它以免旧值回推覆盖正在输入的受控字段 */
function pushSettings(exclude?: Electron.WebContents): void {
  refreshRemoteMicConfig();
  const payload = { settings: getSettings() };
  for (const win of [mainWin, panelWin]) {
    if (win && !win.isDestroyed() && win.webContents !== exclude) win.webContents.send("settings", payload);
  }
  broadcast(dictation.status());
}

// --hidden 配合「开机时不展示应用窗口」判断静默启动
// 绿色版解压在临时目录运行，自启必须指向 exe 本体（PORTABLE_EXECUTABLE_FILE）
// Run 值名固定为 Qingshuo：与 exe 文件名解耦，绿色版换名升级不留死链，卸载器也按此名清理
const LOGIN_EXE = process.env["PORTABLE_EXECUTABLE_FILE"] || process.execPath;

async function applyLaunchAtLogin(enabled: boolean): Promise<void> {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      name: "Qingshuo",
      path: LOGIN_EXE,
      args: ["--hidden"],
    });
    // 历史版本的 Run 值名取 exe 基名（绿色版带版本号），迁移时按需清掉旧值。
    // 必须大小写不敏感比较：注册表值名本身不区分大小写，exe 基名是 qingshuo 时
    // 用 !== 判定会去删 "qingshuo"，而它指向刚写入的 "Qingshuo" 自启项。
    if (process.platform === "win32") {
      const legacy = basename(LOGIN_EXE, ".exe");
      if (legacy.toLowerCase() !== "qingshuo") {
        execFile("reg", [
          "delete",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
          "/v",
          legacy,
          "/f",
        ]).on("error", () => {});
      }
    }
  } catch (error) {
    log.warn("launch-at-login apply failed", error);
  }
}

function trayIcon(): Electron.NativeImage { return getTrayIcon(); }

// 托盘菜单文案按配置状态选键：未配置显「配置语音识别」引导，已配置显中性「语音识别设置」
function asrConfigured(): boolean {
  const s = getSettings();
  switch (s.asrProvider) {
    case "local":
      return localModelStatus(s.localModel || "base-q5_1").downloaded;
    case "openai":
      return Boolean(s.asrBaseUrl.trim() && s.asrModel.trim());
    case "seed-asr":
      return seedAsrConfigured(s);
    case "doubao":
      return hasAppKey();
    default:
      return true; // chatgpt 登录态为异步会话级状态，按已配置处理
  }
}

function refreshTrayMenu(): void {
  if (!tray) return;
  tray.setToolTip(`${t("app.name")} - ${t("app.tagline")}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t("tray.open"), click: () => showMain() },
      {
        // 直接弹豆包桥接网页会让新用户误以为必须登录豆包：改为打开 设置→语音识别，桥接入口保留在豆包 provider 卡片里
        label: asrConfigured() ? t("tray.settings") : t("tray.activate"),
        click: () => {
          showMain();
          mainWin?.webContents.send("goto", { page: "settings", tab: "voice" });
        },
      },
      { type: "separator" },
      {
        label: t("tray.quit"),
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

function setupTray(): void {
  tray = new Tray(trayIcon());
  refreshTrayMenu();
  tray.on("click", () => showMain());
}

function showMain(): void {
  if (!mainWin || mainWin.isDestroyed()) mainWin = createMainWindow();
  else {
    mainWin.show();
    mainWin.focus();
  }
  // Windows 前台锁会让窗口在当前应用后面打开：短暂置顶再放下，保证引导可见
  const win = mainWin;
  win.setAlwaysOnTop(true);
  setTimeout(() => {
    if (!win.isDestroyed()) win.setAlwaysOnTop(false);
  }, 800);
}

function registerIpc(): void {
  registerDiagnosisIpc({
    handle: (channel, listener) => ipcMain.handle(channel, listener), diagnostics, dictation,
    settings: getSettings, microphoneTesting: () => microphoneTest.isOccupied(),
    chooseExportDirectory: async () => resolveDiagnosticsExportDir(getSettings(), app.getPath("documents")),
    getExportDirectory: () => resolveDiagnosticsExportDir(getSettings(), app.getPath("documents")),
    pickExportDirectory: async () => {
      const options = { defaultPath: resolveDiagnosticsExportDir(getSettings(), app.getPath("documents")), properties: ["openDirectory"] as const };
      const config = { ...options, properties: [...options.properties] };
      const result = mainWin && !mainWin.isDestroyed() ? await dialog.showOpenDialog(mainWin, config) : await dialog.showOpenDialog(config);
      if (result.canceled || !result.filePaths[0]) return undefined;
      const directory = resolveDiagnosticsExportDir({ diagnosticsExportDir: result.filePaths[0] }, app.getPath("documents"));
      setSettings({ diagnosticsExportDir: directory });
      return directory;
    },
  });
  ipcMain.handle("app:init", () => ({
    settings: getSettings(),
    history: getHistory(),
    stats: getStats(),
    doubaoReady: hasAppKey(),
    holdKeyChoices: HOLD_KEY_CHOICES,
    rewriteKeyChoices: REWRITE_KEY_CHOICES,
    status: dictation.status(),
    version: app.isPackaged ? app.getVersion() : pkg.version,
    commit: typeof __COMMIT__ === "string" ? __COMMIT__ : "unknown",
    systemLocale: app.getLocale() || "zh-CN",
  }));
  // 设置变更的副作用（热键/自启/托盘/手机麦）集中在这里：设置页更新与配置导入共用同一条路径
  const applySettingsPatch = async (patch: Partial<Settings>, sender?: Electron.WebContents): Promise<Settings> => {
    // Reject invalid input before getSettings can perform a migration write.
    validateAsrSettingsPatch(patch);
    if ("quietMode" in patch && typeof patch.quietMode !== "boolean") throw new Error("轻声开关必须是布尔值。");
    if ("polishEnabled" in patch && typeof patch.polishEnabled !== "boolean") throw new Error("智能润色开关必须是布尔值。");
    if ("hotkeyHold" in patch && (typeof patch.hotkeyHold !== "string" || !validHoldHotkey(patch.hotkeyHold))) throw new Error("此快捷键暂不支持，请重新选择。");
    if ("hotkeyTranslation" in patch && patch.hotkeyTranslation !== "Off" &&
        (typeof patch.hotkeyTranslation !== "string" || !validHoldHotkey(patch.hotkeyTranslation))) {
      throw new Error("此快捷键暂不支持，请重新选择。");
    }
    const prevModel = getSettings().localModel;
    const next = setSettings(patch);
    if ("autoLearn" in patch && !next.autoLearn) stopWatch();
    if (["hotkeyHold", "hotkeyRewrite", "hotkeyTranslation", "holdDelayMs", "hotkeyMode"].some(key => key in patch)) applyHotkeys(next);
    if ("theme" in patch) applyNativeTheme(next.theme);
    // 旧模型 worker 常驻数百 MB～GB：切换本身就是「不再用它」信号，立即释放而非等空闲计时
    if ("localModel" in patch && next.localModel !== prevModel) {
      releaseSherpaWorker();
      stopLocalServer();
      // 新模型已在本地则立即预热，切换后的第一句不再承担 ONNX 冷启动
      if (next.asrProvider === "local" && isSherpaModel(next.localModel)) {
        prewarmSherpa(next.localModel, next.language);
      }
    }
    // 流式字幕 worker（约 238MB 常驻）随开关联动：关即释放；开且本地识别、模型就绪才预热
    // （流式只服务本地通道的草稿字幕，云端 provider 开着也吃不到，别白驻内存）；
    // session 中途的开关变化不热切换（正在说的那句沿用旧方式），下一句自然生效
    if ("streamingCaptions" in patch) {
      if (!next.streamingCaptions) releaseStreamingWorker();
      else if (next.asrProvider === "local" && streamingModelReady()) prewarmStreamingCaptions();
    }
    // 切走豆包 provider 时收掉隐藏预载的桥接窗口，不让其继续保持豆包连接
    if ("asrProvider" in patch && next.asrProvider !== "doubao") closeBridge();
    if ("asrProvider" in patch && next.asrProvider !== "chatgpt") closeChatgptBridge();
    if ("launchAtLogin" in patch) await applyLaunchAtLogin(next.launchAtLogin);
    if (
      "uiLanguage" in patch ||
      "asrProvider" in patch ||
      "localModel" in patch ||
      "asrBaseUrl" in patch ||
      "asrApiKey" in patch ||
      "seedAsrAuthMode" in patch || "seedAsrApiKey" in patch || "seedAsrAppId" in patch ||
      "seedAsrAccessToken" in patch || "seedAsrResourceId" in patch
    ) {
      refreshTrayMenu();
    }
    if ("remoteMicEnabled" in patch || "remoteMicMode" in patch || "remoteRelayUrl" in patch) {
      await syncRemoteMic(next.remoteMicEnabled);
    } else if ("uiLanguage" in patch) {
      // 中转二维码携带界面语言：切语言时原地重算 URL/QR，无需关开开关
      await refreshRemoteMicQr();
    }
    pushSettings(sender);
    return next;
  };
  ipcMain.handle("settings:update", (e, patch: Partial<Settings>) => applySettingsPatch(patch, e.sender));
  ipcMain.handle("config:export", async () => {
    const res = await dialog.showSaveDialog({
      defaultPath: join(app.getPath("documents"), `qingshuo-config-${new Date().toISOString().slice(0, 10)}.json`),
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    try {
      // 导出可能赶上大配置/词典：同步写会卡住主进程 IPC，改走 fs/promises
      await writeFile(res.filePath, JSON.stringify(buildConfigExport(), null, 2), "utf8");
      return { ok: true };
    } catch (error) {
      log.error("config export failed", error);
      return { ok: false, error: humanSaveError(error) };
    }
  });
  // 历史/词典/转录导出统一走原生「另存为」：浏览器 a[download] 通道的保存框标题会露出 blob:file:///…UUID
  ipcMain.handle("file:saveText", async (_e, req: SaveTextRequest): Promise<boolean> => {
    const ext = req.fileName.split(".").pop() ?? "txt";
    const res = await dialog.showSaveDialog({
      title: req.title,
      defaultPath: join(app.getPath("documents"), req.fileName),
      filters: [{ name: req.filterName, extensions: [ext] }],
    });
    if (res.canceled || !res.filePath) return false;
    try {
      // UTF-8 BOM：写字板等按 ANSI 猜编码的旧编辑器打开 CJK 不乱码；
      // 转录导出可达数 MB，同步写会卡住主进程（托盘/热键/PCM 管道），改走 fs/promises
      await writeFile(res.filePath, `\ufeff${req.content}`, "utf8");
      const savedPath = res.filePath;
      showToast(t("toast.exportSaved"), savedPath, {
        label: t("toast.exportReveal"),
        run: () => shell.showItemInFolder(savedPath),
      });
      return true;
    } catch (error) {
      log.error(`save text failed (${res.filePath})`, error);
      showToast(t("toast.exportFailed"), humanSaveError(error));
      return false;
    }
  });
  ipcMain.handle("config:import", createConfigImportHandler({
    chooseFile: () => dialog.showOpenDialog({
      filters: [{ name: "JSON", extensions: ["json"] }],
      properties: ["openFile"],
    }),
    readFile: filePath => readFile(filePath, "utf8"),
    parse: parseConfigImport,
    applySettingsPatch,
    onError: error => log.error("config import failed", error),
  }));
  // 轻量新版提示（非自动更新）：启动后空闲预拨一次 GitHub latest release，可在 通用 → 自动检查更新 关掉。
  // 匿名 API 限额 60 次/时/IP，共享出口 IP 极易耗尽：成功结果落盘缓存 24h，失败 30 分钟后重试至多 3 次，仍失败静默（离线不打扰）
  let latestRetriesLeft = 3;
  const startupUpdateCheck = async (): Promise<void> => {
    if (!getSettings().autoUpdateCheck) return;
    let tag = "";
    try {
      // 缓存来源与安装包名由更新器统一校验，旧上游 tag 不得绕过检查触发提示。
      tag = await latestReleaseTag();
      if (tag) log.info(`latest release prefetched: ${tag}`);
    } catch {
      // 离线：稍后重试（重试前再看一次开关，期间关掉就不再拨）
      if (latestRetriesLeft-- > 0) setTimeout(() => void startupUpdateCheck(), 30 * 60_000);
      return;
    }
    announceUpdateIfNewer(tag, announceUpdateToast);
  };
  // 更新提示与设置 → 常规 → 版本与更新使用同一个入口。
  // 24h 缓存命中、30 分钟离线重试成功都要提示；
  // 仅 Windows（mac 无应用内更新，点了也到不了下载按钮，保持关于页提示即可）
  function announceUpdateToast(tag: string): void {
    showToast(
      t("toast.updateAvailable"),
      t("toast.updateAvailableBody", { version: tag.replace(/^v/, "") }),
      {
        label: t("toast.updateGoDownload"),
        run: () => {
          showMain();
          mainWin?.webContents.send("goto", { page: "settings", tab: "general#updates" });
        },
      },
      10000,
    );
  }
  setTimeout(() => void startupUpdateCheck(), 5000);
  // 应用内更新：仅 Windows；mac 检查最多到 releaseOnly，关于页退回「前往 Releases」提示。
  // download 不收渲染层入参：目标一律取主进程 checkUpdate 的结果（fileName 会进 join/URL，不可信）
  ipcMain.handle("update:check", () => checkUpdate());
  ipcMain.handle("update:state", () => updateState());
  ipcMain.handle("update:download", () => void downloadUpdate());
  ipcMain.handle("update:cancel", () => cancelUpdateDownload());
  ipcMain.handle("update:install", () => installUpdate());
  ipcMain.handle("hotkey:capture", () => hotkeys.captureNext());
  ipcMain.handle("history:list", () => getHistory());
  ipcMain.handle("history:clear", () => {
    dictation.forgetRecordings();
    clearHistory();
    clearFailedAudio();
    return getHistory();
  });
  ipcMain.handle("history:delete", (_e, ids: string[]) => {
    dictation.forgetRecordings(ids);
    deleteHistory(ids);
    return getHistory();
  });
  ipcMain.handle("history:restore", (_e, item: HistoryItem, index: number) => {
    restoreHistory(item, index);
    return getHistory();
  });
  ipcMain.handle("history:retryable", () => dictation.status().retryableRecording);
  ipcMain.handle("history:retry", (_e, id: string) => microphoneTest.isTesting()
    ? { ok: false, detail: "请先关闭麦克风测试，再重试识别。" }
    : microphoneTest.runRecording(() => dictation.retryHistory(id)));
  ipcMain.handle("history:correct", (_e, id: string, text: string) => {
    updateHistoryItem(id, { text });
    return getHistory();
  });
  ipcMain.handle("stats:get", () => getStats());
  ipcMain.handle("doubao:ready", () => hasAppKey());
  ipcMain.handle("doubao:activate", () => showBridge());
  ipcMain.handle("chatgpt:ready", () => chatgptLoggedIn());
  ipcMain.handle("chatgpt:login", () => showChatgptLogin());
  ipcMain.handle("chatgpt:test", () => testChatgpt());
  ipcMain.handle("doubao:test", () => testDoubao());
  ipcMain.handle("record:cancel", () => microphoneTest.isTesting() ? stopMicrophoneTest() : dictation.cancel());
  ipcMain.handle("record:dismiss-error", () => {
    if (!microphoneTest.isTesting()) dictation.dismissError();
  });
  ipcMain.handle("record:retry", () => !microphoneTest.isTesting() && microphoneTest.runRecording(() => dictation.retryLast()));
  ipcMain.handle("local:models", () => AVAILABLE_LOCAL_MODELS.map((m) => ({ ...m })));
  ipcMain.handle("local:status", (_e, model: string) => localModelStatus(model));
  ipcMain.handle("local:download", async (_e, model: string) => {
    const result = await downloadLocalModel(model);
    if (result.downloaded) {
      showToast(t("toast.modelReady"), t("toast.modelReadyBody"));
      refreshTrayMenu();
      // “已就绪”提示弹出时同步预热：用户看到提示后马上按住说话也不再整句等模型冷加载
      const s = getSettings();
      if (s.asrProvider === "local" && s.localModel === model && isSherpaModel(model)) {
        prewarmSherpa(model, s.language);
      }
      // 流式字幕模型下完即预热（本地识别且开关开着才有意义），第一句直接吃上流式草稿
      if (model === STREAMING_CAPTIONS && s.streamingCaptions && s.asrProvider === "local") prewarmStreamingCaptions();
    }
    return result;
  });
  ipcMain.handle("local:cancelDownload", () => cancelLocalModelDownload());
  ipcMain.handle("local:delete", (_e, model: string) => {
    // 先停掉可能占用模型文件的推理进程/线程，Windows 下否则删不掉
    releaseSherpaWorker();
    stopLocalServer();
    // 流式 worker 也持有模型文件句柄：删流式模型前同样要先释放
    if (model === STREAMING_CAPTIONS) releaseStreamingWorker();
    const result = deleteLocalModel(model);
    refreshTrayMenu();
    return result;
  });
  ipcMain.handle("settings:reset", async () => {
    const next = resetSettingsToDefaults();
    applyHotkeys(next);
    applyNativeTheme(next.theme);
    releaseSherpaWorker();
    stopLocalServer();
    closeBridge();
    closeChatgptBridge();
    await applyLaunchAtLogin(next.launchAtLogin);
    await syncRemoteMic(next.remoteMicEnabled);
    refreshTrayMenu();
    pushSettings();
    return next;
  });
  ipcMain.handle("app:factoryReset", () => {
    quitting = true;
    hotkeys.stop();
    stopLocalServer();
    // 带标记重启：新实例在一切初始化前整体删除 userData（见 reset.ts），避开本实例对日志/缓存文件的占用
    app.relaunch({ args: process.argv.slice(1).filter((a) => a !== "--factory-reset").concat("--factory-reset") });
    app.exit(0);
  });
  ipcMain.handle("punct:status", () => punctStatus());
  ipcMain.handle("punct:download", () => downloadPunct());
  ipcMain.handle("transcribe:start", (_e, buffer: ArrayBuffer, fileName?: string) =>
    startTranscribe(getSettings(), new Float32Array(buffer), fileName),
  );
  ipcMain.handle("transcribe:cancel", () => cancelTranscribe());
  ipcMain.handle("transcribe:state", () => transcribeState());
  let suspendTimer: NodeJS.Timeout | undefined;
  ipcMain.handle("hotkey:suspend", (event, suspended: boolean) => {
    if (event.sender !== mainWin?.webContents) return;
    clearTimeout(suspendTimer);
    if (suspended) dictation.cancelPendingStart();
    hotkeys.setSuspended(Boolean(suspended));
    if (suspended) suspendTimer = setTimeout(() => hotkeys.setSuspended(false), 20000);
  });
  const testDraft = (config: unknown): { url: string; apiKey: string; model: string } | null => {
    if (config === undefined) return null;
    if (!config || typeof config !== "object") throw new Error("模型配置无效。");
    const value = config as Record<string, unknown>;
    if (["url","apiKey","model"].some(key => typeof value[key] !== "string")) throw new Error("模型配置无效。");
    return value as { url: string; apiKey: string; model: string };
  };
  ipcMain.handle("polish:test", (_event, draft: unknown) => {
    const config = testDraft(draft);
    return testPolish(config ? { ...getSettings(), polishBaseUrl: config.url, polishApiKey: config.apiKey, polishModel: config.model } : getSettings());
  });
  ipcMain.handle("remotemic:info", () => remoteMicInfo());
  ipcMain.handle("asr:test", (_event, draft: unknown) => {
    const config = getSettings().asrProvider === "seed-asr" ? undefined : testDraft(draft);
    return testAsr(config ? { ...getSettings(), asrBaseUrl: config.url, asrApiKey: config.apiKey, asrModel: config.model } : getSettings());
  });
  ipcMain.handle("mic:list", () => recorderRequestReply<Array<{deviceId:string;label:string}>>("recorder:enumerate", "recorder:devices"));
  ipcMain.handle("mic:test", async (_event, on: boolean) => {
    if (on) {
      try { await microphoneTest.start(); }
      catch (error) { scheduleRecorderRecycle(); throw error; }
    } else await stopMicrophoneTest();
  });
  ipcMain.handle("window:minimize", () => BrowserWindow.getFocusedWindow()?.minimize());
  ipcMain.handle("window:maximize", () => {
    const win = BrowserWindow.getFocusedWindow();
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle("window:close", () => BrowserWindow.getFocusedWindow()?.close());
  ipcMain.handle("open:external", (_e, url: string) => shell.openExternal(url));
  ipcMain.handle("log:open", () => shell.showItemInFolder(log.transports.file.getFile().path));

  // PCM 帧走命名管道（Node net）而非 Chromium IPC：实测逐帧结构化拷贝（无论
  // ipcRenderer.send 还是 MessagePort）都会在录音渲染进程原生内存里线性累积
  // 不释放（≈1.4~2MB/min）；Electron 43 的 MessagePort transfer 到主进程
  // ev.data 恒为 null。管道走纯 Node Buffer，完全绕开 Chromium 序列化。
  // 有序 16 字节包头包含 capture token、序号/累计样本；PCM、诊断和尾帧标记共用此管道。
  const pipeServer = createServer((sock) => {
    const decoder = new PcmPipeDecoder({
      control: value => dictation.captureMetadata(value),
      pcm: (frame, peak, token, sequence) => {
        dictation.capturePcm(frame, token, sequence);
        for (const win of [panelWin, mainWin]) if (win && !win.isDestroyed()) win.webContents.send("level", peak);
      },
      drain: (id, token, samples) => { dictation.captureDrained(token, samples); drainRequests.get(id)?.(token); },
      invalid: () => { dictation.captureProblem(); log.warn("Invalid or truncated PCM pipe packet"); sock.destroy(); },
    });
    sock.on("data", chunk => decoder.push(chunk));
    sock.on("close", () => decoder.close());
    sock.on("error", () => { dictation.captureProblem(); log.warn("PCM pipe disconnected"); });
  });
  pipeServer.on("error", (error) => log.error("pcm pipe server error", error));
  // 上次异常退出残留的 socket 文件会让 listen 报 EADDRINUSE
  if (isMac) rmSync(PCM_PIPE, { force: true });
  pipeServer.listen(PCM_PIPE);
  ipcMain.on("recorder:error", (_e, message: string, requestId?: number) => {
    if (_e.sender !== recorderWin?.webContents) return;
    if (requestId !== undefined) return;
    if (microphoneTest.isTesting()) cancelMicrophoneTest();
    else dictation.cancel();
    const body =
      message === "@micDenied"
        ? t("error.micDenied")
        : message === "@micNotFound"
          ? t("error.micNotFound")
          : message;
    showToast(t("toast.micUnavailable"), body);
  });
}

void app.whenReady().then(() => {
  initMuteRecovery(app.getPath("userData"));
  registerIpc();
  const startHidden = getSettings().startMinimized && process.argv.includes("--hidden");
  mainWin = createMainWindow(!startHidden);
  panelWin = createPanelWindow();
  panelWin.once("closed", () => panelHide.cancel());
  toastWin = createToastWindow();
  recorderWin = createRecorderWindow(PCM_PIPE);
  setupTray();

  onAppKeyCaptured(() => pushSettings());
  onLocalModelStatus((s) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("local:model", s);
  });
  onUpdateState((s) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("update:state", s);
  });
  onPunctStatus((s) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("punct:status", s);
  });
  onTranscribeState((s) => {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send("transcribe:state", s);
  });

  const settings = getSettings();
  applyHotkeys(settings);
  applyNativeTheme(settings.theme);
  startHotkeys();
  void applyLaunchAtLogin(settings.launchAtLogin);
  // 仅当前 provider 是豆包才预载桥接窗口：其他 provider 下残留的 app key 缓存不应触发任何出网
  if (settings.asrProvider === "doubao" && hasAppKey()) ensureBridge();
  if (settings.remoteMicEnabled) void syncRemoteMic(true);
  // 启动后空闲预热离线模型，把 ONNX 冷启动成本移出用户第一句
  if (settings.asrProvider === "local" && isSherpaModel(settings.localModel)) {
    setTimeout(() => prewarmSherpa(getSettings().localModel, getSettings().language), 3000);
  }
  // 流式草稿与终稿模型类型无关（whisper 终稿 + 流式草稿合法）：只按 provider 门控，
  // 不嵌在 sherpa 条件里，否则 whisper 终稿用户的第一句字幕要等按需拉起
  if (settings.asrProvider === "local" && settings.streamingCaptions) {
    setTimeout(() => {
      if (getSettings().asrProvider === "local" && getSettings().streamingCaptions) prewarmStreamingCaptions();
    }, 5000);
  }
  // 设置写盘被拒（文件只读/权限不足）时给可见提示，否则重启后改动静默丢失
  onPersistError(() => showToast(t("toast.saveFailed"), t("toast.saveFailedBody")));
  if (wasStoreRecovered()) {
    setTimeout(() => showToast(t("toast.configRecovered"), t("toast.configRecoveredBody")), 1500);
  }
  if (wasHistoryRecovered()) {
    setTimeout(() => showToast(t("toast.historyRecovered"), t("toast.historyRecoveredBody")), 2600);
  }
  // 跨配置目录的双实例防护：正式版与绿色/测试版合法并存，但全局热键会双响、文字落两遍；
  // 后启动的实例（正是制造冲突的一方）在此报警并指明对方是谁
  void startInstanceGuard().then((other) => {
    if (!other) return;
    const desc = describeInstancePath(other.userDataPath, app.getPath("home"));
    const who = other.version ? `${desc}（v${other.version}）` : desc;
    setTimeout(() => showToast(t("toast.instanceConflict"), t("toast.instanceConflictBody", { path: who })), 3600);
  });

  // Window teardown/navigation must invalidate a pending ready, not just an active test.
  mainWin.on("hide", cancelMicrophoneTest);
  mainWin.webContents.on("render-process-gone", cancelMicrophoneTest);
  mainWin.webContents.on("destroyed", cancelMicrophoneTest);
  mainWin.webContents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) cancelMicrophoneTest();
  });
  mainWin.on("close", (ev) => {
    // 关主窗口 = 收进托盘继续待命，从托盘退出才真正退出
    if (quitting) return;
    ev.preventDefault();
    mainWin?.hide();
  });

  app.on("second-instance", () => showMain());
  // macOS 点 Dock 图标：主窗口被关进托盘后重新展示
  app.on("activate", () => showMain());
});

app.on("before-quit", () => {
  quitting = true;
  dictation.clearErrorTimer();
  panelHide.cancel();
  cancelMicrophoneTest();
  hotkeys.stop();
  disposeEscBlock();
  stopLocalServer();
  void stopRemoteMic();
  if (isMac) rmSync(PCM_PIPE, { force: true });
});

app.on("window-all-closed", () => {
  if (quitting) app.quit();
});
