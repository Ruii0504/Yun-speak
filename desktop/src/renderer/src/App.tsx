import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Clock,
  Home as HomeIcon,
  Minus,
  Settings as SettingsIcon,
  Square,
  X,
  type LucideIcon,
} from "lucide-react";
import logoUrl from "./assets/logo.svg";
import { api, type InitPayload } from "./api";
import { getT } from "./i18n";
import { SENSEVOICE } from "../../shared/localModels";
import type {
  HistoryItem,
  Settings,
  Stats,
  StatusPayload,
} from "../../shared/types";
import { RemoteMicPanel } from "./components/RemoteMicPanel";
import { createPrototypePreferences, preferencesPatch, type PrototypePreferences } from "./pages/settings/prototypeTypes";
import { Home } from "./pages/Home";
import { History } from "./pages/History";
import { Dictionary } from "./pages/Dictionary";
import { Transcribe } from "./pages/Transcribe";
import { Diagnosis } from "./pages/Diagnosis";
import { SettingsSaveGuard } from "./lib/settingsSaveGuard";
import { redactRecognitionError } from "./lib/recognitionConfig";
import { SettingsPage } from "./pages/settings";

type Page = "home" | "history" | "dictionary" | "transcribe" | "settings" | "diagnosis";

export default function App() {
  const [init, setInit] = useState<InitPayload | null>(null);
  const [page, setPage] = useState<Page>("home");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [doubaoReady, setDoubaoReady] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [diagnosisBusy, setDiagnosisBusy] = useState(false);
  const [modelTesting, setModelTesting] = useState(false);
  const modelTestPending = useRef(false);
  const [diagnosisCapture, setDiagnosisCapture] = useState<{ armed: boolean; source?: string } | null>(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  // 只有持久化成功的设置可用于测试；保存锁由 App 持有，切页后仍有效。
  const [preferences, setPreferences] = useState<PrototypePreferences | null>(null);
  const preferencesRef = useRef<PrototypePreferences | null>(null);
  const saveGuard = useRef(new SettingsSaveGuard());
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const onCaptureChange = useCallback((capturing: boolean) => {
    void api.suspendHotkeys(capturing).catch(() => setSettingsError("快捷键录制暂不可用，请重试。"));
  }, []);
  // 主进程引导跳转（如改写缺润色模型时直达 设置→模型）
  const [settingsJump, setSettingsJump] = useState<string | null>(null);
  // 各页共用一个滚动容器：切页时回到顶部，否则新页会继承上一页的滚动位置从中间打开
  const mainRef = useRef<HTMLElement>(null);
  // 先重置滚动，再由设置页定位目标区，避免覆盖模型配置等入口的定向跳转。
  useLayoutEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [page]);

  useEffect(() => {
    void api.init().then((data) => {
      setInit(data);
      setSettings(data.settings);
      preferencesRef.current = createPrototypePreferences(data.settings);
      setPreferences(preferencesRef.current);
      setHistory(data.history);
      statusRef.current = data.status;
      setStatus(data.status);
      setDoubaoReady(data.doubaoReady);
      setStats(data.stats);
    });
    const offStatus = api.onStatus((payload) => {
      statusRef.current = payload;
      setStatus(payload);
      if (payload.state === "idle") {
        void api.history().then(setHistory);
        void api.doubaoReady().then(setDoubaoReady);
        void api.stats().then(setStats);
      }
    });
    // 转录完成也会写入历史，收到完成态即刷新列表
    const offTranscribe = api.onTranscribeState((s) => {
      if (!s.running && s.percent === 100 && s.segments.length > 0) void api.history().then(setHistory);
    });
    const offSettings = api.onSettings(({ settings: s }) => {
      setSettings(s);
      preferencesRef.current = createPrototypePreferences(s);
      setPreferences(preferencesRef.current);
      void api.doubaoReady().then(setDoubaoReady);
    });
    const offGoto = api.onGoto(({ page: p, tab }) => {
      setPage(p as Page);
      if (tab) setSettingsJump(tab);
    });
    return () => {
      offStatus();
      offTranscribe();
      offSettings();
      offGoto();
    };
  }, []);

  // 主题：跟随系统 / 浅色 / 深色；.dark 挂到 <html> 上，全站配色由 global.css 的调色板重映射生效
  const theme = preferences?.theme ?? settings?.theme ?? "system";
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && mq.matches));
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);

  const t = useMemo(
    () => (settings && init ? getT(settings.uiLanguage, init.systemLocale) : null),
    [settings?.uiLanguage, init?.systemLocale],
  );

  if (!init || !settings || !status || !t || !preferences) return null;

  const recordingOrProcessing = !["idle", "error"].includes(status.state) || Boolean(diagnosisCapture?.source);
  const settingsLocked = recordingOrProcessing || diagnosisBusy || modelTesting || settingsSaving;
  const assertSettingsEditable = () => {
    saveGuard.current.assertIdle();
    if (!["idle", "error"].includes(statusRef.current?.state ?? "idle") || diagnosisCapture?.source || diagnosisBusy || modelTestPending.current) throw new Error("录音或处理进行中，请结束后再修改设置。");
  };

  const persistSettings = async (patch: Partial<Settings>): Promise<Settings> => {
    assertSettingsEditable();
    return saveGuard.current.run(async () => {
      setSettingsSaving(true);
      setSettingsError("");
      try {
        const saved = await api.updateSettings(patch);
        setSettings(saved);
        preferencesRef.current = createPrototypePreferences(saved);
        setPreferences(preferencesRef.current);
        return saved;
      } catch (error) {
        const detail = redactRecognitionError(error instanceof Error ? error.message : "设置保存失败，请重试。", settings, patch);
        setSettingsError(detail);
        throw new Error(detail);
      } finally { setSettingsSaving(false); }
    });
  };

  const update = (patch: Partial<Settings>) => {
    // SenseVoice 是中/日/韩/粤模型，从英文识别切换时联动为自动检测。
    if (patch.localModel === SENSEVOICE && settings.language === "en" && !("language" in patch)) patch = { ...patch, language: "auto" };
    void persistSettings(patch).catch(error => setSettingsError(error instanceof Error ? error.message : "暂时无法修改设置。"));
  };

  const savePreferences = async (next: PrototypePreferences): Promise<void> => {
    assertSettingsEditable();
    const patch = preferencesPatch(preferencesRef.current ?? preferences, next);
    if (Object.keys(patch).length) await persistSettings(patch);
  };

  const NAV: Array<{ id: Page; label: string; icon: LucideIcon }> = [
    { id: "home", label: t("nav.home"), icon: HomeIcon },
    { id: "history", label: t("nav.history"), icon: Clock },
    { id: "dictionary", label: t("nav.dictionary"), icon: BookOpen },
    { id: "settings", label: t("nav.settings"), icon: SettingsIcon },
  ];

  return (
    <div className="qs-shell flex h-full text-slate-800">
      {/* 顶部拖拽区 + 窗口按钮 */}
      <div
        className="qs-window-controls drag fixed inset-x-0 top-0 z-50 flex h-10 items-stretch justify-end"
        onDoubleClick={() => void api.toggleMaximize()}
      >
        <button
          aria-label="最小化"
          className="no-drag flex w-12 items-center justify-center text-slate-400 hover:bg-slate-200 hover:text-slate-600"
          onClick={() => void api.minimize()}
        >
          <Minus className="h-4 w-4" />
        </button>
        <button
          className="no-drag flex w-12 items-center justify-center text-slate-400 hover:bg-slate-200 hover:text-slate-600"
          aria-label="最大化或还原"
          onClick={() => void api.toggleMaximize()}
        >
          <Square className="h-3.5 w-3.5" />
        </button>
        <button
          className="no-drag flex w-12 items-center justify-center text-slate-400 hover:bg-red-500 hover:text-white"
          aria-label="关闭窗口"
          onClick={() => void api.close()}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 侧边栏 */}
      <aside className="qs-sidebar flex w-52 shrink-0 flex-col border-r border-slate-200 bg-white/70 pt-10">
        <div className="flex items-center gap-2 px-5 pb-6">
          <img src={logoUrl} alt="" className="h-9 w-9 rounded-xl" />
          <div>
            <div className="text-sm font-semibold leading-tight">{t("app.name")}</div>
            <div className="text-xs text-slate-400">{t("app.tagline")}</div>
          </div>
        </div>
        <nav className="flex flex-col gap-1 px-3">
          {NAV.map((item) => (
            <button
              key={item.id}
              aria-current={page === item.id ? "page" : undefined}
              onClick={() => setPage(item.id)}
              className={`flex items-center gap-3 rounded-xl px-4 py-2.5 text-left text-sm transition-colors ${
                page === item.id ? "bg-indigo-50 font-medium text-indigo-600" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <item.icon className="h-4 w-4" strokeWidth={page === item.id ? 2.2 : 1.8} />
              {item.label}
            </button>
          ))}
        </nav>
        <div className="mt-auto px-5 pb-4 text-xs text-slate-400">
          <div className="qs-sidebar-signature">轻说 · 语音输入</div>
          <div className="mt-1">v{init.version}</div>
        </div>
      </aside>

      {/* 滚动容器从拖拽条下方开始，内容滚不进 drag 区，按钮不会被吞点击 */}
      <main ref={mainRef} className="qs-main mt-10 min-w-0 flex-1 overflow-y-auto px-8 pb-10 pt-2">
        {page === "home" && (
          <Home
            t={t}
            settings={settings}
            doubaoReady={doubaoReady}
            stats={stats ?? init.stats}
            remoteMic={<RemoteMicPanel t={t} s={settings} update={update} variant="home" />}
            setQuietMode={async enabled => { await persistSettings({ quietMode: enabled }); }}
            setPolishEnabled={async enabled => { await persistSettings({ polishEnabled: enabled }); }}
            shortcuts={preferences.shortcuts}
            goDiagnosis={() => setPage("diagnosis")}
            diagnosisArmed={Boolean(diagnosisCapture?.armed || diagnosisCapture?.source)}
            recording={settingsLocked}
            goSettings={() => setPage("settings")}
            goRemoteMic={() => {
              setSettingsJump("voice#remote-mic");
              setPage("settings");
            }}
            goModelSettings={() => {
              setSettingsJump("model");
              setPage("settings");
            }}
            update={update}
          />
        )}
        {page === "history" && (
          <History
            t={t}
            history={history}
            setHistory={(h) => {
              setHistory(h);
              // 清空历史会同步清统计，首页卡片跟着刷新
              void api.stats().then(setStats);
            }}
            settings={settings}
            update={update}
          />
        )}
        {page === "dictionary" && <Dictionary t={t} settings={settings} update={update} />}
        {page === "transcribe" && (
          <Transcribe
            t={t}
            settings={settings}
          />
        )}
        <div hidden={page !== "diagnosis"}>
          <Diagnosis active={page === "diagnosis"} recording={recordingOrProcessing || modelTesting} settingsSaving={settingsSaving} settings={settings} onSavePhoneCapture={persistSettings} goHome={() => setPage("home")} goSettings={() => { setSettingsJump("model"); setPage("settings"); }} onBusyChange={setDiagnosisBusy} onCaptureStatus={setDiagnosisCapture} />
        </div>
        {page === "settings" && (
          <SettingsPage
            value={preferences}
            locked={settingsLocked}
            saving={settingsSaving}
            onChange={savePreferences}
            error={settingsError}
            remoteMic={<>
              <RemoteMicPanel t={t} s={settings} update={update} variant="settings" />
              <div className="qs-diagnosis-actions">
                <button type="button" className="qs-settings-button" onClick={() => setPage("diagnosis")}>在诊断中调整手机采集预设</button>
              </div>
            </>}
            onTest={async (kind, config) => {
              assertSettingsEditable();
              modelTestPending.current = true;
              setModelTesting(true);
              try {
                return await (kind === "recognition" ? api.testAsr(config.provider === "seed-asr" ? undefined : config) : api.testPolish(config));
              } finally {
                modelTestPending.current = false;
                setModelTesting(false);
              }
            }}
            onCaptureChange={onCaptureChange}
            jumpTab={settingsJump}
            clearJump={() => setSettingsJump(null)}
          />
        )}
      </main>
    </div>
  );
}
