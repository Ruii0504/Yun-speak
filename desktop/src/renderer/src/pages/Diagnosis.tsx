import { getT, type Translator } from "../i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { ArrowLeft, AudioLines, RefreshCw } from "lucide-react";
import type { Settings } from "../../../shared/types";
import { DICTATION_TIMING_LIMIT, dictationTotalMs, recentDictationTimings, summarizeDictationTimings, type DictationTimingRecord } from "../../../shared/dictation-timing";
import { DictationTimingRefresh, formatDictationMs } from "../lib/dictationTiming";
import { DIAGNOSIS_LIMITS, DIAGNOSIS_PROCESSING, type DiagnosisPhoneStage, type DiagnosisProcessing, type DiagnosisRecognitionVariant, type DiagnosisRecord, type DiagnosisSummary, type DiagnosisTranscript } from "../../../shared/recognition-diagnostics";
import { DIAGNOSIS_WAV_MAX_BYTES, DiagnosisPlayback, type DiagnosisWavClip } from "../lib/diagnosisPlayback";
import { diagnosisApi, diagnosisHistory, diagnosisPhoneApi } from "../lib/diagnosisApi";
import { diagnosisTrackCopy } from "../lib/diagnosisCopy";
import { DiagnosisPhonePanel, stageLabel, type DiagnosisReference } from "./DiagnosisPhonePanel";
import { recognitionProviders, recognitionCredentialError, localizedRecognitionError } from "../lib/recognitionConfig";
import { useConfirm } from "../lib/useConfirm";
import "./settings/settings-prototype.css";
import "./settings/ModelPreferencesSection.css";
import "./diagnosis.css";

// Diagnosis stays mounted across page and language changes. Keep the facts behind
// a notice (including the captured processing profile), not the translated copy.
type DiagnosisNotice =
  | Extract<Parameters<Translator>[0], `diagnosis.legacy.${string}`>
  | { message: "diagnosis.export.saved" | "diagnosis.export.changed"; path: string }
  | { processing: DiagnosisRecognitionVariant; captured: DiagnosisRecord["settings"] };

function noticeText(t: Translator, notice: DiagnosisNotice): string {
  if (typeof notice === "string") return t(notice);
  if ("message" in notice) return t(notice.message, { path: notice.path });
  return diagnosisTrackCopy(t, notice.processing, notice.captured).complete;
}

function recordLabel(record: Pick<DiagnosisSummary, "source" | "durationMs" | "createdAt">, t: Translator): string {
  const date = new Date(record.createdAt);
  return (Number.isNaN(date.getTime()) ? record.createdAt : date.toLocaleString(t("voice.locale"))) + t("diagnosis.legacy.separator") + (record.source === "phone" ? t("diagnosis.legacy.phone") : t("diagnosis.legacy.desktop")) + t("diagnosis.legacy.separator") + (record.durationMs / 1000).toFixed(1) + t("diagnosis.legacy.secondsSuffix");
}

function safeRecord(t: Translator, record: DiagnosisRecord, ...snapshots: Settings[]): DiagnosisRecord {
  const transcripts = { ...record.transcripts };
  for (const processing of DIAGNOSIS_PROCESSING) {
    const transcript = transcripts[processing];
    if (transcript?.error) transcripts[processing] = { ...transcript, error: localizedRecognitionError(t, transcript.error, ...snapshots) };
  }
  const profile = record.phone?.profileTranscript;
  if (record.phone && profile?.error) {
    return { ...record, transcripts, phone: { ...record.phone, profileTranscript: { ...profile, error: localizedRecognitionError(t, profile.error, ...snapshots) } } };
  }
  return { ...record, transcripts };
}

function TranscriptResult({ result, settings, t }: { t: Translator; result?: DiagnosisTranscript; settings: Settings }) {
  return <div className="qs-diagnosis-transcript" aria-live="polite">
    {result ? <>
      <p className="qs-diagnosis-copy">{t("diagnosis.legacy.transcriptPrefix")}{result.provider}{t("diagnosis.legacy.separator")}{result.model || t("diagnosis.legacy.defaultModel")}{t("diagnosis.legacy.separator")}{(result.elapsedMs / 1000).toFixed(2)}{t("diagnosis.legacy.secondsSuffix")}</p>
      {result.error ? <p className="qs-settings-error" role="alert">{localizedRecognitionError(t, result.error, settings)}</p> : <p className="qs-diagnosis-text">{result.text || t("diagnosis.legacy.emptyTranscript")}</p>}
      {result.comparison && <p className="qs-diagnosis-copy">{t("diagnosis.legacy.comparisonPrefix")}{result.comparison.exactMatch ? t("diagnosis.legacy.exactMatch") : result.comparison.cer === null ? t("diagnosis.legacy.enterExpected") : t("diagnosis.legacy.cerPrefix") + (result.comparison.cer * 100).toFixed(1) + "%"}{t("diagnosis.legacy.comparisonMethod")}</p>}
    </> : <p className="qs-diagnosis-copy">{t("diagnosis.legacy.noTranscript")}</p>}
  </div>;
}

