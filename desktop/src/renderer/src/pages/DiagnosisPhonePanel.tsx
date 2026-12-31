import { useEffect, useLayoutEffect, useRef, type ChangeEvent, type SyntheticEvent } from "react";
import { getT, type Translator } from "../i18n";
import { diagnosisTrackCopy } from "../lib/diagnosisCopy";
import { DIAGNOSIS_LIMITS, DIAGNOSIS_PHONE_STAGES, type DiagnosisPhoneStage, type DiagnosisRecord } from "../../../shared/recognition-diagnostics";
import { DIAGNOSIS_PLOT_MAX_HZ, DIAGNOSIS_SPECTRUM_ROWS, diagnosisTrackWidth, type DiagnosisWavClip } from "../lib/diagnosisPlayback";

const PRESETS = { legacy: "A", "effects-off": "B", optimized: "C" } as const;

export function stageLabel(stage: DiagnosisPhoneStage, t: Translator) {
  return t(`ui.${stage}`);
}

function measurements(t: Translator) {
  const UNKNOWN = t("diagnosis.legacy.notRecorded");
  const number = (value: unknown, digits = 0, unit = "") => typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : UNKNOWN;
  const flag = (value: unknown) => value === true ? t("diagnosis.legacy.enabled") : value === false ? t("diagnosis.legacy.disabled") : UNKNOWN;
  const percent = (value: unknown) => typeof value === "number" ? number(value * 100, 2, "%") : UNKNOWN;
  const text = (value: unknown) => typeof value === "string" && value.trim() ? value.slice(0, 400) : UNKNOWN;
  return { number, flag, percent, text };
}
const entries = (rows: ReadonlyArray<readonly [string, string]>) => rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>);
function PhoneStats({ record, t }: { record: DiagnosisRecord; t: Translator }) {
  const { number, flag, text } = measurements(t);
  const { capture } = record;
  const telemetry = record.phone?.telemetry;
  const device = telemetry?.device;
  const track = telemetry?.trackSettings;
  const preset = record.settings.comparisonPreset;
  const flags = ([
    [t("ui.aec"), "echoCancellation"], [t("ui.ns"), "noiseSuppression"], [t("ui.agc"), "autoGainControl"],
  ] as const).map(([label, key]) => [label, t("ui.reported", { requested: flag(capture.requested?.[key]), actual: flag(track?.[key] ?? capture.actual?.[key]) })] as const);
  return <details className="qs-diagnosis-timing-record">
    <summary>{t("ui.phoneStats")}</summary>
    <p className="qs-diagnosis-copy">{t("ui.reportedHelp")}</p>
    <dl className="qs-diagnosis-levels">{entries([
      ...(preset ? [[t("diagnosis.historicalPreset"), PRESETS[preset]] as const] : []),
      ...flags,
      [t("ui.trackRate"), number(track?.sampleRate ?? capture.actual?.sampleRate, 0, " Hz")],
      [t("ui.trackBits"), number(track?.sampleSize, 0, " bit")],
      [t("ui.trackChannels"), number(track?.channelCount ?? capture.actual?.channelCount)],
      [t("ui.trackDelay"), number(track?.latency, 3, " s")],
      [t("ui.trackVolume"), number(track?.volume, 2)],
      [t("ui.contextRate"), number(capture.contextSampleRate, 0, " Hz")],
      [t("ui.phoneModel"), text(device?.model)],
      [t("ui.androidVersion"), text(device?.androidVersion)],
      [t("ui.webViewVersion"), text(device?.webViewVersion)],
      ["User-Agent", text(device?.userAgent)],
    ])}</dl>
    <h3 className="qs-diagnosis-timing-subheading">{t("ui.network")}</h3>
    <p className="qs-diagnosis-copy">{t("ui.jitterHelp")}</p>
    <dl className="qs-diagnosis-levels">{entries([
      [t("ui.frames"), number(telemetry?.frames ?? capture.frameCount)], [t("ui.dropped"), number(telemetry?.droppedFrames ?? capture.droppedFrames)],
      [t("ui.outOfOrder"), number(telemetry?.outOfOrderFrames)],
      [t("ui.gaps"), number(telemetry?.gapCount)],
      [t("ui.gapTime"), number(telemetry?.totalGapMs, 1, " ms")],
      [t("ui.maxGap"), number(telemetry?.maxGapMs, 1, " ms")],
      [t("ui.jitter50"), number(telemetry?.jitterP50Ms, 1, " ms")],
      [t("ui.jitter95"), number(telemetry?.jitterP95Ms, 1, " ms")],
      [t("ui.jitterMax"), number(telemetry?.jitterMaxMs, 1, " ms")],
      [t("ui.backlog"), number(telemetry?.bufferedAmountPeak, 0, " B")],
      [t("ui.disconnects"), number(telemetry?.disconnectCount)],
    ])}</dl>
  </details>;
}

