import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type SyntheticEvent } from "react";
import { DEFAULT_PHONE_CAPTURE, parsePhoneCaptureSettings } from "../../../shared/phone-capture-settings";
import type { PhoneCaptureSettings, PhoneCaptureProcessing } from "../../../shared/types";
import { DIAGNOSIS_LIMITS, DIAGNOSIS_PHONE_STAGES, type DiagnosisPhoneStage, type DiagnosisRecord } from "../../../shared/recognition-diagnostics";
import { DIAGNOSIS_PLOT_MAX_HZ, DIAGNOSIS_SPECTRUM_ROWS, diagnosisTrackWidth, type DiagnosisWavClip } from "../lib/diagnosisPlayback";


const PRESETS = [
  { value: "legacy", label: "A · 旧版基线", detail: "沿用旧版采集效果、16 kHz AudioContext 和轻声处理。" },
  { value: "effects-off", label: "B · 关闭采集效果", detail: "关闭 AEC / NS / AGC，仍使用 16 kHz AudioContext 和旧版轻声处理。" },
  { value: "optimized", label: "C · 优化方案（默认）", detail: "使用手机 AudioContext 的默认采样率，按下方手动参数设置采集效果和轻声处理。" },
] as const;
const EFFECTS = [
  ["echoCancellation", "回声消除 AEC"],
  ["noiseSuppression", "降噪 NS"],
  ["autoGainControl", "自动增益 AGC"],
] as const;
const PROCESSING = {
  raw: "无自定义处理（Raw）",
  highpass: "仅高通",
  "highpass-fixed": "高通 + 固定增益",
  "highpass-gain": "高通 + 自适应增益",
} satisfies Record<PhoneCaptureProcessing, string>;
const GAIN_MIN = 0;
const GAIN_MAX = 30;

type PhoneCaptureSnapshot = { phoneCapture?: Partial<PhoneCaptureSettings> };

export function readPhoneCapture(snapshot: PhoneCaptureSnapshot): PhoneCaptureSettings {
  return { ...DEFAULT_PHONE_CAPTURE, ...parsePhoneCaptureSettings(snapshot.phoneCapture).patch };
}

export function phoneCaptureSaved(snapshot: PhoneCaptureSnapshot, requested: PhoneCaptureSettings): boolean {
  const saved = snapshot.phoneCapture;
  return Boolean(saved && (Object.keys(requested) as (keyof PhoneCaptureSettings)[]).every(key =>
    (saved[key] === undefined ? DEFAULT_PHONE_CAPTURE[key] : saved[key]) === requested[key]));
}