export function DictationTimings({ records, loaded, error, t = getT("zh-CN", "zh-CN") }: { records: DictationTimingRecord[]; loaded: boolean; error: string; t?: Translator }) {
  const groups = summarizeDictationTimings(records);
  return <section className="qs-settings-section" aria-labelledby="dictation-timing-heading">
    <h2 id="dictation-timing-heading" className="qs-settings-section-heading">{t("diagnosis.legacy.timingTitle")}</h2>
    <p className="qs-diagnosis-copy">{t("diagnosis.legacy.timingReadPrefix")}{DICTATION_TIMING_LIMIT}{t("diagnosis.legacy.timingReadSuffix")}</p>
    <p className="qs-diagnosis-copy">{t("diagnosis.legacy.timingTotalHelp")}</p>
    <p className="qs-diagnosis-copy">{t("diagnosis.legacy.timingStatisticsHelp")}</p>
    {error && <p className="qs-settings-error" role="status">{error}</p>}
    {!records.length && <p className="qs-diagnosis-copy">{loaded ? t("diagnosis.legacy.noTiming") : t("diagnosis.legacy.timingNotLoaded")}</p>}
    {records.length > 0 && <>
      {groups.length ? <div className="qs-diagnosis-timing-scroll" role="region" aria-label={t("diagnosis.legacy.timingRegion")} tabIndex={0}>
        <table className="qs-diagnosis-timing-table">
          <caption className="qs-diagnosis-copy">{t("diagnosis.legacy.recentPrefix")}{records.length}{t("diagnosis.legacy.timingCaptionSuffix")}</caption>
          <thead><tr><th scope="col">{t("diagnosis.legacy.sourceVolume")}</th><th scope="col">{t("diagnosis.legacy.providerMode")}</th><th scope="col">{t("diagnosis.legacy.timingCounts")}</th><th scope="col">{t("diagnosis.legacy.timingP50")}</th><th scope="col">{t("diagnosis.legacy.timingP95")}</th></tr></thead>
          <tbody>{groups.map(group => <tr key={group.key}>
            <th scope="row">{group.source === "phone" ? t("diagnosis.legacy.phone") : t("diagnosis.legacy.desktop")}{t("diagnosis.legacy.separator")}{group.quietMode ? t("diagnosis.legacy.quiet") : t("diagnosis.legacy.normal")}</th>
            <td>{group.provider}{t("diagnosis.legacy.separator")}{group.mode === "streaming" ? t("diagnosis.legacy.streaming") : t("diagnosis.legacy.buffered")}</td>
            <td>{group.count} / {group.totalCount}{group.totalCount < 20 && t("diagnosis.legacy.smallSample")}</td>
            <td>{formatDictationMs(group.p50Ms, t)}</td><td>{formatDictationMs(group.p95Ms, t)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="qs-diagnosis-copy">{t("diagnosis.legacy.noSuccessfulTiming")}</p>}
      <h3 className="qs-diagnosis-timing-subheading">{t("diagnosis.legacy.recentPrefix")}{Math.min(5, records.length)}{t("diagnosis.legacy.segmentsSuffix")}</h3>
      {records.slice(0, 5).map((record, index) => {
        const timing = record.timing;
        const outcome = record.failed || timing.outcome === "error" ? t("diagnosis.legacy.failed") : timing.outcome === "empty" ? t("diagnosis.legacy.empty") : t("diagnosis.legacy.success");
        const stages: Array<[string, number | undefined]> = [
          [t("diagnosis.legacy.phoneDrain"), timing.phoneDrainMs], [t("diagnosis.legacy.phoneDelivery"), timing.phoneDeliveryMs],
          [t("diagnosis.legacy.phoneStopToDesktop"), timing.phoneStopToDesktopMs],
          [t("diagnosis.legacy.captureDrain"), timing.captureDrainMs], [t("diagnosis.legacy.recognitionFinish"), timing.recognitionMs],
          [t("diagnosis.legacy.queuedAudio"), timing.queuedAudioMs], [t("diagnosis.legacy.audioTail"), timing.audioTailMs],
          [t("diagnosis.legacy.finalResponse"), timing.finalResponseMs], [t("diagnosis.legacy.polish"), timing.polishMs], [t("diagnosis.legacy.insert"), timing.insertMs],
          [t("diagnosis.legacy.totalAfterStop"), timing.totalAfterStopMs], [timing.source === "phone" ? t("diagnosis.legacy.phoneTotal") : t("diagnosis.legacy.observedTotal"), dictationTotalMs(timing)],
        ];
        return <details className="qs-diagnosis-timing-record" key={record.id} open={index === 0}>
          <summary>{new Date(record.at).toLocaleString(t("voice.locale"))}{t("diagnosis.legacy.separator")}{timing.source === "phone" ? t("diagnosis.legacy.phone") : timing.source === "retry" ? t("diagnosis.legacy.retryExcluded") : t("diagnosis.legacy.desktop")}{t("diagnosis.legacy.separator")}{timing.quietMode ? t("diagnosis.legacy.quiet") : t("diagnosis.legacy.normal")}{t("diagnosis.legacy.separator")}{timing.provider} / {timing.mode === "streaming" ? t("diagnosis.legacy.streaming") : t("diagnosis.legacy.buffered")}{t("diagnosis.legacy.separator")}{outcome}{t("diagnosis.legacy.observedTotalInSummary")}{formatDictationMs(dictationTotalMs(timing), t)}</summary>
          <p className="qs-diagnosis-copy">{t("diagnosis.legacy.processingPrefix")}{timing.processing || t("diagnosis.legacy.notRecorded")}</p>
          <dl className="qs-diagnosis-levels qs-diagnosis-timing-segments">{stages.map(([label, ms]) => <div key={label}><dt>{label}</dt><dd>{formatDictationMs(ms, t)}</dd></div>)}</dl>
        </details>;
      })}
    </>}
  </section>;
}

export function Diagnosis({ systemLocale, active, recording, settingsSaving = false, settings, goHome, goSettings, onBusyChange, onCaptureStatus }: {
  systemLocale?: string;
  active: boolean;
  recording: boolean;
  settingsSaving?: boolean;
  settings: Settings;
  goHome: () => void;
  goSettings: () => void;
  onBusyChange: (busy: boolean) => void;
  onCaptureStatus: (capture: { armed: boolean; source?: string } | null) => void;
}) {
  const t = useMemo(() => getT(settings.uiLanguage, systemLocale ?? (typeof navigator === "undefined" ? "zh-CN" : navigator.language)), [settings.uiLanguage, systemLocale]);
  const [capture, setCapture] = useState<{ armed: boolean; source?: string } | null>(null);
  const [records, setRecords] = useState<DiagnosisSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [timingRecords, setTimingRecords] = useState<DictationTimingRecord[]>([]);
  const [timingLoaded, setTimingLoaded] = useState(false);
  const [timingError, setTimingError] = useState("");
  const timingRefresh = useRef(new DictationTimingRefresh());
  const [record, setRecord] = useState<DiagnosisRecord | null>(null);
  const [expected, setExpected] = useState("");
  const [audio, setAudio] = useState<Partial<Record<DiagnosisProcessing, string>>>({});
  const [rawPhoneAudio, setRawPhoneAudio] = useState(false);
  const [phoneDiagnosisReady, setPhoneDiagnosisReady] = useState(false);
  const [stageAudio, setStageAudio] = useState<Partial<Record<DiagnosisPhoneStage, DiagnosisWavClip>>>({});
  const [reference, setReference] = useState<DiagnosisReference | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<DiagnosisNotice | null>(null);
  const [exportDirectory, setExportDirectory] = useState("");
  const pending = useRef(false);
  const polling = useRef(false);
  const mounted = useRef(true);
  const current = useRef({ active, recording, settingsSaving, settings, record });
  current.current = { active, recording, settingsSaving, settings, record };
  const captureRef = useRef(capture);
  captureRef.current = capture;
  const audioContainer = useRef<HTMLDivElement>(null);
  const playback = useRef(new DiagnosisPlayback());
  const deletion = useConfirm<string>();
  const blocked = recording || settingsSaving || Boolean(capture?.source) || Boolean(busy);
  const credentialError = recognitionCredentialError(settings, t);
  const currentModel = recognitionProviders(t).find(provider => provider.value === settings.asrProvider)?.label ?? settings.asrProvider;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; onBusyChange(false); }; }, [onBusyChange]);
  useEffect(() => { onCaptureStatus(capture); }, [capture, onCaptureStatus]);
  const releaseAudio = useCallback(() => {
    playback.current.release(audioContainer.current?.querySelectorAll("audio") ?? []);
    setAudio({});
    setStageAudio({});
  }, []);
  useLayoutEffect(() => {
    if (!active || recording || capture?.source) releaseAudio();
    if (!active) { setReference(null); setRawPhoneAudio(false); }
  }, [active, recording, capture?.source, releaseAudio]);
  // Layout cleanup still has access to the mounted media elements.
  useLayoutEffect(() => () => { playback.current.release(audioContainer.current?.querySelectorAll("audio") ?? []); }, []);

  const reportError = useCallback((cause: unknown, ...snapshots: Settings[]) => {
    if (mounted.current) setError(localizedRecognitionError(t, cause instanceof Error ? cause.message : t("diagnosis.legacy.operationFailed"), ...snapshots, current.current.settings));
  }, [t]);

  const refreshTimings = useCallback(async () => {
    const available = () => mounted.current && current.current.active && !current.current.recording
      && Boolean(captureRef.current) && !captureRef.current?.armed && !captureRef.current?.source
      && !pending.current && !polling.current
      && !Array.from(audioContainer.current?.querySelectorAll("audio") ?? []).some(player => !player.paused && !player.ended);
    try {
      const history = await timingRefresh.current.read(() => diagnosisHistory(t), available);
      if (history !== undefined) {
        setTimingRecords(recentDictationTimings(history)); setTimingLoaded(true); setTimingError("");
      }
    } catch { if (available()) setTimingError(t("diagnosis.legacy.timingReadFailed")); }
  }, [t]);

  useLayoutEffect(() => { timingRefresh.current.invalidate(); }, [active, recording, capture?.armed, capture?.source, busy]);
  useLayoutEffect(() => () => { timingRefresh.current.invalidate(); }, []);
  useEffect(() => {
    if (!active || recording || !capture || capture.armed || capture.source || busy) return;
    void refreshTimings();
    const timer = window.setInterval(() => { void refreshTimings(); }, 5000);
    return () => window.clearInterval(timer);
  }, [active, recording, capture?.armed, capture?.source, Boolean(capture), busy, refreshTimings]);

  const refresh = useCallback(async (silent = false) => {
    if (polling.current || pending.current) return;
    timingRefresh.current.invalidate();
    polling.current = true;
    if (mounted.current) { setBusy("refresh"); if (!silent) setError(""); }
    try {
      const api = diagnosisApi(t);
      const status = await api.diagnosisStatus();
      if (!mounted.current) return;
      const finished = Boolean(captureRef.current?.armed || captureRef.current?.source) && !status.armed && !status.source;
      captureRef.current = status;
      setCapture(status);
      setPhoneDiagnosisReady(Boolean(diagnosisPhoneApi(t)));
      if (api.diagnosisExportDir) {
        const directory = await api.diagnosisExportDir();
        if (mounted.current) setExportDirectory(directory);
      }
      const list = await api.diagnosisList();
      if (!mounted.current) return;
      setRecords(list);
      setLoaded(true);
      if (current.current.record && !list.some(summary => summary.id === current.current.record?.id)) {
        releaseAudio(); setRecord(null); setExpected("");
        setNotice("diagnosis.legacy.recordExpired");
      }
      if (finished) setNotice(list.length ? "diagnosis.legacy.captureFinished" : "diagnosis.legacy.captureNotFound");
    } catch (cause) { reportError(cause); }
    finally { polling.current = false; if (mounted.current) setBusy(""); }
  }, [reportError, releaseAudio, t]);

  // Status belongs to the main process. This component stays mounted across page changes.
  useEffect(() => { void refresh(true); }, [refresh]);
  useEffect(() => { if (active) void refresh(); }, [active, refresh]);
  useEffect(() => {
    if (!capture?.armed && !capture?.source) return;
    const timer = window.setInterval(() => { void refresh(true); }, 1200);
    return () => window.clearInterval(timer);
  }, [capture?.armed, capture?.source, refresh]);
  useEffect(() => { if (!recording && active) void refresh(true); }, [recording, active, refresh]);

  async function run(label: string, action: () => Promise<void>, allowRecording = false) {
    if (pending.current || polling.current || current.current.settingsSaving || (!allowRecording && (current.current.recording || captureRef.current?.source))) return;
    timingRefresh.current.invalidate();
    pending.current = true;
    setBusy(label);
    setError("");
    setNotice(null);
    onBusyChange(true);
    const requestSettings = current.current.settings;
    try { await action(); }
    catch (cause) { reportError(cause, requestSettings); }
    finally { pending.current = false; if (mounted.current) setBusy(""); onBusyChange(false); }
  }

  async function updateRecord(next: DiagnosisRecord, snapshot: Settings) {
    if (!mounted.current) return;
    setRecord(safeRecord(t, next, snapshot, current.current.settings));
    setRecords(list => list.map(summary => summary.id === next.id ? next : summary));
  }

  function selectRecord(id: string) {
    if (record?.id === id) return;
    if (record && expected !== record.expectedText) { setError(t("diagnosis.legacy.expectedUnsaved")); return; }
    deletion.disarm();
    const snapshot = current.current.settings;
    void run("select", async () => {
      const next = await diagnosisApi(t).diagnosisGet(id);
      if (!mounted.current) return;
      releaseAudio(); setRecord(safeRecord(t, next, snapshot, current.current.settings)); setExpected(next.expectedText);
    });
  }

  function arm() {
    const rawOptIn = phoneDiagnosisReady && rawPhoneAudio;
    void run("arm", async () => {
      const status = await diagnosisApi(t).diagnosisArm(rawOptIn);
      if (!mounted.current) return;
      if (status.armed) setRawPhoneAudio(false);
      captureRef.current = status; setCapture(status);
      setNotice(status.armed ? "diagnosis.legacy.captureArmed" : "diagnosis.legacy.armFailed");
    });
  }
  function disarm() {
    void run("disarm", async () => {
      const status = await diagnosisApi(t).diagnosisDisarm();
      if (!mounted.current) return;
      captureRef.current = status; setCapture(status);
      setNotice(status.armed ? "diagnosis.legacy.stillArmed" : "diagnosis.legacy.disarmed");
    });
  }
  function listen(processing: DiagnosisProcessing) {
    if (!record) return;
    const id = record.id;
    void run("audio-" + processing, async () => {
      const url = await playback.current.read(() => diagnosisApi(t).diagnosisAudio(id, processing), () =>
        mounted.current && current.current.active && !current.current.recording && !captureRef.current?.source && current.current.record?.id === id, t);
      if (url) setAudio(value => ({ ...value, [processing]: url }));
    });
  }
  function canRead(id: string) {
    return mounted.current && current.current.active && !current.current.recording
      && !captureRef.current?.source && current.current.record?.id === id;
  }
  function loadStages(stages: DiagnosisPhoneStage[]) {
    if (!record?.phone || !stages.length) return;
    const { id } = record;
    void run("stages", async () => {
      const api = diagnosisPhoneApi(t);
      if (!api) throw new Error(t("diagnosis.legacy.stagesUnavailable"));
      const failures: string[] = [];
      for (const stage of stages) {
        try {
          const clip = await playback.current.readWav(() => api.diagnosisStageAudio(id, stage), () => canRead(id), t);
          if (clip) setStageAudio(value => ({ ...value, [stage]: clip }));
        } catch { failures.push(stageLabel(stage, t)); }
      }
      if (failures.length && canRead(id)) throw new Error(t("diagnosis.legacy.stagesFailedPrefix") + failures.join(t("diagnosis.legacy.listSeparator")) + t("diagnosis.legacy.stagesFailedSuffix"));
    });
  }
  function importReference(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !record) return;
    if (file.size > DIAGNOSIS_WAV_MAX_BYTES) { setError(t("diagnosis.legacy.referenceTooLarge")); return; }
    const { id } = record;
    void run("reference", async () => {
      const clip = await playback.current.readWav(() => file.arrayBuffer(), () => canRead(id), t);
      if (clip) { setReference({ name: file.name, clip }); setNotice("diagnosis.legacy.referenceImported"); }
    });
  }
  function exportRecord() {
    if (!record) return;
    const { id } = record;
    void run("export", async () => {
      const api = diagnosisPhoneApi(t);
      if (!api) throw new Error(t("diagnosis.legacy.exportUnavailable"));
      const exported = await api.diagnosisExport(id);
      if (exported && mounted.current && current.current.active) setNotice({ message: "diagnosis.export.saved", path: String(exported) });
    });
  }
  function pickExportDirectory() {
    void run("pick-export", async () => {
      const pick = diagnosisApi(t).diagnosisPickExportDir;
      if (!pick) throw new Error(t("diagnosis.legacy.exportUnavailable"));
      const directory = await pick();
      if (directory && mounted.current && current.current.active) {
        setExportDirectory(directory);
        setNotice({ message: "diagnosis.export.changed", path: directory });
      }
    });
  }
  function onPlay(event: SyntheticEvent<HTMLAudioElement>) {
    const player = event.currentTarget;
    if (!current.current.active || current.current.recording || captureRef.current?.source || pending.current || polling.current) { player.pause(); return; }
    timingRefresh.current.invalidate();
    audioContainer.current?.querySelectorAll("audio").forEach(other => { if (other !== player) other.pause(); });
  }
  function onPlaybackError() {
    if (current.current.active && !current.current.recording && !captureRef.current?.source) setError(t("diagnosis.legacy.playbackFailed"));
  }
  function recognize(processing: DiagnosisRecognitionVariant) {
    if (!record || credentialError || captureRef.current?.armed) return;
    const id = record.id;
    audioContainer.current?.querySelectorAll("audio").forEach(player => player.pause());
    const snapshot = current.current.settings;
    void run("recognize-" + processing, async () => {
      // A new explicit ASR test can replace stage5 even when the model returns an error.
      setStageAudio(({ stage5: _previousInput, ...stages }) => stages);
      const next = await diagnosisApi(t).diagnosisRecognize(id, processing);
      await updateRecord(next, snapshot);
      const transcript = processing === "post-quiet" ? next.phone?.profileTranscript : next.transcripts[processing];
      if (transcript?.error) throw new Error(transcript.error);
      if (!transcript) throw new Error(t("diagnosis.legacy.recognitionMissing"));
      if (mounted.current) setNotice({ processing, captured: next.settings });
    });
  }
  function saveExpected() {
    if (!record) return;
    const id = record.id;
    const text = expected;
    const snapshot = current.current.settings;
    void run("expected", async () => {
      const next = await diagnosisApi(t).diagnosisExpected(id, text);
      await updateRecord(next, snapshot);
      if (mounted.current) { setExpected(next.expectedText); setNotice("diagnosis.legacy.expectedSaved"); }
    });
  }
  function deleteRecord() {
    if (!record) return;
    const id = record.id;
    deletion.press(id, () => { void run("delete", async () => {
      await diagnosisApi(t).diagnosisDelete(id);
      if (!mounted.current) return;
      setRecords(list => list.filter(summary => summary.id !== id));
      releaseAudio(); setRecord(null); setExpected(""); setNotice("diagnosis.legacy.recordDeleted");
    }); });
  }

  return <div className="qs-settings-page qs-diagnosis">
    <div className="qs-page-bar qs-diagnosis-heading"><h1>{t("diagnosis.legacy.pageTitle")}</h1><button type="button" className="qs-settings-button" onClick={goHome}><ArrowLeft size={15} aria-hidden="true" />{t("diagnosis.legacy.backHome")}</button></div>
    <div className="qs-settings-sections">
      <section className="qs-settings-section" aria-labelledby="diagnosis-capture-heading">
        <h2 id="diagnosis-capture-heading" className="qs-settings-section-heading"><AudioLines size={20} aria-hidden="true" />{t("diagnosis.legacy.captureTitle")}</h2>
        <p className="qs-diagnosis-copy">{t("diagnosis.legacy.captureHelp")}</p>
        <p className="qs-diagnosis-copy">{t("diagnosis.legacy.capturePrivacy")}</p>
        <p className="qs-diagnosis-copy">{t("diagnosis.legacy.retentionPrefix")}{DIAGNOSIS_LIMITS.maxRecords}{t("diagnosis.legacy.retentionSuffix", { size: DIAGNOSIS_LIMITS.maxTotalBytes / 1024 / 1024 })}</p>
        <label className="qs-diagnosis-opt-in"><input type="checkbox" checked={rawPhoneAudio} onChange={event => setRawPhoneAudio(event.currentTarget.checked)} disabled={blocked || !phoneDiagnosisReady || capture?.armed} aria-describedby="diagnosis-raw-notice" />{t("diagnosis.legacy.rawOptIn")}</label>
        <p className="qs-diagnosis-copy" id="diagnosis-raw-notice">{t("diagnosis.legacy.rawPrivacyPrefix")}{DIAGNOSIS_LIMITS.maxPhoneRawSeconds}{t("diagnosis.legacy.rawPrivacySuffix")}</p>
        <p className="qs-diagnosis-state" role="status">{capture?.source ? t("diagnosis.legacy.capturingPrefix") + (capture.source === "phone" ? t("diagnosis.legacy.phone") : t("diagnosis.legacy.desktop")) + t("diagnosis.legacy.capturingSuffix") : capture?.armed ? t("diagnosis.legacy.captureWaiting") : capture ? t("diagnosis.legacy.captureIdle") : t("diagnosis.legacy.refreshStatusPrompt")}</p>
        {recording && <p className="qs-diagnosis-copy" role="status">{t("diagnosis.legacy.recordingStatus")}</p>}
        <div className="qs-diagnosis-actions">
          <button type="button" className="qs-settings-button qs-settings-button--primary" onClick={arm} disabled={blocked || !capture || capture.armed}>{busy === "arm" ? t("diagnosis.legacy.preparing") : t("diagnosis.legacy.captureTitle")}</button>
          <button type="button" className="qs-settings-button" onClick={disarm} disabled={blocked || !capture?.armed}>{busy === "disarm" ? t("diagnosis.legacy.cancelling") : t("diagnosis.legacy.cancelWait")}</button>
          <button type="button" className="qs-settings-button" onClick={() => void refresh()} disabled={Boolean(busy)}><RefreshCw size={15} aria-hidden="true" />{busy === "refresh" ? t("diagnosis.legacy.refreshing") : t("diagnosis.legacy.refreshList")}</button>
        </div>
      </section>
      <div aria-live="polite" aria-atomic="true">{busy === "refresh" && <p className="qs-diagnosis-copy" role="status">{t("diagnosis.legacy.refreshingStatus")}</p>}{busy === "select" && <p className="qs-diagnosis-copy" role="status">{t("diagnosis.legacy.selectingStatus")}</p>}{error && <p className="qs-settings-error" role="alert">{error}</p>}{notice && <p className="qs-diagnosis-copy">{noticeText(t, notice)}</p>}</div>
      <section className="qs-settings-section" aria-labelledby="diagnosis-records-heading">
        <h2 id="diagnosis-records-heading" className="qs-settings-section-heading">{t("diagnosis.legacy.recordsTitle")}</h2>
        {!records.length && <p className="qs-diagnosis-copy">{loaded ? t("diagnosis.legacy.recordsEmpty") : t("diagnosis.legacy.recordsNotLoaded")}</p>}
        {records.length > 0 && <div className="qs-diagnosis-list" aria-label={t("diagnosis.legacy.recordsRegion")}>{records.map(summary => <button type="button" className="qs-settings-button qs-diagnosis-record" aria-pressed={record?.id === summary.id} key={summary.id} onClick={() => selectRecord(summary.id)} disabled={blocked}>{recordLabel(summary, t)}</button>)}</div>}
        {records.length > 0 && !record && <p className="qs-diagnosis-copy">{t("diagnosis.legacy.selectRecordHint")}</p>}
      </section>
      <DictationTimings records={timingRecords} loaded={timingLoaded} error={timingError} t={t} />
      {record && <>
        <section className="qs-settings-section" aria-labelledby="diagnosis-audio-heading" ref={audioContainer}>
          <h2 id="diagnosis-audio-heading" className="qs-settings-section-heading">{t("diagnosis.legacy.playbackTitle")}</h2>
          <p className="qs-diagnosis-copy">{recordLabel(record, t)}</p>
          {phoneDiagnosisReady && <>
            <p className="qs-diagnosis-copy">{t("diagnosis.export.directory", { path: exportDirectory })}</p>
            <div className="qs-diagnosis-actions"><button type="button" className="qs-settings-button" onClick={exportRecord} disabled={blocked}>{busy === "export" ? t("diagnosis.legacy.exporting") : t("diagnosis.export.fixed")}</button>
              <button type="button" className="qs-settings-button" onClick={pickExportDirectory} disabled={blocked}>{t("diagnosis.export.change")}</button></div>
          </>}
          {record.source === "phone" && <DiagnosisPhonePanel t={t} key={record.id} record={record} stageAudio={stageAudio} reference={reference}
            blocked={blocked} showPlayers={active && !recording && !capture?.source} canLoad={phoneDiagnosisReady} busy={busy}
            onLoad={loadStages} onImport={importReference} onClear={() => setReference(null)} onPlay={onPlay} onPlaybackError={onPlaybackError} />}
          <p className="qs-diagnosis-copy">
            {record.settings.processing === "adaptive" ? t("diagnosis.adaptiveProcessing") : <>{t("diagnosis.legacy.captureSettingsPrefix")}{record.settings.quietMode ? t("diagnosis.legacy.enabled") : t("diagnosis.legacy.disabled")}{t("diagnosis.legacy.echoCancellationPrefix")}{record.settings.echoCancellation ? t("diagnosis.legacy.enabled") : t("diagnosis.legacy.disabled")}{t("diagnosis.legacy.captureProcessingPrefix")}{record.settings.processing}</>}
            {t("diagnosis.legacy.captureProviderPrefix")}{record.settings.provider}{t("diagnosis.legacy.captureModelPrefix")}{record.settings.model || t("diagnosis.legacy.defaultValue")}</p>
          <p className="qs-diagnosis-copy">{t("diagnosis.legacy.currentProviderPrefix")}{currentModel}{settings.asrProvider === "openai" ? t("diagnosis.legacy.separator") + settings.asrModel : ""}{t("diagnosis.legacy.recognitionHelp")}</p>
          {capture?.armed && <p className="qs-diagnosis-copy" role="status">{t("diagnosis.legacy.armedRecognitionLocked")}</p>}
          {credentialError && <p className="qs-settings-error" role="status">{credentialError} <button type="button" className="qs-settings-button" onClick={goSettings}>{t("diagnosis.legacy.configureProvider")}</button></p>}
          {record.phone?.stages.stage4 && <article className="qs-diagnosis-variant" aria-labelledby="diagnosis-post-quiet">
            <h3 id="diagnosis-post-quiet">{t(record.settings.processing === "adaptive" ? "diagnosis.adaptivePlayback" : "diagnosis.legacy.profileTitle")}</h3>
            <p className="qs-diagnosis-copy">{t(record.settings.processing === "adaptive" ? "diagnosis.adaptivePlaybackHelp" : "diagnosis.legacy.profileHelp")}</p>
            <div className="qs-diagnosis-actions"><button type="button" className="qs-settings-button" disabled={blocked || Boolean(credentialError) || capture?.armed} onClick={() => recognize("post-quiet")} aria-describedby="diagnosis-upload-notice">{busy === "recognize-post-quiet" ? t("diagnosis.legacy.recognizing") : t("diagnosis.legacy.recognizeProfile")}</button></div>
            <TranscriptResult t={t} result={record.phone.profileTranscript} settings={settings} />
          </article>}
          {DIAGNOSIS_PROCESSING.map(processing => {
            const levels = record.levels[processing];
            if (!levels) return null; // Older/phone records do not have the desktop replica.
            const transcript = record.transcripts[processing];
            const copy = diagnosisTrackCopy(t, processing, record.settings);
            return <article key={record.id + processing} className="qs-diagnosis-variant" aria-labelledby={"diagnosis-" + processing}>
              <h3 id={"diagnosis-" + processing}>{copy.title}</h3>
              <dl className="qs-diagnosis-levels"><div><dt>{t("diagnosis.legacy.peak")}</dt><dd>{levels.peak.toFixed(4)}</dd></div><div><dt>{t("diagnosis.legacy.rms")}</dt><dd>{levels.rms.toFixed(4)}</dd></div><div><dt>{copy.gainLabel}</dt><dd>{levels.gainDb.toFixed(1)} dB</dd></div><div><dt>{t("diagnosis.legacy.clipped")}</dt><dd>{levels.clippedSamples}</dd></div></dl>
              <div className="qs-diagnosis-actions">
                <button type="button" className="qs-settings-button" disabled={blocked} onClick={() => listen(processing)}>{busy === "audio-" + processing ? copy.loading : copy.listen}</button>
                <button type="button" className="qs-settings-button" disabled={blocked || Boolean(credentialError) || capture?.armed} onClick={() => recognize(processing)} aria-describedby="diagnosis-upload-notice">{busy === "recognize-" + processing ? copy.recognizing : copy.recognize}</button>
              </div>
              {audio[processing] && <audio controls preload="none" src={audio[processing]} aria-label={copy.playback} onPlay={onPlay} onError={onPlaybackError} />}
              <TranscriptResult t={t} result={transcript} settings={settings} />
            </article>;
          })}
          <p id="diagnosis-upload-notice" className="qs-diagnosis-copy">{t("diagnosis.legacy.uploadNotice")}</p>
        </section>
        <section className="qs-settings-section" aria-labelledby="diagnosis-expected-heading">
          <h2 id="diagnosis-expected-heading" className="qs-settings-section-heading">{t("diagnosis.legacy.expectedTitle")}</h2>
          <label className="qs-settings-label" htmlFor="diagnosis-expected">{t("diagnosis.legacy.expectedLabel")}</label>
          <textarea id="diagnosis-expected" className="qs-settings-input qs-diagnosis-expected" value={expected} disabled={blocked} maxLength={DIAGNOSIS_LIMITS.maxTextCharacters} onChange={event => setExpected(event.target.value)} placeholder={t("diagnosis.legacy.expectedPlaceholder")} />
          <p className="qs-diagnosis-copy">{expected.length} / {DIAGNOSIS_LIMITS.maxTextCharacters}{t("diagnosis.legacy.expectedCountSuffix")}</p>
          <div className="qs-diagnosis-actions"><button type="button" className="qs-settings-button" onClick={saveExpected} disabled={blocked || expected === record.expectedText}>{busy === "expected" ? t("diagnosis.legacy.saving") : t("diagnosis.legacy.saveExpected")}</button><button type="button" className="qs-settings-button" onClick={() => setExpected(record.expectedText)} disabled={blocked || expected === record.expectedText}>{t("diagnosis.legacy.discardExpected")}</button><button type="button" className="qs-settings-button" onClick={deleteRecord} disabled={blocked}>{busy === "delete" ? t("diagnosis.legacy.deleting") : deletion.armed === record.id ? t("diagnosis.legacy.confirmDelete") : t("diagnosis.legacy.deleteRecord")}</button></div>
        </section>
      </>}
    </div>
  </div>;
}
