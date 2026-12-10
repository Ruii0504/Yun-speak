// Explicit acceptance check for the user-supplied quiet recording.
// Uses the saved StepFun key without printing it; all results stay in voice/desktop.
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { build } = require("esbuild");
const desktop = resolve(__dirname, "..");
const review = resolve(desktop, "frontend-review/quiet-voice");
const reference = "周五出门前还有几件事，先提前网上值个机，然后收拾个大的托运行李箱，再把机场停车位订了。哦对，停车位得先订，那个便宜的车位老是一下就没了。哎，行李箱不用那么大，就去两晚，带个登机箱就够了。";
const normalize = s => Array.from(s.normalize("NFKC").replace(/[\p{P}\p{S}\s]/gu, ""));
function cer(text) {
  const a = normalize(reference), b = normalize(text); let row = b.map((_,i) => i + 1); row.unshift(0);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]+1,next[j-1]+1,row[j-1]+(a[i-1]===b[j-1]?0:1)); row = next; }
  return { edits: row[b.length], referenceChars: a.length, rate: row[b.length] / a.length };
}
async function main() {
  if (!process.argv.includes("--allow-upload-user-recording")) throw new Error("Requires explicit user permission to upload the sample recording to StepFun.");
  const { settings } = JSON.parse(readFileSync(resolve(desktop,"../.qingshuo-data/qingshuo.json"),"utf8"));
  const endpoint = new URL(settings.asrBaseUrl);
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "api.stepfun.com" || endpoint.pathname.replace(/\/+$/, "") !== "/v1/audio/asr/sse" || !settings.asrApiKey?.trim()) throw new Error("Configure the saved StepFun HTTPS SSE endpoint and key first.");
  const bundle = await build({ stdin: {contents:'export { requestStepFunAsr } from "./src/main/stepfun-asr";',resolveDir:desktop,loader:"ts"},bundle:true,platform:"node",format:"esm",write:false,logLevel:"silent" });
  const { requestStepFunAsr } = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64"));
  const report = { checkedAt:new Date().toISOString(), model:settings.asrModel, scope:"Same user recording: original vs quiet enhancement; no reference text, prompt or hotwords sent to ASR. Does not test live microphone capture.", reference, variants:[] };
  for (const [name,file] of [["original","sample-original-16k.wav"],["enhanced","sample-enhanced.wav"]]) {
    const started=Date.now();
    try {
      const text=await requestStepFunAsr({url:endpoint.toString(),apiKey:settings.asrApiKey,model:settings.asrModel,language:settings.language,wav:readFileSync(resolve(review,file)),signal:AbortSignal.timeout(60000)});
      report.variants.push({name,ok:true,text,cer:cer(text),elapsedMs:Date.now()-started});
    } catch(error) {
      let detail=error instanceof Error?error.message:String(error);
      for(const key of [settings.asrApiKey,settings.asrApiKey.trim()])if(key)detail=detail.split(key).join("[redacted]");
      report.variants.push({name,ok:false,detail,elapsedMs:Date.now()-started});
    }
    writeFileSync(resolve(review,"stepfun-comparison.json"),JSON.stringify(report,null,2));
  }
  console.log(JSON.stringify(report,null,2));
  if(report.variants.some(v=>!v.ok)) process.exitCode=1;
}
main().catch(()=>{console.error("Quiet voice check could not start. Verify the local configuration and generated sample files.");process.exitCode=1;});
