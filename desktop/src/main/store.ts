import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";
import Store from "electron-store";
import log from "electron-log/main.js";
import { LOCAL_MODEL_IDS, RETIRED_LOCAL_MODEL_IDS, SENSEVOICE } from "../shared/localModels";
import { TRANSLATION_TARGET_LANGUAGES, type HistoryItem, type Settings, type Stats } from "../shared/types";
import { validateAsrSettingsPatch } from "../shared/asr-config";
import { EMPTY_STATS, countWords, legacySavedMs, savedMsFor } from "../shared/stats";
import { resolveLanguage } from "../shared/i18n";
import { normalizeBaseUrl } from "../shared/url";
import { DEFAULT_DESKTOP_QUIET_PROCESSING } from "./quiet-audio";

// 系统语言决定默认识别语言与简繁输出；本地模型默认统一 SenseVoice（唯一内置、官方分发的模型）。只影响全新用户默认值
const SYS_LOCALE = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
const CJK_LOCALE = /^(zh|ja|ko|yue)/.test(SYS_LOCALE);
// 繁体区（台港澳 / Hant）默认不强制简体，否则 whisper 用户的繁体输出会被改写
const HANT_LOCALE = /^zh-(hant|tw|hk|mo)/.test(SYS_LOCALE);

export const LOCALE_DEFAULT_LANGUAGE = CJK_LOCALE ? (SYS_LOCALE.startsWith("yue") ? "yue" : SYS_LOCALE.slice(0, 2)) : "en";

export const DEFAULT_SETTINGS: Settings = {
  // MacBook 内置键盘与 Magic Keyboard 没有右 Ctrl，mac 默认用右 Option（左右 Option 所有 Mac 键盘都有）
  hotkeyHold: process.platform === "darwin" ? "RightAlt" : "RightCtrl",
  hotkeyMode: "toggle",
  hotkeyRewrite: "F8",
  hotkeyTranslation: process.platform === "darwin" ? "RightCtrl" : "RightAlt",
  translationTargetLanguage: "en",
  holdDelayMs: 120,
  minRecordMs: 300,
  language: "auto",
  languageAutoMigrated: true,
  uiLanguage: "system",
  theme: "system",
  panelPosition: "auto",
  autoPaste: true,
  launchAtLogin: false,
  startMinimized: false,
  muteWhileRecording: false,
  quietMode: false,
  quietEchoCancellation: true,
  quietProcessing: DEFAULT_DESKTOP_QUIET_PROCESSING,
  // Retained for old config shape. Desktop runtime ignores the legacy fixed gain.
  quietFixedGainDb: undefined,
  quietFixedGainMigrated: true,
  quietFallbackProcessing: DEFAULT_DESKTOP_QUIET_PROCESSING,
  micDeviceId: "",
  polishEnabled: false,
  polishBaseUrl: "",
  polishApiKey: "",
  polishModel: "",
  hotwords: [],
  doubaoAppKey: "",
  // 默认走内置离线：零密钥零登录，新用户下完模型就能说第一句
  asrProvider: "local",
  seedAsrAuthMode: "api-key",
  seedAsrApiKey: "",
  seedAsrAppId: "",
  seedAsrAccessToken: "",
  seedAsrResourceId: "volc.seedasr.sauc.duration",
  asrBaseUrl: "",
  asrApiKey: "",
  asrModel: "",
  localModel: SENSEVOICE,
  localSimplified: !HANT_LOCALE,
  enhancedPunct: false,
  itn: true,
  keepFailedAudio: true,
  diagnosticsExportDir: "",
  captionLines: 3,
  streamingCaptions: false,
  remoteMicEnabled: false,
  remoteMicMode: "lan",
  // 旧中转设置保留用于兼容；当前产品只启动局域网连接。
  remoteRelayUrl: "",
  remoteRelayRoom: "",
  autoLearn: true,
  learnInaccessibleDismissed: false,
  autoUpdateCheck: true,
};

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

