import { getT, type Translator } from "../i18n";
/** Drop decoded media and invalidate reads when leaving a recording or page. */
export class DiagnosisPlayback {
  private generation = 0;

  release(players: Iterable<Pick<HTMLAudioElement, "pause" | "removeAttribute" | "load">> = []): void {
    this.generation += 1;
    for (const player of players) {
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
  }

  async readWav(load: () => Promise<ArrayBuffer>, available: () => boolean, t: Translator = getT("zh-CN", "zh-CN")): Promise<DiagnosisWavClip | undefined> {
    if (!available()) return;
    const generation = this.generation;
    try {
      const buffer = await load();
      if (generation === this.generation && available()) return analyzeDiagnosisWav(buffer, t);
    } catch (error) {
      if (generation === this.generation && available()) throw error;
    }
  }

  async read(load: () => Promise<string>, available: () => boolean, t: Translator = getT("zh-CN", "zh-CN")): Promise<string | undefined> {
    if (!available()) return;
    const generation = this.generation;
    try {
      const url = await load();
      if (generation !== this.generation || !available()) return;
      if (!/^data:audio\/wav(?:;[^,]*)?,/i.test(url)) throw new Error(t("ui.invalidAudio"));
      return url;
    } catch (error) {
      if (generation === this.generation && available()) throw error;
    }
  }
}

export const DIAGNOSIS_WAV_MAX_BYTES = 48 * 1024 * 1024;
const MAX_SECONDS = 120;
const TIME_COLUMNS = 320;
export const DIAGNOSIS_PLOT_MAX_HZ = 8000;
export const DIAGNOSIS_SPECTRUM_ROWS = 80;

export interface DiagnosisWavClip {
  wav: ArrayBuffer;
  sampleRate: number;
  channels: number;
  sampleCount: number;
  duration: number;
  peak: number;
  rms: number;
  clippedSamples: number;
  spectralCentroidHz: number;
  energyAbove4kRatio: number;
  minimum: Float32Array;
  maximum: Float32Array;
  /** Column-major; low frequencies first. NaN means above this recording's Nyquist limit. */
  spectrumDb: Float32Array;
}

/** Read uncompressed little-endian PCM or IEEE float WAV without AudioContext resampling. */
export function analyzeDiagnosisWav(wav: ArrayBuffer, t: Translator = getT("zh-CN", "zh-CN")): DiagnosisWavClip {
  if (!(wav instanceof ArrayBuffer) || wav.byteLength > DIAGNOSIS_WAV_MAX_BYTES) throw new Error(t("ui.largeWav"));
  const view = new DataView(wav);
  const invalid = () => new Error(t("ui.badWav"));
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) throw invalid();
  const end = view.getUint32(4, true) + 8;
  if (end > view.byteLength || end < 12) throw invalid();
  let fmt = 0, fmtSize = 0, data = 0, dataBytes = 0;
  for (let i = 12; i + 8 <= end;) {
    const id = view.getUint32(i), size = view.getUint32(i + 4, true);
    const start = i + 8;
    if (start + size > end) throw invalid();
    if (id === 0x666d7420 && !fmt) { fmt = start; fmtSize = size; }
    if (id === 0x64617461 && !data) { data = start; dataBytes = size; }
    if (fmt && data) break;
    i = start + size + (size & 1);
  }
  if (fmtSize < 16 || !dataBytes) throw invalid();
  let format = view.getUint16(fmt, true);
  const channels = view.getUint16(fmt + 2, true), sampleRate = view.getUint32(fmt + 4, true);
  const align = view.getUint16(fmt + 12, true), bits = view.getUint16(fmt + 14, true), bytes = bits / 8;
  let validBits = bits;
  if (format === 0xfffe) {
    // WAVE_FORMAT_EXTENSIBLE: validate the subformat GUID, not just its first two bytes.
    if (fmtSize < 40 || view.getUint16(fmt + 16, true) < 22 || view.getUint32(fmt + 28) !== 0x00001000
      || view.getUint32(fmt + 32) !== 0x800000aa || view.getUint32(fmt + 36) !== 0x00389b71) throw invalid();
    format = view.getUint32(fmt + 24, true);
    validBits = view.getUint16(fmt + 18, true) || bits;
  }
  if (!(format === 1 ? [8, 16, 24, 32] : format === 3 ? [32, 64] : []).includes(bits)
    || channels < 1 || channels > 8 || sampleRate < 8000 || sampleRate > 192000
    || validBits < 1 || validBits > bits || align !== channels * bytes || dataBytes % align !== 0) throw invalid();
  const sampleCount = dataBytes / align, duration = sampleCount / sampleRate;
  if (duration > MAX_SECONDS) throw invalid();
  const mono = new Float32Array(sampleCount);
  const positiveRail = format === 3 ? 1 : 1 - 2 ** (1 - validBits);
  let peak = 0, sum = 0, clippedSamples = 0;
  for (let frame = 0, offset = data; frame < sampleCount; frame++) {
    let sample = 0, clipped = false;
    for (let c = 0; c < channels; c++, offset += bytes) {
      let value: number;
      if (format === 3) value = bits === 32 ? view.getFloat32(offset, true) : view.getFloat64(offset, true);
      else if (bits === 8) value = (view.getUint8(offset) - 128) / 128;
      else if (bits === 16) value = view.getInt16(offset, true) / 32768;
      else if (bits === 24) value = ((view.getInt8(offset + 2) << 16) | view.getUint16(offset, true)) / 8388608;
      else value = view.getInt32(offset, true) / 2147483648;
      if (!Number.isFinite(value)) throw invalid();
      if (value <= -1 || value >= positiveRail) clipped = true;
      sample += Math.max(-1, Math.min(1, value));
    }
    if (clipped) clippedSamples++;
    sample /= channels;
    mono[frame] = sample;
    peak = Math.max(peak, Math.abs(sample));
    sum += sample * sample;
  }

