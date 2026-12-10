import { useEffect, useState } from "react";
import { api } from "../../api";
import type { Translator } from "../../i18n";
import { UI_LANGUAGES } from "../../../../shared/i18n";
import { STREAMING_CAPTIONS } from "../../../../shared/localModels";
import type { Settings } from "../../../../shared/types";
import { Row } from "../../components/Row";
import { Toggle } from "../../components/Toggle";
import { downloadPhaseText, downloadingLabel, humanDownloadError } from "../../lib/downloadError";
import { useConfirm } from "../../lib/useConfirm";
import { useLocalModelStatus } from "../../lib/useLocalModelStatus";

function GeneralTab(props: {
  t: Translator;
  s: Settings;
  update: (patch: Partial<Settings>) => void;
  holdKeyChoices: string[];
  rewriteKeyChoices: string[];
}) {
  const { t, s, update } = props;
  // 两个重置均不可逆：两步确认
  const reset = useConfirm<"settings" | "all">();
  const confirmReset = reset.armed;
  // 流式字幕模型是百 MB 级不可逆删除：独立的两步确认（超时自动复位见 useConfirm）
  const streamDel = useConfirm();
  const [streamModel, setStreamModel] = useLocalModelStatus(STREAMING_CAPTIONS);
  // 导出/导入结果提示，几秒后自动消失
  // 存 key/参数而非成品字符串：导入切换界面语言时，提示跟随当前语言重新翻译
  const [backupMsg, setBackupMsg] = useState<{
    key: Parameters<Translator>[0];
    params?: Record<string, string | number>;
    ignored?: number;
    error: boolean;
  } | null>(null);
  useEffect(() => {
    if (!backupMsg) return;
    const timer = setTimeout(() => setBackupMsg(null), 5000);
    return () => clearTimeout(timer);
  }, [backupMsg]);
  const transferConfig = (
    run: () => Promise<{ ok: boolean; canceled?: boolean; invalid?: boolean; error?: string; ignored?: number }>,
    okKey: Parameters<Translator>[0],
  ) => {
    void Promise.resolve().then(run).then((res) => {
      if (res.ok) setBackupMsg({ key: okKey, ignored: res.ignored, error: false });
      else if (res.canceled) setBackupMsg(null);
      else if (res.invalid) setBackupMsg({ key: "settings.configInvalid", error: true });
      else setBackupMsg({ key: "settings.configFailed", params: { error: res.error ?? "" }, error: true });
    }).catch((error: unknown) => {
      setBackupMsg({ key: "settings.configFailed", params: { error: error instanceof Error ? error.message : String(error) }, error: true });
    });
  };
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState(false);
  const recordKey = (): void => {
    if (capturing) return;
    setCapturing(true);
    setCaptureError(false);
    void api.captureHotkey().then((key) => {
      setCapturing(false);
      if (key === "unsupported") setCaptureError(true);
      else if (key) update({ hotkeyHold: key });
    });
  };
  const holdChoices = props.holdKeyChoices.includes(s.hotkeyHold)
    ? props.holdKeyChoices
    : [s.hotkeyHold, ...props.holdKeyChoices];
  return (
    <>
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="font-medium">{t("settings.hotkeys")}</div>
        <Row
          label={t("settings.hold")}
          hint={
            s.hotkeyHold.startsWith("Mouse")
              ? t("settings.holdMouseHint")
              : t("settings.holdHint", { key: s.hotkeyHold })
          }
          warning={captureError ? t("settings.holdCaptureUnsupported") : undefined}
        >
          <div className="flex items-center gap-2">
            <select
              className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
              value={s.hotkeyHold}
              onChange={(e) => update({ hotkeyHold: e.target.value })}
            >
              {holdChoices.map((key) => (
                <option key={key} value={key}>
                  {key === "MouseBack"
                    ? t("settings.mouseBack")
                    : key === "MouseForward"
                      ? t("settings.mouseForward")
                      : key === "MouseMiddle"
                        ? t("settings.mouseMiddle")
                        : key}
                </option>
              ))}
            </select>
            <button
              className={`shrink-0 whitespace-nowrap rounded-xl border px-3 py-1.5 text-sm ${
                capturing
                  ? "border-indigo-300 bg-indigo-50 text-indigo-600"
                  : "border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
              onClick={recordKey}
            >
              {capturing ? t("settings.holdCapturing") : t("settings.holdCapture")}
            </button>
          </div>
        </Row>
        <Row
          label={t("settings.rewriteKey")}
          hint={
            s.hotkeyRewrite === "Off"
              ? t("settings.rewriteKeyOffHint")
              : t("settings.rewriteKeyHint", { key: s.hotkeyRewrite })
          }
          warning={
            s.hotkeyRewrite !== "Off" && s.hotkeyRewrite === s.hotkeyHold
              ? t("settings.rewriteKeyConflict")
              : undefined
          }
        >
          <select
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.hotkeyRewrite}
            onChange={(e) => update({ hotkeyRewrite: e.target.value })}
          >
            {props.rewriteKeyChoices.map((key) => (
              <option key={key} value={key}>
                {key === "Off"
                  ? t("settings.rewriteKeyOff")
                  : key === "MouseBack"
                    ? t("settings.mouseBack")
                    : key === "MouseForward"
                      ? t("settings.mouseForward")
                      : key === "MouseMiddle"
                        ? t("settings.mouseMiddle")
                        : key}
              </option>
            ))}
          </select>
        </Row>
        <Row label={t("settings.holdDelay")} hint={t("settings.holdDelayHint")}>
          <select
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.holdDelayMs}
            onChange={(e) => update({ holdDelayMs: Number(e.target.value) })}
          >
            {[80, 120, 200, 300].map((ms) => (
              <option key={ms} value={ms}>
                {ms} ms
              </option>
            ))}
          </select>
        </Row>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="font-medium">{t("settings.appBehavior")}</div>
        <Toggle
          label={t("settings.launchAtLogin")}
          hint={t("settings.launchAtLoginHint")}
          value={s.launchAtLogin}
          onChange={(v) => update({ launchAtLogin: v })}
        />
        {s.launchAtLogin && (
          <div className="ml-4 border-l-2 border-slate-100 pl-4">
            <Toggle
              label={t("settings.startMinimized")}
              hint={t("settings.startMinimizedHint")}
              value={s.startMinimized}
              onChange={(v) => update({ startMinimized: v })}
            />
          </div>
        )}
        <Toggle
          label={t("settings.autoPaste")}
          hint={t("settings.autoPasteHint")}
          value={s.autoPaste}
          onChange={(v) => update({ autoPaste: v })}
        />
        <Toggle
          label={t("settings.mute")}
          hint={t("settings.muteHint")}
          value={s.muteWhileRecording}
          onChange={(v) => update({ muteWhileRecording: v })}
        />
        <Toggle
          label={t("settings.keepFailedAudio")}
          hint={t("settings.keepFailedAudioHint")}
          value={s.keepFailedAudio}
          onChange={(v) => update({ keepFailedAudio: v })}
        />
        <Toggle
          label={t("settings.autoUpdateCheck")}
          hint={t("settings.autoUpdateCheckHint")}
          value={s.autoUpdateCheck}
          onChange={(v) => update({ autoUpdateCheck: v })}
        />
        <Row label={t("settings.captionLines")} hint={t("settings.captionLinesHint")}>
          <select
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.captionLines}
            onChange={(e) => update({ captionLines: Number(e.target.value) })}
          >
            {[1, 3, 6].map((n) => (
              <option key={n} value={n}>
                {t(n === 1 ? "settings.captionLinesOption1" : "settings.captionLinesOption", { n: String(n) })}
              </option>
            ))}
          </select>
        </Row>
        <Toggle
          label={t("settings.streamingCaptions")}
          hint={t("settings.streamingCaptionsHint")}
          value={s.streamingCaptions === true}
          onChange={(v) => update({ streamingCaptions: v })}
        />
        <Row label={t("settings.streamingCaptionsModel")} hint={s.streamingCaptions && !streamModel?.downloaded ? t("settings.streamingCaptionsNotReady") : undefined}>
          <div className="flex flex-wrap items-center justify-end gap-3">
            {!streamModel ? (
              <span className="text-sm text-slate-400">…</span>
            ) : streamModel.downloaded ? (
              <>
                <span className="text-sm text-emerald-600">{t("settings.localModelReady")}</span>
                <button
                  className={`rounded-xl border px-4 py-2 text-sm ${
                    streamDel.armed
                      ? "border-red-200 bg-red-50 font-medium text-red-500 hover:bg-red-100"
                      : "border-slate-200 text-slate-500 hover:bg-slate-50"
                  }`}
                  onClick={() => streamDel.press(true, () => void api.localModelDelete(STREAMING_CAPTIONS).then(setStreamModel))}
                >
                  {streamDel.armed ? t("settings.localModelDeleteConfirm") : t("settings.localModelDelete")}
                </button>
              </>
            ) : (
              <>
                <button
                  className="rounded-xl bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-40"
                  disabled={Boolean(streamModel.downloading || streamModel.busyModel)}
                  onClick={() => void api.localModelDownload(STREAMING_CAPTIONS).then(setStreamModel)}
                >
                  {streamModel.downloading
                    ? downloadingLabel(streamModel, t)
                    : streamModel.partial != null
                      ? t("settings.localModelResume", { progress: String(streamModel.partial) })
                      : t("settings.localModelDownload")}
                </button>
                {streamModel.downloading && (
                  <>
                    <div className="h-1.5 w-40 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full bg-indigo-400" style={{ width: `${streamModel.progress}%` }} />
                    </div>
                    <button
                      className="rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50"
                      onClick={() => void api.localModelCancelDownload()}
                    >
                      {t("common.cancel")}
                    </button>
                    {downloadPhaseText(streamModel, t) && (
                      <span className="text-sm text-slate-400" role="status">
                        {downloadPhaseText(streamModel, t)}
                      </span>
                    )}
                  </>
                )}
                {streamModel.busyModel && !streamModel.downloading && (
                  <span className="text-sm text-slate-400">
                    {t("settings.localModelBusy", { model: streamModel.busyModel })}
                  </span>
                )}
                {streamModel.error && <span className="text-sm text-red-500">{humanDownloadError(streamModel.error, t)}</span>}
              </>
            )}
          </div>
        </Row>
        <Row label={t("settings.uiLanguage")} hint={t("settings.uiLanguageHint")}>
          <select
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.uiLanguage}
            onChange={(e) => update({ uiLanguage: e.target.value as Settings["uiLanguage"] })}
          >
            {UI_LANGUAGES.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.value === "system" ? t("settings.followSystem") : lang.label}
              </option>
            ))}
          </select>
        </Row>
        <Row
          label={t("settings.theme")}
          hint={t(
            s.theme === "light"
              ? "settings.themeHintLight"
              : s.theme === "dark"
                ? "settings.themeHintDark"
                : "settings.themeHintSystem",
          )}
        >
          <select
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.theme}
            onChange={(e) => update({ theme: e.target.value as Settings["theme"] })}
          >
            <option value="system">{t("settings.followSystem")}</option>
            <option value="light">{t("settings.themeLight")}</option>
            <option value="dark">{t("settings.themeDark")}</option>
          </select>
        </Row>
        <Row label={t("settings.panelPosition")} hint={t("settings.panelPositionHint")}>
          <select
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-sm"
            value={s.panelPosition}
            onChange={(e) => update({ panelPosition: e.target.value as Settings["panelPosition"] })}
          >
            <option value="auto">{t("settings.panelPositionAuto")}</option>
            <option value="bottom">{t("settings.panelPositionBottom")}</option>
            <option value="top">{t("settings.panelPositionTop")}</option>
          </select>
        </Row>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="font-medium">{t("settings.backupSection")}</div>
        <Row label={t("settings.exportConfig")} hint={t("settings.exportConfigHint")}>
          <button
            className="whitespace-nowrap rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50"
            onClick={() => transferConfig(api.exportConfig, "settings.configExported")}
          >
            {t("settings.exportConfigBtn")}
          </button>
        </Row>
        <Row label={t("settings.importConfig")} hint={t("settings.importConfigHint")}>
          <button
            className="whitespace-nowrap rounded-xl border border-slate-200 px-4 py-2 text-sm text-slate-500 hover:bg-slate-50"
            onClick={() => transferConfig(api.importConfig, "settings.configImported")}
          >
            {t("settings.importConfigBtn")}
          </button>
        </Row>
        {backupMsg && (
          <div className={`mt-2 rounded-xl px-4 py-2 text-xs ${backupMsg.error ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`}>
            {t(backupMsg.key, backupMsg.params)}
            {backupMsg.ignored ? t("settings.configIgnored", { count: backupMsg.ignored }) : ""}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="font-medium">{t("settings.resetSection")}</div>
        <Row label={t("settings.resetSettings")} hint={t("settings.resetSettingsHint")}>
          <button
            className={`whitespace-nowrap rounded-xl border px-4 py-2 text-sm ${
              confirmReset === "settings"
                ? "border-red-200 bg-red-50 font-medium text-red-500 hover:bg-red-100"
                : "border-slate-200 text-slate-500 hover:bg-slate-50"
            }`}
            onClick={() => reset.press("settings", () => void api.resetSettings())}
          >
            {/* 始终按更长的确认文案占位，超时回弹时按钮不横向跳动 */}
            <span className="relative inline-block">
              <span className="invisible">{t("settings.resetSettingsConfirm")}</span>
              <span className="absolute inset-0 text-center">
                {confirmReset === "settings" ? t("settings.resetSettingsConfirm") : t("settings.resetSettingsBtn")}
              </span>
            </span>
          </button>
        </Row>
        <Row label={t("settings.factoryReset")} hint={t("settings.factoryResetHint")}>
          <button
            className={`whitespace-nowrap rounded-xl border px-4 py-2 text-sm ${
              confirmReset === "all"
                ? "border-red-300 bg-red-500 font-medium text-white hover:bg-red-600"
                : "border-red-200 text-red-500 hover:bg-red-50"
            }`}
            onClick={() => reset.press("all", () => void api.factoryReset())}
          >
            <span className="relative inline-block">
              <span className="invisible">{t("settings.factoryResetConfirm")}</span>
              <span className="absolute inset-0 text-center">
                {confirmReset === "all" ? t("settings.factoryResetConfirm") : t("settings.factoryResetBtn")}
              </span>
            </span>
          </button>
        </Row>
      </section>
    </>
  );
}

export { GeneralTab };