interface Schema {
  settings: Settings;
  /** 已迁到独立 history store；保留字段仅为旧版数据一次性迁移 */
  history: HistoryItem[];
  stats: Stats;
  doubaoAppKeyCache: string;
  mainWindowBounds: WindowBounds | null;
}

// 高频大体积的历史/统计单独存：改设置/存窗口位置不再重写 500 条历史，配置损坏时历史也不陪葬
interface HistorySchema {
  history: HistoryItem[];
  stats: Stats;
}

const STORE_OPTIONS: ConstructorParameters<typeof Store<Schema>>[0] = {
  name: "qingshuo",
  // 配置文件损坏（BOM/截断）时回落默认值，不能让应用起不来
  clearInvalidConfig: true,
  defaults: {
    settings: DEFAULT_SETTINGS,
    history: [],
    stats: EMPTY_STATS,
    doubaoAppKeyCache: "",
    mainWindowBounds: null,
  },
};

const HISTORY_STORE_OPTIONS: ConstructorParameters<typeof Store<HistorySchema>>[0] = {
  name: "history",
  clearInvalidConfig: true,
  defaults: {
    history: [],
    stats: EMPTY_STATS,
  },
};

// clearInvalidConfig 会静默清空损坏文件：先预检 JSON，解不开就备份一份 .bad，用户数据还能找回
function backupIfCorrupt(name: string): boolean {
  const file = join(app.getPath("userData"), `${name}.json`);
  if (!existsSync(file)) return false;
  // 预检必须和 electron-store 的解析器同样严格：它不剥 BOM，带 BOM 一样算损坏
  const raw = readFileSync(file, "utf8");
  try {
    JSON.parse(raw);
    return false;
  } catch {
    /* 继续走修复/备份 */
  }
  // 仅带 BOM（记事本另存的常见形态）：剥掉后写回即可修复，数据零丢失
  try {
    const stripped = raw.replace(/^\uFEFF/, "");
    JSON.parse(stripped);
    writeFileSync(file, stripped, "utf8");
    return false;
  } catch {
    try {
      copyFileSync(file, `${file}.bad`);
    } catch {
      /* 备份失败也继续：重建配置优先于保留残骸 */
    }
    return true;
  }
}

let storeRecovered = false;
let historyRecovered = false;

/** 启动时配置文件损坏被重建了吗？用于首屏提示用户 .bad 备份位置 */
export function wasStoreRecovered(): boolean {
  return storeRecovered;
}

/** 启动时历史文件损坏被重建了吗？提示文案与主配置区分（history.json.bad） */
export function wasHistoryRecovered(): boolean {
  return historyRecovered;
}

function createStore(): Store<Schema> {
  storeRecovered = backupIfCorrupt("qingshuo");
  try {
    return new Store<Schema>(STORE_OPTIONS);
  } catch {
    // clearInvalidConfig 只兜 JSON 解析失败；其它读取异常时把旧文件改名保留后用默认值重建
    try {
      const file = join(app.getPath("userData"), "qingshuo.json");
      renameSync(file, `${file}.bad`);
    } catch {
      /* 改名失败就只能靠重建覆盖 */
    }
    return new Store<Schema>(STORE_OPTIONS);
  }
}

const store = createStore();

function createHistoryStore(): Store<HistorySchema> {
  historyRecovered = backupIfCorrupt("history");
  const hs = new Store<HistorySchema>(HISTORY_STORE_OPTIONS);
  // 旧版历史/统计还在主配置里：一次性迁入独立 store 后从主配置删掉
  const legacy = store.get("history");
  if (legacy.length > 0 && hs.get("history").length === 0) {
    hs.set("history", legacy);
    hs.set("stats", store.get("stats"));
    store.set("history", []);
  }
  // 历史被清过但统计还在旧位置的情况也要迁
  if (hs.get("stats").sessions === 0 && store.get("stats").sessions > 0) {
    hs.set("stats", store.get("stats"));
  }
  if (store.get("stats").sessions > 0) {
    store.set("stats", EMPTY_STATS);
  }
  return hs;
}

const historyStore = createHistoryStore();

