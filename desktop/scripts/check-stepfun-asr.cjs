// Explicit live diagnostic: uses the local saved key without printing it.
// Sends only the bundled synthetic "Test connection." audio to the configured StepFun endpoint.
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { build } = require("esbuild");
const desktop = resolve(__dirname, "..");
async function main() {
  const { settings } = JSON.parse(readFileSync(resolve(desktop, "../.qingshuo-data/qingshuo.json"), "utf8"));
  const endpoint = new URL(settings.asrBaseUrl);
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "api.stepfun.com" || endpoint.pathname.replace(/\/+$/, "") !== "/v1/audio/asr/sse") {
    throw new Error("Saved ASR is not the StepFun HTTPS SSE endpoint; configure it in the desktop app first.");
  }
  if (!settings.asrApiKey?.trim()) throw new Error("No saved ASR key. Save it locally in the desktop app.");
  const bundle = await build({
    stdin: { contents: 'export { requestStepFunAsr } from "./src/main/stepfun-asr"; export { asrProbePcm } from "./src/main/asr-probe-transport"; export { withModelDeadline } from "./src/main/model-transport";', resolveDir: desktop, loader: "ts" },
    bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
  });
  const { requestStepFunAsr, asrProbePcm, withModelDeadline } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
  const pcm = asrProbePcm();
  const wav = Buffer.alloc(44 + pcm.length * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(pcm.length * 2, 40);
  for (let i = 0; i < pcm.length; i++) wav.writeInt16LE(pcm[i], 44 + i * 2);
  const started = Date.now();
  let result;
  try {
    const text = await withModelDeadline(15000, undefined, signal => requestStepFunAsr({ url: endpoint.toString(), apiKey: settings.asrApiKey, model: settings.asrModel, language: settings.language, wav, signal }));
    result = { ok: Boolean(text.trim()), detail: text.trim() ? "Configured model accepted WAV and returned a final nonempty SSE transcript." : "Model returned an empty final transcript." };
  } catch (error) {
    let detail = error instanceof Error ? error.message : String(error);
    for (const key of [settings.asrApiKey, settings.asrApiKey.trim()]) if (key) detail = detail.split(key).join("[redacted]").split(encodeURIComponent(key)).join("[redacted]");
    result = { ok: false, detail };
  }
  const report = { checkedAt: new Date().toISOString(), model: settings.asrModel, ...result, elapsedMs: Date.now() - started, scope: "Synthetic speech through saved StepFun model; excludes microphone, polishing and caret insertion." };
  writeFileSync(resolve(desktop, "frontend-review/stepfun-live-acceptance-2026-10-29.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!result.ok) process.exitCode = 1;
}
main().catch(() => { console.error("Live ASR check could not start. Check the saved local configuration and installed dependencies."); process.exitCode = 1; });