export interface DiagnosisReference { name: string; clip: DiagnosisWavClip }
interface Track { key: string; label: string; clip: DiagnosisWavClip }

function WavPlayer({ t, clip, label, onPlay, onError }: {
  t: Translator;
  clip: DiagnosisWavClip; label: string;
  onPlay: (event: SyntheticEvent<HTMLAudioElement>) => void; onError: () => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  useLayoutEffect(() => {
    const player = ref.current;
    if (!player) return;
    const url = URL.createObjectURL(new Blob([clip.wav], { type: "audio/wav" }));
    player.src = url;
    return () => {
      player.pause(); player.removeAttribute("src"); player.load(); URL.revokeObjectURL(url);
    };
  }, [clip]);
  return <audio ref={ref} controls preload="none" aria-label={label + t("diagnosis.legacy.playbackSuffix")} onPlay={onPlay} onError={onError} />;
}

function TrackPlots({ track, axis, t }: { t: Translator; track: Track; axis: number }) {
  const wave = useRef<HTMLCanvasElement>(null);
  const spectrum = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const a = wave.current?.getContext("2d"), b = spectrum.current?.getContext("2d");
    if (!a || !b) return;
    const { clip } = track;
    const { width, height } = a.canvas, spectrumHeight = b.canvas.height;
    const count = clip.minimum.length, mid = height / 2;
    const drawWidth = diagnosisTrackWidth(clip.duration, axis, width);
    a.clearRect(0, 0, width, height); b.clearRect(0, 0, width, spectrumHeight);
    for (const ctx of [a, b]) {
      ctx.strokeStyle = "rgba(100,116,139,0.20)"; ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= 4; i++) { const x = width * i / 4; ctx.moveTo(x, 0); ctx.lineTo(x, ctx.canvas.height); }
      ctx.stroke();
    }
    a.beginPath(); a.moveTo(0, mid); a.lineTo(width, mid); a.stroke();
    a.strokeStyle = "#3b82f6"; a.beginPath();
    for (let i = 0; i < count; i++) {
      const x = (i + 0.5) * drawWidth / count;
      const top = mid - clip.maximum[i]! * mid;
      const bottom = mid - clip.minimum[i]! * mid;
      a.moveTo(x, top); a.lineTo(x, Math.max(top + 1, bottom));
    }
    a.stroke();
    const pixels = b.createImageData(count, DIAGNOSIS_SPECTRUM_ROWS);
    for (let x = 0; x < count; x++) for (let y = 0; y < DIAGNOSIS_SPECTRUM_ROWS; y++) {
      const db = clip.spectrumDb[x * DIAGNOSIS_SPECTRUM_ROWS + y]!;
      if (!Number.isFinite(db)) continue;
      const strength = Math.max(0, Math.min(1, (db + 90) / 90));
      const i = ((DIAGNOSIS_SPECTRUM_ROWS - 1 - y) * count + x) * 4;
      pixels.data[i] = 37 + 215 * strength;
      pixels.data[i + 1] = 99 + 38 * strength;
      pixels.data[i + 2] = 235 - 195 * strength;
      pixels.data[i + 3] = 240 * Math.max(0.04, strength);
    }
    const layer = document.createElement("canvas"); layer.width = count; layer.height = DIAGNOSIS_SPECTRUM_ROWS;
    const ctx = layer.getContext("2d");
    if (ctx) {
      ctx.putImageData(pixels, 0, 0);
      b.imageSmoothingEnabled = false;
      b.drawImage(layer, 0, 0, drawWidth, spectrumHeight);
    }
  }, [track.clip, axis]);
  return <div className="qs-diagnosis-plot-track">
    <h4>{track.label}</h4>
    <div className="qs-diagnosis-plot-line"><span aria-hidden="true">+1<br />0<br />−1</span><canvas ref={wave} width={640} height={84} role="img" aria-label={track.label + t("ui.wave")} /></div>
    <div className="qs-diagnosis-plot-line"><span aria-hidden="true">8 kHz<br />4 kHz<br />0 kHz</span><canvas ref={spectrum} width={640} height={100} role="img" aria-label={track.label + t("ui.spectrum")} /></div>
  </div>;
}