// One-time compatibility cleanup for retired settings; preserve text, models and keys.
try {
  if (Object.hasOwn(store.store, "personas")) store.delete("personas" as keyof Schema);
  const saved = store.get("settings");
  const current = knownSettings(saved);
  if (Object.keys(current).length !== Object.keys(saved).length) {
    store.set("settings", { ...DEFAULT_SETTINGS, ...current, languageAutoMigrated: saved.languageAutoMigrated });
  }
  let changed = false;
  const history = historyStore.get("history").map((item) => {
    const old = item as HistoryItem & { personaName?: string; personaId?: string };
    if (!Object.hasOwn(old, "personaName") && !Object.hasOwn(old, "personaId")) return item;
    const { personaName: _name, personaId: _id, ...entry } = old;
    changed = true;
    return entry;
  });
  if (changed) historyStore.set("history", history);
} catch {
  log.warn("Could not clean retired configuration fields; runtime ignores removed settings.");
}


// 磁盘写入被拒（文件只读/权限不足/备份软件锁定）时通知 UI，不能静默丢配置
let persistErrorHandler: ((error: unknown) => void) | null = null;
// Startup reads can precede UI registration. Deliver an early failure once it is ready.
let pendingPersistError: { error: unknown } | null = null;

export function onPersistError(handler: (error: unknown) => void): void {
  persistErrorHandler = handler;
  if (pendingPersistError) {
    const { error } = pendingPersistError;
    pendingPersistError = null;
    handler(error);
  }
}

function persist<K extends keyof Schema>(
  key: K, value: Schema[K], notify: boolean, failureMessage = `failed to persist ${key}`,
): boolean {
  try {
    store.set(key, value);
    return true;
  } catch (error) {
    log.error(failureMessage, error);
    if (notify) {
      if (persistErrorHandler) persistErrorHandler(error);
      else pendingPersistError = { error };
    }
    return false;
  }
}

export function getWindowBounds(): WindowBounds | null {
  return store.get("mainWindowBounds");
}

export function setWindowBounds(bounds: WindowBounds): void {
  // 窗口位置属锦上添花，写失败只落日志不打扰
  persist("mainWindowBounds", bounds, false);
}

/** Keep retired or unknown fields out of runtime settings, exports and future writes. */
function knownSettings(settings: Partial<Settings>): Partial<Settings> {
  const known: Partial<Settings> = Object.fromEntries(Object.entries(settings).filter(([key]) => Object.hasOwn(DEFAULT_SETTINGS, key)));
  if ("language" in known) known.language = normalizeLanguage(known.language);
  if ("translationTargetLanguage" in known && !TRANSLATION_TARGET_LANGUAGES.includes(known.translationTargetLanguage!)) {
    known.translationTargetLanguage = DEFAULT_SETTINGS.translationTargetLanguage;
  }
  return known;
}

function normalizeTranslationHotkey(settings: Settings): void {
  if (process.platform === "darwin" && settings.hotkeyHold === "RightAlt" && settings.hotkeyTranslation === "RightAlt") {
    settings.hotkeyTranslation = "RightCtrl";
  }
}

function normalizeLanguage(language: string | undefined): string {
  const trimmed = language?.trim();
  return !trimmed || /\s/.test(trimmed) ? DEFAULT_SETTINGS.language : trimmed;
}

let migratingSettings = false;

