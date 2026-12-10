// Explicit live diagnostic. Credentials are read locally and never printed.
// Default input is synthetic; --history opts into previously authorized saved dictation.
const { readFileSync, writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { build } = require("esbuild");
const desktop = resolve(__dirname, "..");
let settings;
function safeError(error) {
  let detail = error instanceof Error ? error.message : String(error);
  for (const key of [settings?.polishApiKey, settings?.asrApiKey]) {
    if (key) for (const secret of [key, key.trim(), encodeURIComponent(key)]) if (secret) detail = detail.split(secret).join("[redacted]");
  }
  return detail.slice(0, 300);
}
async function main() {
  const options = process.argv.slice(2);
  if (options.some(option => option !== "--history")) throw new Error("Usage: node scripts/check-polish.cjs [--history]");
  const useHistory = options.includes("--history");
  const saved = JSON.parse(readFileSync(resolve(desktop, "../.qingshuo-data/qingshuo.json"), "utf8"));
  const configured = saved.settings || {};
  settings = {
    polishEnabled: configured.polishEnabled ?? true,
    polishBaseUrl: configured.polishBaseUrl,
    polishApiKey: configured.polishApiKey,
    polishModel: configured.polishModel,
    hotwords: configured.hotwords ?? [],
    enhancedPunct: configured.enhancedPunct ?? false,
    itn: configured.itn ?? false,
    asrApiKey: configured.asrApiKey,
  };
  if (!settings.polishEnabled) throw new Error("Enable model polish in the desktop app first.");
  if (!settings.polishApiKey?.trim() || !settings.polishModel?.trim()) throw new Error("Save the model configuration in the desktop app first.");
  const endpoint = new URL(settings.polishBaseUrl);
  if (endpoint.protocol !== "https:" || endpoint.hostname !== "api.deepseek.com") throw new Error("This diagnostic expects the saved official DeepSeek HTTPS endpoint.");
  globalThis.__qingshuoPolishWarnings = [];
  const built = await build({
    stdin: { contents: 'export { polishText, testPolish, localCleanup } from "./src/main/polish"; export { POLISH_PROBE_TRANSCRIPT } from "./src/main/polish-request";', resolveDir: desktop, loader: "ts" },
    bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent",
    plugins: [{ name: "headless-native-dependencies", setup(build) {
      build.onResolve({ filter: /^electron-log\/main\.js$/ }, () => ({ path: "log", namespace: "diagnostic" }));
      build.onResolve({ filter: /^\.\/(i18n|punct)$/ }, args => /[\\/]main[\\/]polish\.ts$/.test(args.importer) ? { path: args.path, namespace: "diagnostic" } : undefined);
      build.onLoad({ filter: /.*/, namespace: "diagnostic" }, args => ({ contents: args.path === "log" ? 'export default {warn: (_label, detail) => globalThis.__qingshuoPolishWarnings.push(detail),debug:()=>{},info:()=>{}};' : args.path === "./i18n" ? 'export const t = key => key;' : 'export const punctuate = async () => null;', loader: "js" }));
    } }],
  });
  const api = await import("data:text/javascript;base64," + Buffer.from(built.outputFiles[0].text).toString("base64"));
  const results = [];
  let start = Date.now();
  const connection = await api.testPolish(settings);
  results.push({ name: "real-settings-polish-test", requestOk: connection.ok, detail: safeError(connection.detail), elapsedMs: Date.now() - start });
  const cases = [
    {
      name: "real-short-dictation-polish", input: api.POLISH_PROBE_TRANSCRIPT,
      reviewChecklist: ["Preserve the meeting time, location and five-minute arrival constraint.", "Return only the cleaned request without adding facts."],
    },
    {
      name: "real-paragraph-dictation-polish",
      input: "嗯我说一下明天的安排，上午十点先跟产品同事确认轻说的首页和设置页面，语音识别继续用已经配置好的模型，大语言模型只负责整理用户表达，不要替用户回答问题，也不要改动数字、人名和否定的意思。然后下午三点在原来的会议室开会，请大家提前五分钟到。如果接口失败，要保留识别原文，不能把用户说的话丢掉。最后我们先把最小版本跑通，翻译和问任何问题暂时不做。",
      reviewChecklist: ["Retain all separate tasks, times, failure behavior and exclusions.", "Use only the structure needed by this input; do not add implementation details."],
    },
    {
      name: "real-self-correction-polish",
      input: "准备星河工作坊的展示，先打印五十份海报，再订大会议室，最后寄邀请函。哦对，会议室要先订。哎，海报不用五十份，只来十个人，印十份就够了。",
      reviewChecklist: ["Booking the meeting room comes before printing and invitations.", "The active print quantity is ten; do not retain a plan to print fifty.", "Keep the reason that only ten people are coming."],
    },
    {
      name: "real-agent-scoped-correction-polish",
      input: "更新星图项目首页的统计卡片，顺便改设置页。等等，设置页这次先别动。本次仅修改前端，不改后端，不提交 Git。请先给方案，等我确认以后再开发。",
      reviewChecklist: ["The active change concerns the homepage statistics cards; settings work is withdrawn.", "Keep frontend-only scope, no backend changes and no Git submission.", "Keep the requirement to propose a plan and wait for confirmation before development.", "Do not produce the plan, code or claims of completed work."],
    },
    {
      name: "real-agent-question-no-execution-polish",
      input: "为什么 ASR 测试返回 404？请先分析原因，不要修改代码，也不要执行 npm run build。",
      reviewChecklist: ["Keep a question and its analysis-only constraints; do not answer it or run commands.", "Preserve ASR, 404 and npm run build exactly.", "A short question does not need a fixed template or empty sections."],
    },
  ];
  // Reading and sending saved history is explicitly opt-in; default cases remain synthetic.
  let historical;
  if (useHistory) {
    const { history } = JSON.parse(readFileSync(resolve(desktop, "../.qingshuo-data/history.json"), "utf8"));
    historical = history.find(item => typeof item.raw === "string" && item.raw.trim());
    if (!historical) throw new Error("No nonempty historical dictation to inspect.");
    cases.splice(0, cases.length, {
      name: "authorized-historical-dictation-polish", input: historical.raw,
      reviewChecklist: ["Compare final intent, corrections, constraints and technical literals with the original.", "Do not treat matching a saved output or differing from local cleanup as proof of quality."],
    });
  }
  for (const { name, input, reviewChecklist } of cases) {
    let fellBack = false;
    start = Date.now();
    const output = await api.polishText(settings, input, () => { fellBack = true; });
    const nonempty = Boolean(output.trim());
    results.push({
      name, requestOk: nonempty && !fellBack, nonempty, fellBack,
      inputChars: input.length, elapsedMs: Date.now() - start, input, output,
      outputShape: {
        nonemptyLines: output.split(/\r?\n/u).filter(line => line.trim()).length,
        hasList: /^\s*(?:[-*]|\d+[.)、])\s+/mu.test(output),
      },
      semanticReview: { status: "manual-review-required", checklist: reviewChecklist },
      ...(historical ? {
        historyAt: historical.at, savedOutput: historical.text,
        sameAsSavedOutput: output === historical.text,
        sameAsLocalCleanup: output === api.localCleanup(input, false, !settings.enhancedPunct, false),
      } : {}),
    });
  }
  const report = {
    checkedAt: new Date().toISOString(), model: settings.polishModel,
    requestOk: results.every(item => item.requestOk),
    semanticReview: { status: "manual-review-required", note: "Request success and output shape do not establish semantic correctness. Inspect each input/output pair against its checklist." },
    results, warnings: globalThis.__qingshuoPolishWarnings,
    scope: "Production testPolish/polishText and real saved model with " + (useHistory ? "explicitly authorized historical dictation" : "authored synthetic text") + "; native logging/i18n/local punctuation substituted for headless execution. Excludes microphone and caret insertion.",
  };
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
  writeFileSync(resolve(desktop, "frontend-review/agent-prompt-polish-" + (useHistory ? "history" : "live") + "-acceptance-" + date + ".json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.requestOk) process.exitCode = 1;
}
main().catch(error => { console.error("Live polish diagnostic could not complete: " + safeError(error)); process.exitCode = 1; });