  const columns = Math.min(TIME_COLUMNS, sampleCount);
  const minimum = new Float32Array(columns), maximum = new Float32Array(columns);
  const spectrumDb = new Float32Array(columns * DIAGNOSIS_SPECTRUM_ROWS).fill(NaN);
  const size = 2 ** Math.round(Math.log2(sampleRate * 0.032));
  const real = new Float64Array(size), imag = new Float64Array(size);
  const reverse = new Uint16Array(size), window = new Float64Array(size);
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2);
  for (let i = 0; i < size; i++) {
    reverse[i] = (reverse[i >> 1]! >> 1) | ((i & 1) * size / 2);
    window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size);
    if (i < size / 2) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = -Math.sin(2 * Math.PI * i / size); }
  }
  const hzPerBin = sampleRate / size;
  let totalEnergy = 0, highEnergy = 0, weightedEnergy = 0;
  for (let column = 0; column < columns; column++) {
    const start = Math.floor(column * sampleCount / columns), stop = Math.floor((column + 1) * sampleCount / columns);
    let min = Infinity, max = -Infinity;
    for (let i = start; i < stop; i++) { min = Math.min(min, mono[i]!); max = Math.max(max, mono[i]!); }
    minimum[column] = min; maximum[column] = max;
    const offset = ((start + stop) >> 1) - size / 2;
    for (let i = 0; i < size; i++) {
      real[reverse[i]!] = (mono[offset + i] ?? 0) * window[i]!;
      imag[reverse[i]!] = 0;
    }
    for (let span = 2; span <= size; span *= 2) {
      const half = span / 2, step = size / span;
      for (let group = 0; group < size; group += span) for (let j = 0; j < half; j++) {
        const a = group + j, b = a + half, c = cos[j * step]!, s = sin[j * step]!;
        const re = real[b]! * c - imag[b]! * s, im = real[b]! * s + imag[b]! * c;
        real[b] = real[a]! - re; imag[b] = imag[a]! - im;
        real[a] = real[a]! + re; imag[a] = imag[a]! + im;
      }
    }
    for (let k = 0; k <= size / 2; k++) {
      const hz = k * hzPerBin;
      const energy = (real[k]! ** 2 + imag[k]! ** 2) * (k === 0 || k === size / 2 ? 1 : 2);
      if (k > 0) {
        totalEnergy += energy;
        if (hz > 4000) highEnergy += energy;
        weightedEnergy += energy * hz;
      }
      const row = Math.min(DIAGNOSIS_SPECTRUM_ROWS - 1, Math.floor(hz * DIAGNOSIS_SPECTRUM_ROWS / DIAGNOSIS_PLOT_MAX_HZ));
      if (hz <= DIAGNOSIS_PLOT_MAX_HZ) {
        const index = column * DIAGNOSIS_SPECTRUM_ROWS + row;
        // Hann coherent gain is 1/2; compensate the one-sided amplitude as well.
        const amplitude = Math.sqrt((real[k]! ** 2 + imag[k]! ** 2)) * (k === 0 || k === size / 2 ? 2 : 4) / size;
        const db = 20 * Math.log10(Math.max(amplitude, 0.00001));
        const previous = spectrumDb[index]!;
        if (Number.isNaN(previous) || db > previous) spectrumDb[index] = db;
      }
    }
  }
  return { wav, sampleRate, channels, sampleCount, duration, peak, rms: Math.sqrt(sum / sampleCount), clippedSamples,
    spectralCentroidHz: totalEnergy ? weightedEnergy / totalEnergy : 0,
    energyAbove4kRatio: totalEnergy ? highEnergy / totalEnergy : 0, minimum, maximum, spectrumDb };
}

/** Origin is capture start, not speech onset. Never stretch a shorter clip to fill a longer axis. */
export function diagnosisTrackWidth(duration: number, axisSeconds: number, chartWidth: number): number {
  return axisSeconds > 0 ? Math.max(0, Math.min(chartWidth, duration / axisSeconds * chartWidth)) : 0;
}