export function getSettings(): Settings {
  const stored = store.get("settings");
  const normalized: Settings = { ...stored, quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainDb: undefined, quietFixedGainMigrated: true };
  normalized.language = normalizeLanguage(stored.language);
  if (stored.languageAutoMigrated !== true) {
    if (normalized.language === "zh") {
      normalized.language = "auto";
    }
    normalized.languageAutoMigrated = true;
  }
  normalizeTranslationHotkey(normalized);
  const needsMigration = stored.hotkeyTranslation !== normalized.hotkeyTranslation ||
      stored.quietProcessing !== normalized.quietProcessing ||
      stored.quietFallbackProcessing !== normalized.quietFallbackProcessing ||
      stored.quietFixedGainDb !== normalized.quietFixedGainDb ||
      stored.quietFixedGainMigrated !== normalized.quietFixedGainMigrated ||
      stored.languageAutoMigrated !== normalized.languageAutoMigrated ||
      stored.language !== normalized.language;
  // A write failure can synchronously read settings again to localize the notification.
  if (needsMigration && !migratingSettings) {
    migratingSettings = true;
    try {
      persist("settings", normalized, true, "Desktop settings migration failed");
    } finally {
      migratingSettings = false;
    }
  }
  const merged = { ...DEFAULT_SETTINGS, ...knownSettings(normalized) };
  // 旧配置没有 localModel 字段时按识别语言回落：CJK 语言下 Parakeet 输出拉丁化文本，近乎不可用
  if (stored.localModel === undefined && /^(zh|ja|ko|yue)/.test(merged.language)) {
    merged.localModel = "sensevoice-small";
  }
  // 已下线的模型（内置 Parakeet 系列已从清单与下载源移除）：旧配置里的 id 回落到 SenseVoice，
  // 否则设置页选中项既不在清单、下载通道也不认它，用户必须先手动改回来才能用
  if ((RETIRED_LOCAL_MODEL_IDS as ReadonlyArray<string>).includes(merged.localModel)) {
    merged.localModel = SENSEVOICE;
  }
  // 运行时统一 LAN，读取不依赖迁移写盘成功。
  merged.remoteMicMode = "lan";
  if (merged.hotkeyMode !== "toggle" && merged.hotkeyMode !== "hold") {
    merged.hotkeyMode = DEFAULT_SETTINGS.hotkeyMode;
  }
  return merged;
}

/** 恢复默认设置：只重置偏好项，用户资产（词典热词、手机配对码、已下载模型的选择）保留 */
export function resetSettingsToDefaults(): Settings {
  const current = getSettings();
  const next: Settings = {
    ...DEFAULT_SETTINGS,
    quietFixedGainMigrated: true,
    hotwords: current.hotwords,
    remoteRelayUrl: current.remoteRelayUrl,
    remoteRelayRoom: current.remoteRelayRoom,
    // locale 默认模型可能没下载过：重置后落缺模型态，不如保留当前可用的选择
    localModel: current.localModel,
  };
  try { store.set("settings", next); } catch (error) {
    log.error("failed to persist settings", error);
    persistErrorHandler?.(error);
    throw new Error("设置未能保存，请检查应用数据目录是否可写。");
  }
  return next;
}

export function setSettings(patch: Partial<Settings>): Settings {
  validateAsrSettingsPatch(patch);
  // 旧窗口或配置导入可能仍提交 relay，不能重新激活隐藏的连接方式。
  const current = getSettings();
  const submitted = knownSettings(patch);
  if ("hotkeyMode" in submitted && submitted.hotkeyMode !== "toggle" && submitted.hotkeyMode !== "hold") {
    submitted.hotkeyMode = DEFAULT_SETTINGS.hotkeyMode;
  }
  const hasQuietProcessing = Object.hasOwn(submitted, "quietProcessing") && submitted.quietProcessing !== undefined;
  // Legacy windows and imports may still submit a desktop mode. Accept the patch shape,
  // then discard the old choice so it cannot reactivate a fixed-gain desktop path.
  submitted.quietProcessing = "adaptive";
  submitted.quietFallbackProcessing = "adaptive";
  submitted.quietFixedGainDb = undefined;
  submitted.quietFixedGainMigrated = true;
  const next: Settings = { ...current, ...submitted, remoteMicMode: "lan", quietProcessing: "adaptive", quietFallbackProcessing: "adaptive", quietFixedGainDb: undefined, quietFixedGainMigrated: true };
  next.asrApiKey ??= current.asrApiKey ?? "";
  if ("asrBaseUrl" in submitted && next.asrApiKey.trim() === (current.asrApiKey ?? "").trim() &&
      normalizeBaseUrl(submitted.asrBaseUrl ?? "") !== normalizeBaseUrl(current.asrBaseUrl)) {
    next.asrApiKey = "";
  }
  next.polishApiKey ??= current.polishApiKey ?? "";
  if ("polishBaseUrl" in submitted && next.polishApiKey.trim() === (current.polishApiKey ?? "").trim() &&
      normalizeBaseUrl(submitted.polishBaseUrl ?? "") !== normalizeBaseUrl(current.polishBaseUrl)) {
    next.polishApiKey = "";
  }
  normalizeTranslationHotkey(next);
  const saved = persist("settings", next, true);
  if (!saved && hasQuietProcessing) throw new Error("\u684c\u9762\u5904\u7406\u8bbe\u7f6e\u672a\u80fd\u4fdd\u5b58\uff0c\u8bf7\u68c0\u67e5\u5e94\u7528\u6570\u636e\u76ee\u5f55\u662f\u5426\u53ef\u5199\u3002");
  if (!saved && "diagnosticsExportDir" in patch) throw new Error("Diagnostics export directory could not be saved; check application data directory permissions.");
  if (!saved && "quietMode" in patch) throw new Error("轻声设置未能保存，请检查应用数据目录是否可写。");
  if (!saved && "polishEnabled" in patch) throw new Error("智能润色设置未能保存，请检查应用数据目录是否可写。");
  return saved ? next : current;
}

