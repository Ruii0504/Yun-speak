import type { DiagnosisAudioLevels, DiagnosisPhoneStageMetrics } from "../shared/recognition-diagnostics";

export const PCM_RATE = 16000;
export const WAV_HEADER_BYTES = 44;
export const MIN_NATIVE_RATE = 8000;
export const MAX_NATIVE_RATE = 96000;

export function levels(frames: Int16Array[], gainDb: number): DiagnosisAudioLevels {
  let peak = 0, squares = 0, samples = 0, clippedSamples = 0;
  for (const frame of frames) for (const sample of frame) {
    peak = Math.max(peak, Math.abs(sample));
    squares += sample * sample;
    samples++;
    if (sample === -32768 || sample === 32767) clippedSamples++;
  }
  return { peak: peak / 32768, rms: Math.sqrt(squares / samples) / 32768, gainDb, clippedSamples };
}

export function wav(frames: Int16Array[], samples: number, sampleRate = PCM_RATE): Buffer {
  const dataBytes = samples * 2, buffer = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
  buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + dataBytes, 4); buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24); buffer.writeUInt32LE(sampleRate * 2, 28); buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34); buffer.write("data", 36); buffer.writeUInt32LE(dataBytes, 40);
  let offset = WAV_HEADER_BYTES;
  for (const frame of frames) for (const sample of frame) { buffer.writeInt16LE(sample, offset); offset += 2; }
  return buffer;
}

/** Validates only the canonical PCM WAV written by this store, not arbitrary imports. */
export function validWav(buffer: Buffer, samples: number, sampleRate = PCM_RATE): boolean {
  return samples > 0 && buffer.length === WAV_HEADER_BYTES + samples * 2 && buffer.toString("latin1", 0, 4) === "RIFF" &&
    buffer.readUInt32LE(4) === buffer.length - 8 && buffer.toString("latin1", 8, 16) === "WAVEfmt " &&
    buffer.readUInt32LE(16) === 16 && buffer.readUInt16LE(20) === 1 && buffer.readUInt16LE(22) === 1 &&
    buffer.readUInt32LE(24) === sampleRate && buffer.readUInt32LE(28) === sampleRate * 2 && buffer.readUInt16LE(32) === 2 &&
    buffer.readUInt16LE(34) === 16 && buffer.toString("latin1", 36, 40) === "data" && buffer.readUInt32LE(40) === samples * 2;
}

export function matchesWav(frames: Int16Array[], samples: number, buffer: Buffer): boolean {
  if (buffer.length !== WAV_HEADER_BYTES + samples * 2) return false;
  let offset = WAV_HEADER_BYTES;
  for (const frame of frames) for (const sample of frame) {
    if (buffer.readInt16LE(offset) !== sample) return false;
    offset += 2;
  }
  return true;
}

/** Centered windowed sinc for offline comparison only. No filter delay in the aligned copy. */
export function alignNativePcm(frames: Int16Array[], samples: number, rate: number): Int16Array {
  const input = new Int16Array(samples);
  let offset = 0;
  for (const frame of frames) { input.set(frame, offset); offset += frame.length; }
  const output = new Int16Array(Math.max(1, Math.round(samples * PCM_RATE / rate)));
  const phases = 256, radius = 48, width = radius * 2 + 1;
  const cutoff = 0.45 * Math.min(1, PCM_RATE / rate);
  const kernels = Array.from({ length: phases }, (_, phase) => Float64Array.from({ length: width }, (_, i) => {
    const x = i - radius - phase / phases;
    if (Math.abs(x) >= radius) return 0;
    const angle = 2 * Math.PI * cutoff * x;
    return 2 * cutoff * (angle === 0 ? 1 : Math.sin(angle) / angle) * (0.5 + 0.5 * Math.cos(Math.PI * x / radius));
  }));
  for (let i = 0; i < output.length; i++) {
    const position = i * rate / PCM_RATE, base = Math.floor(position);
    const kernel = kernels[Math.floor((position - base) * phases)]!;
    let sum = 0, weight = 0;
    const left = Math.max(-radius, -base), right = Math.min(radius, samples - 1 - base);
    for (let j = left; j <= right; j++) {
      const coefficient = kernel[j + radius]!;
      sum += input[base + j]! * coefficient;
      weight += coefficient;
    }
    output[i] = Math.max(-32768, Math.min(32767, Math.round(weight ? sum / weight : 0)));
  }
  return output;
}

const FFT_SIZE = 1024;
const WINDOW = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)));
const COS = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.cos(2 * Math.PI * i / FFT_SIZE));
const SIN = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / FFT_SIZE));
const REVERSED = Uint16Array.from({ length: FFT_SIZE }, (_, i) => {
  let reversed = 0;
  for (let n = FFT_SIZE; n > 1; n >>= 1, i >>= 1) reversed = (reversed << 1) | (i & 1);
  return reversed;
});

export function stageMetrics(frames: Int16Array[], sampleCount: number, gainDb: number): DiagnosisPhoneStageMetrics {
  const result = { ...levels(frames, gainDb), sampleCount, sampleRate: PCM_RATE, spectralCentroidHz: 0, energyAbove4kRatio: 0 };
  if (!result.peak) return result;
  const block = new Int16Array(FFT_SIZE), real = new Float64Array(FFT_SIZE), imag = new Float64Array(FFT_SIZE);
  let total = 0, weighted = 0, high = 0;
  function accumulate(length: number) {
    if (length < 2) return;
    let mean = 0;
    for (let n = 0; n < length; n++) mean += block[n]!;
    mean /= length;
    imag.fill(0);
    for (let n = 0; n < FFT_SIZE; n++) {
      // Use a centered segment of the Hann window for a partial tail before zero padding.
      real[REVERSED[n]!] = n < length ? (block[n]! - mean) * WINDOW[n + Math.floor((FFT_SIZE - length) / 2)]! : 0;
    }
    for (let size = 2; size <= FFT_SIZE; size *= 2) {
      const half = size / 2, stride = FFT_SIZE / size;
      for (let start = 0; start < FFT_SIZE; start += size) for (let k = 0; k < half; k++) {
        const i = start + k, j = i + half;
        const c = COS[k * stride]!, s = SIN[k * stride]!;
        const r = c * real[j]! - s * imag[j]!, m = s * real[j]! + c * imag[j]!;
        real[j] = real[i]! - r; imag[j] = imag[i]! - m;
        real[i] = real[i]! + r; imag[i] = imag[i]! + m;
      }
    }
    for (let k = 1; k <= FFT_SIZE / 2; k++) {
      const hz = k * PCM_RATE / FFT_SIZE;
      // One-sided power spectrum: Nyquist has no distinct negative-frequency partner.
      const power = (real[k]! ** 2 + imag[k]! ** 2) * (k === FFT_SIZE / 2 ? 1 : 2);
      total += power; weighted += power * hz;
      if (hz > 4000) high += power;
    }
  }
  let used = 0;
  for (const frame of frames) for (const sample of frame) {
    block[used++] = sample;
    if (used === FFT_SIZE) { accumulate(used); used = 0; }
  }
  accumulate(used);
  if (total) {
    result.spectralCentroidHz = Math.min(PCM_RATE / 2, weighted / total);
    result.energyAbove4kRatio = high / total;
  }
  return result;
}
