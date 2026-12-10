import { createRequire } from "node:module";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const fixtureDir = process.argv[2];
if (!fixtureDir) throw new Error("Pass a temporary directory containing copied baseline recordings (never the managed user-data store)");
if (resolve(fixtureDir).includes(".qingshuo-data")) throw new Error("Only copied temporary fixtures are allowed");
const require = createRequire(join(root, "desktop/package.json"));
const { buildSync } = require("esbuild");
const moduleFile = join(fixtureDir, "quiet-audio-offline.mjs");
buildSync({ entryPoints: [join(root, "desktop/src/main/quiet-audio.ts")], bundle: true, platform: "node", format: "esm", outfile: moduleFile });
const { renderQuietAudio, QuietAudioProcessor } = await import(pathToFileURL(moduleFile));
// Fail closed: pure DSP is the only production entry point used here.
globalThis.fetch = () => { throw new Error("Network forbidden in offline audio regression"); };
const rms = values => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length);
const dbRatio = (a, b) => 20 * Math.log10(a / b);
const flat = frames => Int16Array.from(frames.flatMap(frame => Array.from(frame)));
const windowRms = pcm => Array.from({ length: Math.ceil(pcm.length / 320) }, (_, i) => rms(pcm.subarray(i * 320, (i + 1) * 320)));
const clipping = pcm => ({ rails: pcm.filter(v => v === -32768 || v === 32767).length, limiter: pcm.filter(v => Math.abs(v) >= 29204).length });
const results = [];
for (const id of readdirSync(fixtureDir).filter(name => /^[0-9a-f-]{36}$/.test(name))) {
  const meta = JSON.parse(readFileSync(join(fixtureDir, id, "metadata.json"), "utf8"));
  const time = new Date(meta.createdAt).toLocaleTimeString("en-GB", { timeZone: "Asia/Shanghai", hour12: false });
  if (!["09:54:28", "09:55:42", "09:56:29", "09:58:55"].includes(time)) throw new Error(`Unexpected recording ${time}`);
  const wav = readFileSync(join(fixtureDir, id, "raw.wav"));
  if (wav.readUInt32LE(24) !== 16000 || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16) throw new Error("PCM16 mono 16k required");
  const input = Int16Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2));
  const streamed = flat(renderQuietAudio([input], "highpass-gain", true).frames);
  const fixed = flat(renderQuietAudio([input], "highpass-fixed", true, 16).frames);
  const unity = flat(renderQuietAudio([input], "highpass-fixed", true, 0).frames);
  const rawWindows = windowRms(input), streamWindows = windowRms(streamed), fixedWindows = windowRms(fixed), unityWindows = windowRms(unity);
  const gains = rawWindows.map((v, i) => v ? dbRatio(streamWindows[i], v) : NaN).filter(Number.isFinite);
  // A reproducible level-contrast proxy, NOT a measured clean-speech/noise SNR.
  // Freeze top/bottom 20% window indices using raw PCM; do not reselect after DSP.
  const order = rawWindows.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const count = Math.max(1, Math.floor(order.length * 0.2));
  const noise = order.slice(0, count).map(v => v[1]), speech = order.slice(-count).map(v => v[1]);
  const contrast = windows => dbRatio(rms(speech.map(i => windows[i])), rms(noise.map(i => windows[i])));
  const stateProcessor = new QuietAudioProcessor("highpass-gain"), windowGains = [];
  for (let offset = 0; offset < input.length; offset += 320) {
    stateProcessor.push(input.subarray(offset, offset + 320));
    if (offset + 320 <= input.length) windowGains.push(stateProcessor.snapshot().gainDb);
  }
  if (input.length % 320) { stateProcessor.finish(); windowGains.push(stateProcessor.snapshot().gainDb); }
  else stateProcessor.finish();
  const streamGain = windowGains.reduce((sum, gain) => sum + gain, 0) / windowGains.length;
  const streamRmsGain = dbRatio(rms(streamed), rms(input));
  const streamClips = clipping(streamed), fixedClips = clipping(fixed);
  const result = { id, time, samples: input.length, streamGainDb: streamGain, streamRmsGainDb: streamRmsGain, streamWindowMinDb: Math.min(...windowGains), streamWindowMaxDb: Math.max(...windowGains), streamEffectiveWindowMinDb: Math.min(...gains), streamEffectiveWindowMaxDb: Math.max(...gains), streamRailSamples: streamClips.rails, streamLimiterSamples: streamClips.limiter,
    fixedGainDb: dbRatio(rms(fixed), rms(input)), fixedContrastChangeDb: contrast(fixedWindows) - contrast(rawWindows), fixedVsHighpassContrastChangeDb: contrast(fixedWindows) - contrast(unityWindows), fixedRailSamples: fixedClips.rails, fixedLimiterSamples: fixedClips.limiter, fixedLimiterPercent: fixedClips.limiter / input.length * 100,
    snrNote: time === "09:56:29" ? "Silence: no speech SNR is defined; contrast is only idle-noise dynamics" : "Raw-aligned top/bottom 20% 20-ms RMS-window contrast proxy; not ground-truth SNR" };
  if (time === "09:58:55" && Math.abs(streamGain - 16) > 2 || time === "09:56:29" && Math.abs(streamGain - 26.4) > 2) throw new Error(`STREAM MISMATCH: ${JSON.stringify(result)}`);
  if (fixedClips.limiter / input.length > 0.0005) throw new Error(`FIXED CLIPPING LIMIT: ${JSON.stringify(result)}`);
  results.push(result);
}
if (results.length !== 4) throw new Error("Exactly four approved copied fixtures are required");
results.sort((a, b) => a.time.localeCompare(b.time));
writeFileSync(join(fixtureDir, "results.json"), JSON.stringify({ method: "DSP average/range: arithmetic mean/min/max of the production processor gainDb at each 320-sample window end (short tail included); acoustic RMS output/input reported separately. PCM rails and -1dBFS limiter contacts counted separately. Contrast proxy uses frozen raw-window groups, not ground-truth SNR.", results }, null, 2));
console.table(results.map(({ time, streamGainDb, streamWindowMinDb, streamWindowMaxDb, streamRailSamples, streamLimiterSamples, fixedContrastChangeDb, fixedVsHighpassContrastChangeDb, fixedRailSamples, fixedLimiterPercent }) => ({ time, streamGainDb, streamWindowMinDb, streamWindowMaxDb, streamRailSamples, streamLimiterSamples, fixedContrastChangeDb, fixedVsHighpassContrastChangeDb, fixedRailSamples, fixedLimiterPercent })));