/** 不随导出文件流转的字段：凭证明文落盘有泄露风险，micDeviceId 绑定本机音频设备 */
// Migration completion is machine-local; old import fields are ignored and counted.
const NON_PORTABLE_KEYS: ReadonlyArray<keyof Settings> = ["polishApiKey", "asrApiKey", "doubaoAppKey", "micDeviceId", "seedAsrApiKey", "seedAsrAppId", "seedAsrAccessToken", "quietMode", "quietProcessing", "quietFixedGainDb", "quietFallbackProcessing", "quietFixedGainMigrated", "languageAutoMigrated"];

export interface ConfigExport {
  app: "qingshuo";
  configVersion: 1;
  exportedAt: string;
  settings: Partial<Settings>;
}

export function buildConfigExport(): ConfigExport {
  const settings: Partial<Settings> = { ...getSettings() };
  for (const key of NON_PORTABLE_KEYS) delete settings[key];
  return {
    app: "qingshuo",
    configVersion: 1,
    exportedAt: new Date().toISOString(),
    settings,
  };
}

/** 解析导入文件：只收留与默认值同形的已知字段，凭证/设备字段保留本机现值；ignored 计被丢弃的字段数供可见反馈 */
export function parseConfigImport(
  raw: string,
): { settings: Partial<Settings>; ignored: number } | null {
  let data: unknown;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const d = data as { app?: unknown; settings?: unknown };
  if (d.app !== "qingshuo" || typeof d.settings !== "object" || d.settings === null) return null;
  const incoming = d.settings as Record<string, unknown>;
  // Reject this field before any normalization can read/migrate local settings.
  validateAsrSettingsPatch({ quietProcessing: incoming.quietProcessing as Settings["quietProcessing"] });
  const patch: Partial<Settings> = {};
  const knownKeys = new Set<string>(Object.keys(DEFAULT_SETTINGS));
  let ignored = Object.keys(incoming).filter((k) => !knownKeys.has(k)).length;
  for (const key of Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>) {
    const value = incoming[key];
    if (value === undefined) continue;
    if (NON_PORTABLE_KEYS.includes(key)) {
      ignored++;
      continue;
    }
    const def = DEFAULT_SETTINGS[key];
    if (Array.isArray(def) ? !Array.isArray(value) : typeof value !== typeof def) {
      ignored++;
      continue;
    }
    Object.assign(patch, { [key]: value });
  }
  if (patch.language !== undefined) patch.language = normalizeLanguage(patch.language);
  // localModel 写入白名外的 id 会让听写陷入缺模型死态：非法值不导入，保留本机现值
  if (patch.localModel !== undefined && !LOCAL_MODEL_IDS.includes(patch.localModel)) {
    delete patch.localModel;
    ignored++;
  }
  // captionLines 值域外的数会持久化但 UI 下拉无对应项，显示与存储不一致：非法值不导入
  if (patch.captionLines !== undefined && ![1, 3, 6].includes(patch.captionLines)) {
    delete patch.captionLines;
    ignored++;
  }
  // streamingCaptions 只认布尔：非布尔（含 0/1 数字惯用误写）一律不导入，保留默认关
  if (patch.streamingCaptions !== undefined && typeof patch.streamingCaptions !== "boolean") {
    delete patch.streamingCaptions;
    ignored++;
  }
  if (patch.translationTargetLanguage !== undefined && !TRANSLATION_TARGET_LANGUAGES.includes(patch.translationTargetLanguage)) {
    delete patch.translationTargetLanguage;
    ignored++;
  }
  if (patch.hotkeyMode !== undefined && patch.hotkeyMode !== "toggle" && patch.hotkeyMode !== "hold") {
    delete patch.hotkeyMode;
    ignored++;
  }
  for (const key of ["asrProvider", "seedAsrAuthMode", "seedAsrResourceId"] as const) {
    if (patch[key] === undefined) continue;
    try { validateAsrSettingsPatch({ [key]: patch[key] }); }
    catch { delete patch[key]; ignored++; }
  }
  if (patch.hotwords) patch.hotwords = patch.hotwords.filter((w): w is string => typeof w === "string");
  return { settings: patch, ignored };
}

