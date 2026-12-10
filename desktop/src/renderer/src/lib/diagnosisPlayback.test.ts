import { describe, expect, it, vi } from "vitest";
import { analyzeDiagnosisWav, DIAGNOSIS_SPECTRUM_ROWS, diagnosisTrackWidth, DiagnosisPlayback } from "./diagnosisPlayback";

function wav(sampleRate: number, samples: number, sample: (i: number) => number, floating = false) {
  const bytes = floating ? 4 : 2;
  const buffer = new ArrayBuffer(44 + samples * bytes);
  const view = new DataView(buffer);
  view.setUint32(0, 0x52494646); // RIFF
  view.setUint32(4, buffer.byteLength - 8, true);
  view.setUint32(8, 0x57415645); // WAVE
  view.setUint32(12, 0x666d7420); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, floating ? 3 : 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytes, true);
  view.setUint16(32, bytes, true);
  view.setUint16(34, bytes * 8, true);
  view.setUint32(36, 0x64617461); // data
  view.setUint32(40, samples * bytes, true);
  for (let i = 0; i < samples; i++) {
    if (floating) view.setFloat32(44 + i * bytes, sample(i), true);
    else view.setInt16(44 + i * bytes, sample(i), true);
  }
  return buffer;
}

const tone = (rate: number, hz: number) => wav(rate, rate / 2, i => Math.round(16384 * Math.sin(i * 2 * Math.PI * hz / rate)));

describe("diagnostic WAV analysis", () => {
  it("uses the source sample rate and duration, and leaves a shorter track unstretched on the common axis", () => {
    const clip = analyzeDiagnosisWav(tone(48_000, 1000));
    expect(clip).toMatchObject({ channels: 1, sampleRate: 48_000, sampleCount: 24_000, duration: 0.5, clippedSamples: 0 });
    expect(clip.peak).toBeCloseTo(0.5, 3);
    expect(clip.rms).toBeCloseTo(0.5 / Math.sqrt(2), 4);
    expect(diagnosisTrackWidth(clip.duration, 2, 640)).toBe(160);
    expect(diagnosisTrackWidth(2, 2, 640)).toBe(640);
    expect(diagnosisTrackWidth(2, 0, 640)).toBe(0);
  });

  it("distinguishes equal-amplitude low and high tones, including in the time-frequency plot", () => {
    const low = analyzeDiagnosisWav(tone(16_000, 1000));
    const high = analyzeDiagnosisWav(tone(16_000, 6000));
    expect(low.spectralCentroidHz).toBeCloseTo(1000, -1);
    expect(high.spectralCentroidHz).toBeCloseTo(6000, -1);
    expect(low.energyAbove4kRatio).toBeLessThan(0.001);
    expect(high.energyAbove4kRatio).toBeGreaterThan(0.999);
    const offset = Math.floor(low.minimum.length / 2) * DIAGNOSIS_SPECTRUM_ROWS;
    expect(low.spectrumDb[offset + 10]).toBeCloseTo(-6.02, 1);
    expect(high.spectrumDb[offset + 60]).toBeCloseTo(-6.02, 1);
    expect(high.spectrumDb[offset + 10]).toBeLessThan(-80);
    expect(Math.min(...low.minimum)).toBeCloseTo(-0.5, 3);
    expect(Math.max(...low.maximum)).toBeCloseTo(0.5, 3);
  });

  it("keeps unmeasurable frequencies empty and does not confuse silence with missing data", () => {
    const clip = analyzeDiagnosisWav(wav(8000, 160, () => 0));
    expect(clip).toMatchObject({ peak: 0, rms: 0, clippedSamples: 0, energyAbove4kRatio: 0, spectralCentroidHz: 0 });
    expect(clip.spectrumDb[20]).toBe(-100);
    expect(clip.spectrumDb[70]).toBeNaN();
  });

  it("counts both PCM16 rails and accepts floating-point recordings", () => {
    const pcm = analyzeDiagnosisWav(wav(8000, 4, i => [-32768, 32767, 0, -16384][i]!));
    expect(pcm).toMatchObject({ peak: 1, clippedSamples: 2 });
    const float = analyzeDiagnosisWav(wav(48_000, 4, i => [0.25, -0.5, 1, 0][i]!, true));
    expect(float).toMatchObject({ sampleRate: 48_000, peak: 1, clippedSamples: 1 });
  });

  it("rejects non-WAV, truncated and non-finite inputs before playback", () => {
    expect(() => analyzeDiagnosisWav(new ArrayBuffer(80))).toThrow("无法读取 WAV");
    expect(() => analyzeDiagnosisWav(tone(16_000, 1000).slice(0, 4000))).toThrow("无法读取 WAV");
    expect(() => analyzeDiagnosisWav(wav(8000, 4, () => NaN, true))).toThrow("无法读取 WAV");
  });

  it("drops unfinished stage/reference reads when released or no longer available", async () => {
    const playback = new DiagnosisPlayback();
    const wavData = tone(16_000, 1000);
    const load = vi.fn(async () => wavData);
    const pending = playback.readWav(load, () => true);
    playback.release();
    await expect(pending).resolves.toBeUndefined();
    await expect(playback.readWav(load, () => false)).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    await expect(playback.readWav(load, () => true)).resolves.toMatchObject({ sampleRate: 16_000 });
  });
});