export function DiagnosisPhonePanel({ t = getT("zh-CN", "zh-CN"), record, stageAudio, reference, blocked, showPlayers, canLoad, busy, onLoad, onImport, onClear, onPlay, onPlaybackError }: {
  t?: Translator;
  record: DiagnosisRecord;
  stageAudio: Partial<Record<DiagnosisPhoneStage, DiagnosisWavClip>>;
  reference: DiagnosisReference | null;
  blocked: boolean;
  showPlayers: boolean;
  canLoad: boolean;
  busy: string;
  onLoad: (stages: DiagnosisPhoneStage[]) => void;
  onImport: (event: ChangeEvent<HTMLInputElement>) => void;
  onClear: () => void;
  onPlay: (event: SyntheticEvent<HTMLAudioElement>) => void;
  onPlaybackError: () => void;
}) {
  const stages = record.phone?.stages;
  const adaptive = record.settings.processing === "adaptive";
  const { number, percent } = measurements(t);
  const label = (stage: DiagnosisPhoneStage) => adaptive && stage === "stage4" ? t("diagnosis.adaptivePlayback") : stageLabel(stage, t);
  const gainLabel = diagnosisTrackCopy(t, "post-quiet", record.settings).gainLabel;
  const tracks: Track[] = [];
  for (const stage of DIAGNOSIS_PHONE_STAGES) {
    const clip = stages?.[stage] && stageAudio[stage];
    if (clip) tracks.push({ key: stage, label: label(stage), clip });
  }
  if (reference) tracks.push({ key: "reference", label: t("ui.reference") + reference.name, clip: reference.clip });
  const axis = Math.max(0, ...tracks.map(({ clip }) => clip.duration));
  const unloaded = DIAGNOSIS_PHONE_STAGES.filter(stage => stages?.[stage] && !stageAudio[stage]);
  return <div className="qs-diagnosis-phone" aria-labelledby="diagnosis-phone-heading">
    <h3 id="diagnosis-phone-heading" className="qs-diagnosis-timing-subheading">{t("ui.phoneStages")}</h3>
    {!record.phone && <p className="qs-diagnosis-copy">{t("ui.noStages")}</p>}
    {record.phone && !canLoad && <p className="qs-diagnosis-copy">{t("ui.noStageApi")}</p>}
    <PhoneStats record={record} t={t} />
    {record.phone && <>
      <p className="qs-diagnosis-copy">{t("ui.stageHelp")}</p>
      <button type="button" className="qs-settings-button" disabled={blocked || !canLoad || !unloaded.length} onClick={() => onLoad(unloaded)}>{busy === "stages" ? t("ui.loadingStages") : t("ui.loadAll")}</button>
      {DIAGNOSIS_PHONE_STAGES.map(stage => {
        const levels = stages?.[stage], clip = stageAudio[stage];
        return <article key={stage} className="qs-diagnosis-variant">
          <h3>{stage} · {label(stage)}</h3>
          <p className="qs-diagnosis-copy">{adaptive && stage === "stage4" ? t("diagnosis.adaptivePlaybackHelp") : t(`ui.${stage}Help`, { seconds: DIAGNOSIS_LIMITS.maxPhoneRawSeconds })}</p>
          {levels ? <>
            <dl className="qs-diagnosis-levels">{entries([
              [t("ui.rate"), number(levels.sampleRate, 0, " Hz")], [t("ui.samples"), number(levels.sampleCount)],
              [t("diagnosis.legacy.peak"), number(levels.peak, 4)], [t("diagnosis.legacy.rms"), number(levels.rms, 4)], [stage === "stage4" ? gainLabel : t("ui.gain"), number(levels.gainDb, 1, " dB")],
              [t("diagnosis.legacy.clipped"), number(levels.clippedSamples)], [t("ui.centroid"), number(levels.spectralCentroidHz, 0, " Hz")],
              [t("ui.energy"), percent(levels.energyAbove4kRatio)],
            ])}</dl>
            <div className="qs-diagnosis-actions"><button type="button" className="qs-settings-button" disabled={blocked || !canLoad} onClick={() => onLoad([stage])}>{clip ? t("ui.reloadStage", { stage }) : t("ui.loadStage", { stage })}</button></div>
            {clip && showPlayers && <WavPlayer t={t} clip={clip} label={label(stage)} onPlay={onPlay} onError={onPlaybackError} />}
          </> : <p className="qs-diagnosis-state">{stage === "stage5" ? t("ui.noInput") : stage === "stage1" ? t("ui.noRaw") : t("ui.noStage")}</p>}
        </article>;
      })}
    </>}
    <div className="qs-diagnosis-variant">
      <h3>{t("ui.referenceTitle")}</h3>
      <p className="qs-diagnosis-copy" id="diagnosis-reference-notice">{t("ui.referenceNotice")}</p>
      <div className="qs-diagnosis-actions"><label htmlFor="diagnosis-reference-file">{t("ui.chooseWav")}</label><input id="diagnosis-reference-file" type="file" accept=".wav,audio/wav,audio/wave,audio/x-wav" disabled={blocked} onChange={onImport} aria-describedby="diagnosis-reference-notice" />{reference && <button type="button" className="qs-settings-button" onClick={onClear} disabled={blocked}>{t("ui.removeReference")}</button>}</div>
      {reference && <>
        <p className="qs-diagnosis-state">{reference.name}</p>
        <dl className="qs-diagnosis-levels">{entries([
          [t("ui.fileRate"), number(reference.clip.sampleRate, 0, " Hz")], [t("ui.channels"), number(reference.clip.channels)],
          [t("ui.sampleFrames"), number(reference.clip.sampleCount)], [t("diagnosis.legacy.peak"), number(reference.clip.peak, 4)], [t("diagnosis.legacy.rms"), number(reference.clip.rms, 4)],
          [t("ui.clippedFrames"), number(reference.clip.clippedSamples)], [t("ui.approxCentroid"), number(reference.clip.spectralCentroidHz, 0, " Hz")],
          [t("ui.approxEnergy"), percent(reference.clip.energyAbove4kRatio)],
        ])}</dl>
        {showPlayers && <WavPlayer t={t} clip={reference.clip} label={t("ui.native")} onPlay={onPlay} onError={onPlaybackError} />}
      </>}
    </div>
    <h3 className="qs-diagnosis-timing-subheading">{t("ui.plots")}</h3>
    {axis > 0 ? <>
      <p className="qs-diagnosis-copy">{t("ui.axisHelp")}{DIAGNOSIS_PLOT_MAX_HZ / 1000} {t("ui.axisDetail")}</p>
      <div className="qs-diagnosis-plot-ticks" aria-label={t("ui.axis")}>{Array.from({ length: 5 }, (_, i) => <span key={i}>{(axis * i / 4).toFixed(axis < 4 ? 2 : 1)} s</span>)}</div>
      {tracks.map(track => <TrackPlots t={t} key={track.key} track={track} axis={axis} />)}
    </> : <p className="qs-diagnosis-copy">{t("ui.loadPlots")}</p>}
  </div>;
}