export function getHistory(): HistoryItem[] {
  return historyStore.get("history");
}

export function addHistory(item: HistoryItem): void {
  historyStore.set("history", [item, ...getHistory()].slice(0, 500));
}

export function clearHistory(): void {
  historyStore.set("history", []);
  // 清空历史同时归零统计：首页还显示已删会话的计数会让人以为数据没删干净
  historyStore.set("stats", EMPTY_STATS);
}

export function updateHistoryItem(id: string, patch: Partial<HistoryItem>): HistoryItem | null {
  const list = getHistory();
  const idx = list.findIndex((h) => h.id === id);
  if (idx < 0) return null;
  const next = { ...list[idx]!, ...patch };
  list[idx] = next;
  historyStore.set("history", list);
  return next;
}

/** 撤销删除：按原位置插回（幂等，去重后 clamp 到当前列表范围） */
export function restoreHistory(item: HistoryItem, index: number): void {
  const list = getHistory().filter((h) => h.id !== item.id);
  list.splice(Math.min(Math.max(index, 0), list.length), 0, item);
  historyStore.set("history", list.slice(0, 500));
}

export function deleteHistory(ids: string[]): void {
  const drop = new Set(ids);
  historyStore.set(
    "history",
    getHistory().filter((h) => !drop.has(h.id)),
  );
}

export function getStats(): Stats {
  return historyStore.get("stats");
}

/** 一句话的统计增量（savedMs 未迁移过的老数据顺带补算） */
function nextStats(current: Stats, text: string, durationMs: number): Stats {
  const savedSoFar =
    current.savedMs ??
    legacySavedMs(current.words, resolveLanguage(getSettings().uiLanguage, app.getLocale() || "zh-CN"));
  return {
    words: current.words + countWords(text),
    durationMs: current.durationMs + durationMs,
    sessions: current.sessions + 1,
    savedMs: savedSoFar + savedMsFor(text),
  };
}

export function addStats(text: string, durationMs: number): void {
  historyStore.set("stats", nextStats(getStats(), text, durationMs));
}

/**
 * 落一条历史 + 计一次统计：historyStore.set 每次都同步整写全量 JSON（最多 500 条），
 * 分开调 addHistory/addStats 会让每句话把同一份文件写两遍，这里合并成一次写盘
 */
export function addHistoryWithStats(item: HistoryItem, text: string, durationMs: number): void {
  historyStore.set({
    history: [item, ...getHistory()].slice(0, 500),
    stats: nextStats(getStats(), text, durationMs),
  });
}

export function getAppKeyCache(): string {
  return store.get("doubaoAppKeyCache");
}

export function setAppKeyCache(key: string): void {
  store.set("doubaoAppKeyCache", key);
}