function FixedGainControl({ value, onSave }: { value: number; onSave: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const next = draft.trim() ? Number(draft) : NaN;
  const valid = Number.isFinite(next) && next >= GAIN_MIN && next <= GAIN_MAX;
  return <div>
    <label className="qs-settings-label" htmlFor="diagnosis-phone-gain">固定增益（dB）</label>
    <div className="qs-diagnosis-gain-row">
      <input id="diagnosis-phone-gain" className="qs-settings-input" type="number" min={GAIN_MIN} max={GAIN_MAX} step="any"
        value={draft} onChange={event => setDraft(event.currentTarget.value)} aria-invalid={!valid} aria-describedby="diagnosis-phone-gain-hint" />
      <button type="button" className="qs-settings-button" disabled={!valid || next === value} onClick={() => { if (valid && next !== value) onSave(next); }}>保存增益</button>
    </div>
    <p className="qs-diagnosis-copy" id="diagnosis-phone-gain-hint">允许 {GAIN_MIN}–{GAIN_MAX} dB；当前为 {value} dB。{!valid && "请输入范围内的数值。"}</p>
  </div>;
}

export function DiagnosisPhoneCaptureControls({ config, disabled, saving, status, error, onChange }: {
  config: PhoneCaptureSettings;
  disabled: boolean;
  saving: boolean;
  status: string;
  error: string;
  onChange: (change: Partial<PhoneCaptureSettings>) => void;
}) {
  const optimized = config.comparisonPreset === "optimized";
  return <section className="qs-settings-section" aria-labelledby="diagnosis-phone-config-heading">
    <h2 id="diagnosis-phone-config-heading" className="qs-settings-section-heading">手机麦克风 · A/B/C 对照</h2>
    <p className="qs-diagnosis-copy">请用局域网连接的手机做 A/B/C 对照。设置只用于后续手机录音，不改变电脑麦克风或历史记录；保存不会开始录音或上传音频。</p>
    <fieldset className="qs-diagnosis-phone-fields" disabled={disabled}>
      <legend>对照预设</legend>
      <div className="qs-diagnosis-presets">{PRESETS.map(preset => <label key={preset.value} className="qs-diagnosis-preset">
        <input type="radio" name="diagnosis-phone-preset" value={preset.value} checked={config.comparisonPreset === preset.value}
          onChange={() => onChange({ comparisonPreset: preset.value })} aria-describedby={"diagnosis-preset-" + preset.value} />
        <span><strong>{preset.label}</strong><span id={"diagnosis-preset-" + preset.value}>{preset.detail}</span></span>
      </label>)}</div>
      <fieldset className="qs-diagnosis-phone-fields qs-diagnosis-manual" disabled={!optimized}>
        <legend>方案 C · 手动参数</legend>
        <p className="qs-diagnosis-copy">{optimized ? "默认关闭三种采集效果，使用高通 + 固定增益 0 dB；这个默认值尚待真机实测。效果开关是采集请求，实际以设备报告为准；处理方式和固定增益只在手机轻声模式生效。" : "A、B 不使用下面的手动参数；切回 C 时会恢复已保存的设置。"}</p>
        <div className="qs-diagnosis-effects">{EFFECTS.map(([key, label]) => <label key={key}>
          <input type="checkbox" checked={config[key]} onChange={event => onChange({ [key]: event.currentTarget.checked })} />{label}
        </label>)}</div>
        <div>
          <label className="qs-settings-label" htmlFor="diagnosis-phone-processing">手机轻声处理方式</label>
          <select id="diagnosis-phone-processing" className="qs-settings-input" value={config.processing}
            onChange={event => { const processing = event.currentTarget.value as PhoneCaptureProcessing; if (Object.hasOwn(PROCESSING, processing)) onChange({ processing }); }}>
            {Object.entries(PROCESSING).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        {config.processing === "highpass-fixed" && <FixedGainControl key={config.comparisonPreset + ":" + config.fixedGainDb} value={config.fixedGainDb} onSave={fixedGainDb => onChange({ fixedGainDb })} />}
      </fieldset>
    </fieldset>
    <p className="qs-diagnosis-copy" role="status">{saving ? "正在保存手机采集设置…" : status}</p>
    {error && <p className="qs-settings-error" role="alert">{error}</p>}
  </section>;
}

export const PHONE_STAGE_LABELS: Record<DiagnosisPhoneStage, string> = {
  stage1: "手机自定义降采样前",
  stage2: "手机发送前",
  stage3: "电脑接收后",
  stage4: "本地处理回放",
  stage5: "诊断识别输入",
};
const STAGE_COPY: Record<DiagnosisPhoneStage, string> = {
  stage1: `手机 AudioWorklet 的输入 PCM，采样率为本次 AudioContext 采样率，在应用自己的降采样器之前，不是硬件原始信号。在方案 A、B 中，当前基线仍把 AudioContext 设为 16 kHz；C 不强制该采样率。仅在采集前勾选才可能留存，最多 ${DIAGNOSIS_LIMITS.maxPhoneRawSeconds} 秒；发送积压时可能只保留开头的连续片段。页内回听使用对齐后的 16 kHz 音频；导出可取得原采集采样率的 WAV（非 16 kHz 时另附 stage1_phone_raw_native.wav）。`,
  stage2: "手机发送前的传输格式音频。当前仅对完整校验通过的采集显示，从电脑收齐的 PCM 重建，与阶段 3 是同一份成功传输的 PCM，不是独立录音。",
  stage3: "电脑收齐并按帧序、样本数校验后的 PCM，与阶段 2 相同。未加入重排和补洞；校验未通过的传输不在此列。",
  stage4: "电脑在本地按该记录的采集设置重放处理链得到的音频，不是云端返回的音频。",
  stage5: "最近一次显式点击「用当前模型识别」重跑诊断时选用的本地输入。它不是之前普通听写的 ASR 输入，也不能证明云端收到完整音频。",
};
const UNKNOWN = "未记录";
const number = (value: unknown, digits = 0, unit = "") => typeof value === "number" && Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : UNKNOWN;
const flag = (value: unknown) => value === true ? "开启" : value === false ? "关闭" : UNKNOWN;
const percent = (value: unknown) => typeof value === "number" ? number(value * 100, 2, "%") : UNKNOWN;
const entries = (rows: ReadonlyArray<readonly [string, string]>) => rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>);
const text = (value: unknown) => typeof value === "string" && value.trim() ? value.slice(0, 400) : UNKNOWN;

function PhoneStats({ record }: { record: DiagnosisRecord }) {
  const { capture } = record;
  const telemetry = record.phone?.telemetry;
  const device = telemetry?.device;
  const track = telemetry?.trackSettings;
  const preset = PRESETS.find(option => option.value === record.settings.comparisonPreset);
  const flags = ([
    ["回声消除 AEC", "echoCancellation"], ["降噪 NS", "noiseSuppression"], ["自动增益 AGC", "autoGainControl"],
  ] as const).map(([label, key]) => [label, `请求：${flag(capture.requested?.[key])} · 实际报告：${flag(track?.[key] ?? capture.actual?.[key])}`] as const);
  return <details className="qs-diagnosis-timing-record">
    <summary>手机采集参数与网络统计</summary>
    <p className="qs-diagnosis-copy">「实际报告」来自采集端上报；系统或厂商未公开的处理无法据此判断。未采集的数据不显示为零。</p>
    <dl className="qs-diagnosis-levels">{entries([
      ["记录中的对照预设", preset?.label ?? UNKNOWN],
      ...flags,
      ["媒体轨道采样率", number(track?.sampleRate ?? capture.actual?.sampleRate, 0, " Hz")],
      ["媒体轨道位深", number(track?.sampleSize, 0, " bit")],
      ["媒体轨道声道数", number(track?.channelCount ?? capture.actual?.channelCount)],
      ["媒体轨道延迟", number(track?.latency, 3, " s")],
      ["媒体轨道音量", number(track?.volume, 2)],
      ["AudioContext 采样率", number(capture.contextSampleRate, 0, " Hz")],
      ["手机型号", text(device?.model)],
      ["Android 版本", text(device?.androidVersion)],
      ["WebView 版本", text(device?.webViewVersion)],
      ["User-Agent", text(device?.userAgent)],
    ])}</dl>
    <h3 className="qs-diagnosis-timing-subheading">网络阶段</h3>
    <p className="qs-diagnosis-copy">仅统计成功采集。到达抖动是电脑端相邻帧到达间隔与前一帧音频时长之差的绝对值；不是单向延迟，也不能用来估计录音失败率。</p>
    <dl className="qs-diagnosis-levels">{entries([
      ["帧数", number(telemetry?.frames ?? capture.frameCount)], ["丢帧数", number(telemetry?.droppedFrames ?? capture.droppedFrames)],
      ["乱序帧数", number(telemetry?.outOfOrderFrames)],
      ["丢帧间隙次数", number(telemetry?.gapCount)],
      ["丢帧间隙总时长", number(telemetry?.totalGapMs, 1, " ms")],
      ["最大丢帧间隙", number(telemetry?.maxGapMs, 1, " ms")],
      ["到达抖动 p50", number(telemetry?.jitterP50Ms, 1, " ms")],
      ["到达抖动 p95", number(telemetry?.jitterP95Ms, 1, " ms")],
      ["到达抖动最大值", number(telemetry?.jitterMaxMs, 1, " ms")],
      ["WebSocket 发送积压峰值", number(telemetry?.bufferedAmountPeak, 0, " B")],
      ["WebSocket 断开次数", number(telemetry?.disconnectCount)],
    ])}</dl>
  </details>;
}

export interface DiagnosisReference { name: string; clip: DiagnosisWavClip }
interface Track { key: string; label: string; clip: DiagnosisWavClip }

function WavPlayer({ clip, label, onPlay, onError }: {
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
  return <audio ref={ref} controls preload="none" aria-label={label + "回听"} onPlay={onPlay} onError={onError} />;
}

function TrackPlots({ track, axis }: { track: Track; axis: number }) {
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
    <div className="qs-diagnosis-plot-line"><span aria-hidden="true">+1<br />0<br />−1</span><canvas ref={wave} width={640} height={84} role="img" aria-label={track.label + "波形，归一化幅度 −1 至 +1"} /></div>
    <div className="qs-diagnosis-plot-line"><span aria-hidden="true">8 kHz<br />4 kHz<br />0 kHz</span><canvas ref={spectrum} width={640} height={100} role="img" aria-label={track.label + "时频谱，0 至 8 千赫兹"} /></div>
  </div>;
}

export function DiagnosisPhonePanel({ record, stageAudio, reference, blocked, showPlayers, canLoad, busy, onLoad, onImport, onClear, onPlay, onPlaybackError }: {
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
  const tracks: Track[] = [];
  for (const stage of DIAGNOSIS_PHONE_STAGES) {
    const clip = stages?.[stage] && stageAudio[stage];
    if (clip) tracks.push({ key: stage, label: PHONE_STAGE_LABELS[stage], clip });
  }
  if (reference) tracks.push({ key: "reference", label: "参考录音 · " + reference.name, clip: reference.clip });
  const axis = Math.max(0, ...tracks.map(({ clip }) => clip.duration));
  const unloaded = DIAGNOSIS_PHONE_STAGES.filter(stage => stages?.[stage] && !stageAudio[stage]);
  return <div className="qs-diagnosis-phone" aria-labelledby="diagnosis-phone-heading">
    <h3 id="diagnosis-phone-heading" className="qs-diagnosis-timing-subheading">手机录音分段诊断</h3>
    {!record.phone && <p className="qs-diagnosis-copy">这条记录没有分段数据。重新采集一次手机诊断后查看；旧记录仍可在下方回听和识别。</p>}
    {record.phone && !canLoad && <p className="qs-diagnosis-copy">当前应用未提供分段 WAV 接口，请更新或重启轻说。</p>}
    <PhoneStats record={record} />
    {record.phone && <>
      <p className="qs-diagnosis-copy">先对比手机自定义降采样前与电脑接收后的音频，再检查本地处理回放与诊断识别输入。阶段缺失时不会用其他音频代替。</p>
      <button type="button" className="qs-settings-button" disabled={blocked || !canLoad || !unloaded.length} onClick={() => onLoad(unloaded)}>{busy === "stages" ? "正在加载分段…" : "加载全部可用分段"}</button>
      {DIAGNOSIS_PHONE_STAGES.map(stage => {
        const levels = stages?.[stage], clip = stageAudio[stage];
        return <article key={stage} className="qs-diagnosis-variant">
          <h3>{stage} · {PHONE_STAGE_LABELS[stage]}</h3>
          <p className="qs-diagnosis-copy">{STAGE_COPY[stage]}</p>
          {levels ? <>
            <dl className="qs-diagnosis-levels">{entries([
              ["采样率", number(levels.sampleRate, 0, " Hz")], ["样本数", number(levels.sampleCount)],
              ["峰值", number(levels.peak, 4)], ["均方根 RMS", number(levels.rms, 4)], ["增益", number(levels.gainDb, 1, " dB")],
              ["削波采样", number(levels.clippedSamples)], ["频谱质心", number(levels.spectralCentroidHz, 0, " Hz")],
              ["4 kHz 以上能量", percent(levels.energyAbove4kRatio)],
            ])}</dl>
            <div className="qs-diagnosis-actions"><button type="button" className="qs-settings-button" disabled={blocked || !canLoad} onClick={() => onLoad([stage])}>{clip ? `重新加载 ${stage}` : `加载 ${stage} 回听`}</button></div>
            {clip && showPlayers && <WavPlayer clip={clip} label={PHONE_STAGE_LABELS[stage]} onPlay={onPlay} onError={onPlaybackError} />}
          </> : <p className="qs-diagnosis-state">{stage === "stage5" ? "尚无诊断识别输入，请按需在下方手动测试。" : stage === "stage1" ? "未保存这一阶段。请确认采集前已勾选此项、手机支持该诊断，且传输了可用的连续片段。" : "此阶段未记录。"}</p>}
        </article>;
      })}
    </>}
    <div className="qs-diagnosis-variant">
      <h3>原生录音机参考 WAV</h3>
      <p className="qs-diagnosis-copy" id="diagnosis-reference-notice">选择手机原生录音机录制的同一句。参考只在本页内存中使用，离开页面即清除，不上传、不写入记录，也不随导出。支持最长 120 秒、48 MiB 以内的 PCM / 浮点 WAV。</p>
      <div className="qs-diagnosis-actions"><label htmlFor="diagnosis-reference-file">选择本地 WAV</label><input id="diagnosis-reference-file" type="file" accept=".wav,audio/wav,audio/wave,audio/x-wav" disabled={blocked} onChange={onImport} aria-describedby="diagnosis-reference-notice" />{reference && <button type="button" className="qs-settings-button" onClick={onClear} disabled={blocked}>移除参考</button>}</div>
      {reference && <>
        <p className="qs-diagnosis-state">{reference.name}</p>
        <dl className="qs-diagnosis-levels">{entries([
          ["文件采样率", number(reference.clip.sampleRate, 0, " Hz")], ["声道数", number(reference.clip.channels)],
          ["样本帧数", number(reference.clip.sampleCount)], ["峰值", number(reference.clip.peak, 4)], ["均方根 RMS", number(reference.clip.rms, 4)],
          ["削波采样帧", number(reference.clip.clippedSamples)], ["频谱质心（估算）", number(reference.clip.spectralCentroidHz, 0, " Hz")],
          ["4 kHz 以上能量（估算）", percent(reference.clip.energyAbove4kRatio)],
        ])}</dl>
        {showPlayers && <WavPlayer clip={reference.clip} label="原生参考" onPlay={onPlay} onError={onPlaybackError} />}
      </>}
    </div>
    <h3 className="qs-diagnosis-timing-subheading">波形与时频谱对比</h3>
    {axis > 0 ? <>
      <p className="qs-diagnosis-copy">各轨按文件起点对齐，共用秒轴，不自动对齐说话起点；频谱显示 0–{DIAGNOSIS_PLOT_MAX_HZ / 1000} kHz（颜色越亮能量越强，−90 至 0 dBFS）。多声道参考的波形、峰值、RMS 和频谱按混合单声道计算；频谱统计按原采样率估算，和 16 kHz 阶段统计的频带上限可能不同。</p>
      <div className="qs-diagnosis-plot-ticks" aria-label="共同时间轴">{Array.from({ length: 5 }, (_, i) => <span key={i}>{(axis * i / 4).toFixed(axis < 4 ? 2 : 1)} s</span>)}</div>
      {tracks.map(track => <TrackPlots key={track.key} track={track} axis={axis} />)}
    </> : <p className="qs-diagnosis-copy">加载至少一段音频或导入参考 WAV 后显示对比图。</p>}
  </div>;
}
