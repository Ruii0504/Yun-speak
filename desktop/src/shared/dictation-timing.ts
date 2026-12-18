/** 普通听写停止后的可观测计时；缺失字段表示未记录，不能按 0 处理。 */
export interface DictationTiming {
  source: "desktop" | "phone" | "retry";
  provider: string;
  quietMode: boolean;
  processing: string;
  /** New recordings: PCM processing mode, not upload transport. Older records used provider routing; do not infer network traffic. */
  mode: "streaming" | "buffered";
  /** 电脑 stop 到本机录音尾帧完成。 */
  captureDrainMs?: number;
  /** 手机停止到本机尾帧排空完成，使用手机自身时钟。 */
  phoneDrainMs?: number;
  /** 手机排空完成到调用发送；不代表传输或桌面送达耗时。 */
  phoneDeliveryMs?: number;
  /** 桌面收到 stop-request 到完整音频校验收齐；不含手机按钮到桌面收到请求的首段。 */
  phoneStopToDesktopMs?: number;
  queuedAudioMs?: number;
  audioTailMs?: number;
  finalResponseMs?: number;
  recognitionMs: number;
  polishMs?: number;
  insertMs?: number;
  /** 电脑 stop 到完成，不含 phoneStopToDesktopMs；手机 UI 可观测合计为两者之和，并非严格点击到输出耗时。 */
  totalAfterStopMs: number;
  outcome: "success" | "empty" | "error";
}

export interface DictationTimingHistoryEntry {
  id: string;
  at: number;
  timing?: DictationTiming;
  source?: string;
  status?: string;
  failed?: string;
}

export interface DictationTimingRecord {
  id: string;
  at: number;
  timing: DictationTiming;
  failed: boolean;
}

export interface DictationTimingGroup {
  key: string;
  source: "desktop" | "phone";
  quietMode: boolean;
  provider: string;
  mode: DictationTiming["mode"];
  count: number;
  totalCount: number;
  p50Ms: number | undefined;
  p95Ms: number | undefined;
}

export const DICTATION_TIMING_LIMIT = 30;

export function isRecordedDuration(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

/** Do not coerce persisted strings, nulls or invalid numbers into measured durations. */
export function isDictationTiming(value: unknown): value is DictationTiming {
  if (!value || typeof value !== "object") return false;
  const timing = value as Partial<DictationTiming>;
  return (timing.source === "desktop" || timing.source === "phone" || timing.source === "retry")
    && typeof timing.provider === "string" && timing.provider.trim().length > 0
    && typeof timing.processing === "string" && typeof timing.quietMode === "boolean"
    && (timing.mode === "streaming" || timing.mode === "buffered")
    && (timing.outcome === "success" || timing.outcome === "empty" || timing.outcome === "error")
    && isRecordedDuration(timing.recognitionMs) && isRecordedDuration(timing.totalAfterStopMs);
}

/** Observed total only: phoneStopToDesktopMs + totalAfterStopMs. Phone-local stages may overlap and must not be added; the initial phone-to-desktop stop-request hop is unmeasured. */
export function dictationTotalMs(timing: DictationTiming): number | undefined {
  if (!isRecordedDuration(timing.totalAfterStopMs)) return undefined;
  if (timing.source !== "phone") return timing.totalAfterStopMs;
  if (!isRecordedDuration(timing.phoneStopToDesktopMs)) return undefined;
  const total = timing.phoneStopToDesktopMs + timing.totalAfterStopMs;
  return isRecordedDuration(total) ? total : undefined;
}

/** Nearest-rank percentiles: even one real sample is shown without interpolation. */
export function dictationPercentile(values: readonly number[], percentile: number): number | undefined {
  if (!Number.isFinite(percentile) || percentile < 0 || percentile > 1) return undefined;
  const sorted = values.filter(isRecordedDuration).sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * percentile) - 1)];
}

export function recentDictationTimings(history: readonly DictationTimingHistoryEntry[], limit = DICTATION_TIMING_LIMIT): DictationTimingRecord[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  return history
    .filter(entry => entry && entry.source !== "file" && isRecordedDuration(entry.at) && isDictationTiming(entry.timing))
    .sort((a, b) => b.at - a.at)
    .slice(0, Math.min(DICTATION_TIMING_LIMIT, Math.floor(limit)))
    .map(entry => ({ id: entry.id, at: entry.at, timing: entry.timing!, failed: entry.status === "failed" || Boolean(entry.failed) }));
}

export function summarizeDictationTimings(records: readonly DictationTimingRecord[]): DictationTimingGroup[] {
  const groups = new Map<string, { group: DictationTimingGroup; totals: number[] }>();
  for (const record of records) {
    const timing = record.timing;
    if (!isDictationTiming(timing) || timing.source === "retry" || timing.outcome !== "success" || record.failed) continue;
    const key = JSON.stringify([timing.source, timing.quietMode, timing.provider, timing.mode]);
    let bucket = groups.get(key);
    if (!bucket) {
      bucket = { group: { key, source: timing.source, quietMode: timing.quietMode, provider: timing.provider, mode: timing.mode, count: 0, totalCount: 0, p50Ms: undefined, p95Ms: undefined }, totals: [] };
      groups.set(key, bucket);
    }
    bucket.group.count += 1;
    const total = dictationTotalMs(timing);
    if (total !== undefined) bucket.totals.push(total);
  }
  return Array.from(groups.values(), ({ group, totals }) => ({
    ...group,
    totalCount: totals.length,
    p50Ms: dictationPercentile(totals, 0.5),
    p95Ms: dictationPercentile(totals, 0.95),
  }));
}
