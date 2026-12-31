import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Settings } from "../shared/types";
import type { DiagnosisCaptureInput, DiagnosisRecord } from "../shared/recognition-diagnostics";
import { PhoneCaptureReceiver, PHONE_PCM_MAGIC } from "./phone-capture";

const f = vi.hoisted(() => ({ settings: {} as Settings, sessions: [] as any[], history: [] as any[], nextText: "轻声输入内容", replies: [] as string[], delayMs: 0, fail: false, error: null as unknown }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, writeFile: vi.fn(fs.writeFile), rm: vi.fn(fs.rm) };
});
vi.mock("electron", () => ({ app: {getPath: () => "unused"}, BrowserWindow: {}, clipboard:{writeText:vi.fn()}, globalShortcut:{register:vi.fn(),unregister:vi.fn()} }));
vi.mock("electron-log/main.js", () => ({default:{info:vi.fn(),warn:vi.fn(),error:vi.fn()}}));
vi.mock("./escblock", () => ({blockEscape:() => true,unblockEscape:vi.fn()}));
vi.mock("./activeapp", () => ({foregroundPid:()=>0,foregroundWindowKey:vi.fn(()=>"target"),hasPasteTarget:()=>true,isTerminalForeground:()=>false}));
vi.mock("./asr", () => {
  function open(...args: any[]) { const onPartial=typeof args[1]==="function"?args[1]:args[0]?.onPartial; const frames: Int16Array[]=[]; const s={frames,emitPartial:vi.fn((text:string)=>onPartial?.(text)),pushPcm:vi.fn((frame:Int16Array)=>frames.push(frame.slice())),cancel:vi.fn(),finish:vi.fn(async()=>{if(f.delayMs) await new Promise(resolve=>setTimeout(resolve,f.delayMs)); if(f.error)throw f.error; if(f.fail)throw new Error("temporary outage");return f.replies.length ? f.replies.shift()! : f.nextText;})}; f.sessions.push(s); return s; }
  return {pcmToWav:vi.fn(),preconnectAsr:vi.fn(),startOpenAiAsrSession:vi.fn(open),startLocalAsrSession:open,startChatgptAsrSession:open};
});
vi.mock("./seed-asr", async () => {
  const { startLocalAsrSession } = await import("./asr");
  return { startSeedAsr: vi.fn(startLocalAsrSession) };
});
vi.mock("./chunked-asr", () => ({startChunkedOpenAiSession:vi.fn(()=>{const s={frames:[] as Int16Array[],pushPcm:vi.fn((frame:Int16Array)=>s.frames.push(frame)),cancel:vi.fn(),finish:vi.fn(async()=>f.nextText)};f.sessions.push(s);return s;})}));
vi.mock("./chatgpt", () => ({warmChatgpt:vi.fn()}));
vi.mock("./doubao", () => ({ensureBridge:vi.fn(),hasAppKey:()=>false,startDoubaoSession:vi.fn()}));
vi.mock("./hotwords", () => ({correctHotwords:(s:string)=>s}));
vi.mock("./localasr", () => ({isSherpaModel:()=>false,isSherpaModelLoading:()=>false,localModelStatus:()=>({downloaded:true}),onSherpaModelLoaded:vi.fn(),prewarmSherpa:vi.fn()}));
vi.mock("./i18n", () => ({t:vi.fn((s:string)=>s)}));
vi.mock("./mute", () => ({muteForRecording:vi.fn(),unmuteAfterRecording:vi.fn()}));
vi.mock("./paste", () => ({copySelection:vi.fn(async()=>"选择的文字"),pasteText:vi.fn(async()=>true)}));
vi.mock("./polish", () => ({deformatForTerminal:(s:string)=>s,polishText:vi.fn(async(_s:Settings,text:string)=>text),polishTextStrict:vi.fn(),preconnectPolish:vi.fn(),translateText:vi.fn(async()=>"Translated text"),rewriteSelection:vi.fn(async()=>"改写后文字"),usesLlmPolish:(s:Settings)=>s.polishEnabled && !!s.polishBaseUrl.trim()}));
vi.mock("./store", () => ({getSettings:vi.fn(()=>({...f.settings})),setSettings:vi.fn(),addHistory:vi.fn((h:any)=>f.history.push(h)),addHistoryWithStats:vi.fn((h:any)=>f.history.push(h)),addStats:vi.fn(),getHistory:()=>f.history,updateHistoryItem:vi.fn((id:string,patch:any)=>{const h=f.history.find((h:any)=>h.id===id);if(h)Object.assign(h,patch);return h;})}));
vi.mock("./watchedit", () => ({watchPastedText:vi.fn()}));
import { Dictation, createToggleHotkeyHandler } from "./dictation";
import { MicrophoneTestState } from "./microphone-test-state";
import { foregroundWindowKey } from "./activeapp";
import { addHistoryWithStats, getSettings, setSettings } from "./store";
import { t as i18nT } from "./i18n";
import { unblockEscape } from "./escblock";
import { watchPastedText } from "./watchedit";
import { startChunkedOpenAiSession } from "./chunked-asr";
import { polishText, polishTextStrict, preconnectPolish, rewriteSelection, translateText } from "./polish";
import { pcmToWav, preconnectAsr } from "./asr";
import { copySelection, pasteText } from "./paste";
import { app, clipboard } from "electron";
import log from "electron-log/main.js";
import { renderQuietAudio, QuietRecognitionError } from "./quiet-audio";

const tone = (peak=80,n=16000) => Int16Array.from({length:n},(_,i)=>Math.round(peak*Math.sin(2*Math.PI*1000*i/16000)));
const desktopTone = (peak=80,n=16000) => { const pre = Math.min(4800, n); const body = tone(peak, n - pre); const result = new Int16Array(n); result.set(body, pre); return result; };

/** Exercise the same start/PCM/drain/stop ownership handoff used by index.ts, without opening a device. */
function phoneProtocolFixture() {
  const messages: Record<string, unknown>[] = [];
  let active = false;
  let opening: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const receiver = new PhoneCaptureReceiver({
    diagnosisConsent: () => d.diagnosisConsent(),
    evidence: value => d.remoteCaptureEvidence(value),
    isBusy: () => d.isBusy() || active,
    start: capture => {
      active = true;
      const starting = d.start(true);
      d.remoteCaptureStarted(capture);
      opening = starting;
      return starting;
    },
    pcm: (frame, sequence) => { if (active) d.remoteCapturePcm(frame, sequence); },
    drained: (samples, firstFrameMs, timing) => d.remoteCaptureDrained(samples, firstFrameMs, timing),
    stop: () => {
      stopping = (async () => {
        try { await d.stop(); if (!d.isBusy()) active = false; }
        catch (error) { if (active) { active = false; d.cancel(); } throw error; }
      })();
      return stopping;
    },
    cancel: () => { if (active) { active = false; d.cancel(); } },
    send: message => messages.push(message),
  });
  return {
    receiver,
    messages,
    control: (message: unknown) => receiver.message(Buffer.from(JSON.stringify(message)), false),
    pcm: (id: number, sequence: number, frame: Int16Array) => {
      const packet = Buffer.alloc(16 + frame.length * 2);
      packet.writeUInt32LE(PHONE_PCM_MAGIC, 0); packet.writeUInt32LE(id, 4);
      packet.writeUInt32LE(sequence, 8); packet.writeUInt32LE(frame.length, 12);
      frame.forEach((sample, index) => packet.writeInt16LE(sample, 16 + index * 2));
      receiver.message(packet, true);
    },
    waitStarted: async () => { if (!opening) throw new Error("Phone start was not dispatched"); await opening; },
    waitStopped: async () => { if (!stopping) throw new Error("Phone stop was not dispatched"); await stopping; },
  };
}

function phoneStartMessage(id: number) {
  return {
    type: "start", protocol: 2, id, sampleRate: 16000, contextSampleRate: 48000, capturePolicy: "raw-pcm",
    quietMode: false, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    streamReadyMs: 353,
    trackSettings: { sampleRate: 48000, channelCount: 1, echoCancellation: false,
      noiseSuppression: false, autoGainControl: false },
  };
}

async function startPhoneCapture(phone: ReturnType<typeof phoneProtocolFixture>, id: number): Promise<void> {
  phone.control(phoneStartMessage(id));
  await phone.waitStarted();
}

async function sendPhoneRecording(phone: ReturnType<typeof phoneProtocolFixture>, audio: Int16Array, id: number,
  duringSpeech?: () => Promise<void>): Promise<Int16Array[]> {
  const frames: Int16Array[] = [];
  for (let offset = 0; offset < audio.length; offset += 320) {
    const frame = audio.subarray(offset, Math.min(offset + 320, audio.length));
    if (offset + frame.length === audio.length) {
      await vi.advanceTimersByTimeAsync(1000);
      phone.control({ type: "stop-request", id });
      expect(phone.receiver.active).toBe(true);
    }
    phone.pcm(id, frames.length + 1, frame);
    frames.push(frame.slice());
    if (frames.length === 35 && duringSpeech) await duringSpeech();
  }
  phone.control({ type: "stop", id, frames: frames.length, samples: audio.length,
    firstFrameMs: 514, phoneDrainMs: 20, phoneDeliveryMs: 30 });
  await phone.waitStopped();
  expect(phone.receiver.active).toBe(false);
  return frames;
}
let d: Dictation;
let send: ReturnType<typeof vi.fn>;
const broadcast = vi.fn();
const openModelSettings = vi.fn();
let showToast = vi.fn((_title: string, _body: string, _action?: { label: string; run: () => void }, _durationMs?: number) => {});
let drain = vi.fn(async () => {});
let saveDiagnosis = vi.fn(async (_value: unknown) => ({ id: "diagnosis-test", source: "desktop", durationMs: 1000 }) as DiagnosisRecord);
let discardDiagnosis = vi.fn(async (_id: string) => {});
beforeEach(() => {
  vi.useFakeTimers();vi.setSystemTime(10000);vi.clearAllMocks();f.sessions=[];f.history=[];f.fail=false;f.error=null;f.nextText="轻声输入内容";f.replies=[];f.delayMs=0;
  f.settings={asrProvider:"openai",asrBaseUrl:"https://example.test",asrModel:"stepaudio-3-asr-max",quietMode:true,minRecordMs:300,autoPaste:false,autoLearn:false,keepFailedAudio:false,hotkeyHold:"RightCtrl",translationTargetLanguage:"ja",hotkeyMode:"toggle",polishModel:"test-model",polishBaseUrl:"https://example.test"} as Settings;
  vi.mocked(getSettings).mockReset().mockImplementation(()=>({...f.settings}));
  vi.mocked(i18nT).mockReset().mockImplementation((s:string)=>s);
  vi.mocked(addHistoryWithStats).mockReset().mockImplementation((h:any)=>f.history.push(h));
  vi.mocked(polishText).mockReset().mockImplementation(async(_s:Settings,text:string)=>text);
  vi.mocked(polishTextStrict).mockReset().mockResolvedValue("Cleaned text");
  vi.mocked(copySelection).mockReset().mockImplementation(async()=>"选择的文字");
  vi.mocked(watchPastedText).mockReset();
  vi.mocked(foregroundWindowKey).mockReset().mockImplementation(()=>"target");
  send=vi.fn();showToast=vi.fn((_title: string, _body: string, _action?: { label: string; run: () => void }, _durationMs?: number) => {});drain=vi.fn(async()=>{});
  saveDiagnosis=vi.fn(async (_value: unknown)=>({id:"diagnosis-test",source:"desktop",durationMs:1000}) as DiagnosisRecord);
  discardDiagnosis=vi.fn(async (_id: string)=>{});
  d=new Dictation({recorder:()=>({webContents:{send,isLoading:()=>false},isDestroyed:()=>false}) as any,drainRecorder:drain,saveDiagnosis,discardDiagnosis,broadcast,pushSettings:vi.fn(),showToast,openModelSettings});
});
afterEach(()=>vi.useRealTimers());

describe("hold dictation after mode cleanup", () => {
  it("captures quiet speech, sends one complete recording on release and stays idle", async()=>{
    await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);
    expect(f.sessions).toHaveLength(1);
    expect(send).toHaveBeenCalledWith("recorder:start",expect.objectContaining({quietMode:true,captureToken:expect.any(Number)}));
    await d.stop("hold");expect(drain).toHaveBeenCalledOnce();expect(f.sessions).toHaveLength(1);
    expect(vi.mocked(startChunkedOpenAiSession)).not.toHaveBeenCalled();
    expect(f.history[0]?.raw).toBe("轻声输入内容");
    expect(f.sessions[0].frames).toEqual(renderQuietAudio([desktopTone()], "adaptive", true).frames);
    vi.advanceTimersByTime(60000);expect(f.sessions).toHaveLength(1);expect(d.isBusy()).toBe(false);
  });
  it("keeps the recording's quiet setting when the home switch changes mid-sentence", async()=>{
    await d.start();f.settings.quietMode=false;d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop("hold");
    expect(vi.mocked(startChunkedOpenAiSession)).not.toHaveBeenCalled();expect(f.history).toHaveLength(1);
  });
  it("includes the final drained audio before classification and enhancement", async()=>{
    drain.mockImplementation(async()=>{d.pushPcm(desktopTone(80,8000));});
    await d.start();d.pushPcm(desktopTone(80,8000));vi.advanceTimersByTime(1000);await d.stop();
    expect(f.sessions[0].frames.reduce((n:number,a:Int16Array)=>n+a.length,0)).toBe(16000);
  });
  it("uses adaptive processing even when the legacy quiet flag is false", async()=>{
    f.settings.quietMode=false;await d.start();d.pushPcm(desktopTone(2000));vi.advanceTimersByTime(1000);await d.stop();
    expect(startChunkedOpenAiSession).not.toHaveBeenCalled();expect(f.sessions).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ quietMode: true, processing: "adaptive", timing: { processing: "adaptive", mode: "streaming" } });
  });
  it("does not upload near-digital silence or trigger a provider after cancellation", async()=>{
    await d.start();d.pushPcm(new Int16Array(16000));vi.advanceTimersByTime(1000);await d.stop();expect(f.sessions).toHaveLength(0);
    d.cancel();
    await d.stop();
    expect(f.history).toHaveLength(1);
    expect(f.sessions).toHaveLength(0);
  });
  it("keeps the original weak PCM for retry and does not amplify twice", async()=>{
    const original=desktopTone();f.fail=true;await d.start();d.pushPcm(original);vi.advanceTimersByTime(1000);await d.stop();
    const first=f.sessions[0].frames[0].slice();expect(d.status().state).toBe("error");f.fail=false;f.settings.quietMode=false;
    await d.retryLast();expect(f.sessions).toHaveLength(2);expect(f.sessions[1].frames[0]).toEqual(first);expect(Math.max(...original)).toBe(80);
  });
  it("treats former voice command phrases as dictation", async()=>{
    f.nextText="删除上一句";await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();
    expect(f.history[0]?.text).toBe("删除上一句");
  });
});

describe("quiet recovery and temporary successful audio",()=>{
  it("shows empty results for five seconds without an in-memory retry",async()=>{
    f.nextText="。";await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();
    expect(f.sessions).toHaveLength(2);expect(f.history).toHaveLength(1);expect(f.history[0]).toMatchObject({status:"failed",failureKind:"empty",quietMode:true,audioComplete:true});
    expect(d.status()).toMatchObject({canRetry:false, message:"quiet.empty"});
    expect(await d.retryLast()).toBe(false);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(d.status().state).toBe("error");
    await vi.advanceTimersByTimeAsync(1);
    expect(d.status().state).toBe("idle");
  });
  it("recovers empty results before polishing and writes one history entry",async()=>{
    f.replies=["","恢复结果"];await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();
    expect(f.sessions).toHaveLength(2);expect(f.history).toHaveLength(1);expect(f.history[0].raw).toBe("恢复结果");
  });
  it("keeps a successful original and exposes one-call manual candidates without auto-paste",async()=>{
    await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();
    const item=f.history[0];expect(d.status().retryableRecording?.id).toBe(item.id);
    f.nextText="新的候选";f.settings.quietMode=false;expect((await d.retryHistory(item.id)).ok).toBe(true);
    expect(item.raw).toBe("轻声输入内容");expect(item.candidates[0].raw).toBe("新的候选");expect(f.sessions).toHaveLength(2);
    expect(f.history).toHaveLength(1);expect(drain).toHaveBeenCalledOnce();
  });
  it("expires successful raw audio after 60 seconds",async()=>{
    await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();const id=f.history[0].id;
    await vi.advanceTimersByTimeAsync(60000);expect(d.status().retryableRecording).toBeUndefined();expect((await d.retryHistory(id)).ok).toBe(false);
  });
  it("clears successful audio on a new recording and on history removal",async()=>{
    await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();const id=f.history[0].id;
    d.forgetRecordings([id]);expect(d.status().retryableRecording).toBeUndefined();
    await d.start();expect(d.status().retryableRecording).toBeUndefined();d.cancel();
  });
  it("rejects sample-count mismatches and preserves the incomplete failure status",async()=>{
    await d.start();const token=(send.mock.calls.find(c=>c[0]==="recorder:start")![1] as any).captureToken;
    d.captureMetadata({kind:"start",captureToken:token,contextSampleRate:16000,requested:{echoCancellation:true,noiseSuppression:false,autoGainControl:false}});
    d.capturePcm(desktopTone(),token,1);d.captureDrained(token,16001);vi.advanceTimersByTime(1000);await d.stop();
    expect(f.sessions).toHaveLength(1);expect(f.sessions[0].finish).not.toHaveBeenCalled();expect(f.history[0]).toMatchObject({failureKind:"integrity",audioComplete:false});
  });
});


describe("PhoneCaptureReceiver → Dictation integration", () => {
  it("saves the exact 16 kHz phone input and 48 kHz native metadata in the local diagnosis mock", async () => {
    d.armDiagnosis(true);
    const phone = phoneProtocolFixture();
    const id = 481;
    await startPhoneCapture(phone, id);

    const audio = tone(90, 161835);
    const frames = await sendPhoneRecording(phone, audio, id);
    expect(frames).toHaveLength(506);
    expect(frames.at(-1)).toHaveLength(235);
    expect(saveDiagnosis).toHaveBeenCalledOnce();
    const saved = saveDiagnosis.mock.calls[0]![0] as DiagnosisCaptureInput;
    expect(saved.source).toBe("phone");
    expect(saved.frames).toEqual(frames);
    expect(saved.frames.flatMap(frame => Array.from(frame))).toEqual(Array.from(audio));
    expect(saved.settings).toMatchObject({ quietMode: true, processing: "adaptive" });
    expect(saved.capture).toMatchObject({ contextSampleRate: 48000, sampleRate: 16000, channels: 1,
      bitsPerSample: 16, frameCount: 506, sampleCount: 161835, drained: true,
      actual: { sampleRate: 48000, channelCount: 1 } });
    expect(saved.capture?.issue).toBeUndefined();
    expect(saved.phone?.telemetry).toMatchObject({ frames: 506,
      trackSettings: { sampleRate: 48000, channelCount: 1 } });
    expect(saved.phone).not.toHaveProperty("rawFrames");
    expect(f.sessions).toHaveLength(0);
    expect(drain).not.toHaveBeenCalled();
    expect(pasteText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(phone.messages).not.toContainEqual(expect.objectContaining({ type: "capture-error" }));
  });

  it.each([false, true])("pastes the final phone transcript, not its streaming partial (quietMode=%s)", async quietMode => {
    Object.assign(f.settings, { asrProvider: "seed-asr", seedAsrAuthMode: "api-key", seedAsrApiKey: "fixture-key",
      seedAsrResourceId: "volc.seedasr.sauc.duration", quietMode, autoPaste: true });
    f.nextText = "最终识别文字";
    const phone = phoneProtocolFixture();
    const id = quietMode ? 483 : 482;
    await startPhoneCapture(phone, id);

    const interim = "手机中间候选";
    const audio = desktopTone(2000, 16037);
    const frames = await sendPhoneRecording(phone, audio, id, async () => {
      await vi.advanceTimersByTimeAsync(0);
      expect(f.sessions).toHaveLength(1);
      f.sessions[0]!.emitPartial(interim);
      expect(d.status().partial).toBe(interim);
    });

    expect(frames.at(-1)).toHaveLength(37);
    expect(f.sessions).toHaveLength(1);
    expect(f.sessions[0]!.finish).toHaveBeenCalledOnce();
    expect(pasteText).toHaveBeenCalledOnce();
    expect(pasteText).toHaveBeenCalledWith("最终识别文字", expect.any(Function));
    expect(pasteText).not.toHaveBeenCalledWith(interim, expect.anything());
    expect(broadcast.mock.calls.slice(-2)).toMatchObject([
      [{ state: "transcribing", partial: "最终识别文字" }],
      [{ state: "idle", partial: "" }],
    ]);
    expect(f.history).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ source: "phone", raw: "最终识别文字", text: "最终识别文字",
      quietMode: true, audioSamples: audio.length, audioComplete: true });
    expect(d.status()).toMatchObject({ state: "idle", partial: "" });
    expect(drain).not.toHaveBeenCalled();
    expect(send.mock.calls.some(call => call[0] === "recorder:start")).toBe(false);
    expect(phone.messages).not.toContainEqual(expect.objectContaining({ type: "capture-error" }));
  });
});

describe("recognition failure observability", () => {
  const reason = "Seed-ASR 服务错误 45000151：需要 16kHz 单声道 PCM16";
  function useSeed() {
    Object.assign(f.settings, { asrProvider: "seed-asr", seedAsrAuthMode: "api-key",
      seedAsrApiKey: "fixture-seed-key", seedAsrResourceId: "volc.seedasr.sauc.duration" });
  }
  async function record() {
    await d.start(true);
    d.remoteCaptureStarted({requested:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},actual:{},contextSampleRate:16000,streamReadyMs:1});
    d.remoteCapturePcm(desktopTone(),1);d.remoteCaptureDrained(16000);
    vi.advanceTimersByTime(1000);await d.stop();
  }
  function failureLog() {
    const call=vi.mocked(log.warn).mock.calls.find(call=>call[0]==="dictation recognition failed");
    expect(call).toBeDefined();
    return call![1] as { detail: string; kind: string; provider: string; source: string };
  }
  it("preserves the actionable Seed protocol reason in logs, UI and complete failed history", async () => {
    useSeed();f.error=new QuietRecognitionError("protocol",reason);
    await record();
    expect(f.sessions).toHaveLength(1);
    expect(failureLog()).toMatchObject({detail:reason,kind:"protocol",provider:"seed-asr",source:"phone"});
    expect(f.history[0]).toMatchObject({status:"failed",error:reason,failureKind:"protocol",audioComplete:true,audioSamples:16000,raw:"",text:""});
    expect(d.status().message).toBe(reason+" · error.retryHint");
  });
  it("redacts all configured credentials, including session snapshots, before clipping and normalizing", async () => {
    useSeed();
    const secrets=["fixture-asr/key", "fixture-seed/key", "fixture-app-id", "fixture-access/token", "fixture-polish/key", "fixture-doubao/key"];
    const fields=["asrApiKey","seedAsrApiKey","seedAsrAppId","seedAsrAccessToken","polishApiKey","doubaoAppKey"] as const;
    fields.forEach((field,i)=>{f.settings[field]=secrets[i]!;});
    await d.start();
    f.settings.polishApiKey="fixture-updated-polish";
    f.error=new Error(reason+"\r\n"+secrets.flatMap(secret=>[secret,encodeURIComponent(secret)]).join(" ")+" "+f.settings.polishApiKey+"\u2028"+"说明 ".repeat(300));
    d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();
    const detail=failureLog().detail;
    expect(detail).toContain(reason);expect(detail.length).toBeLessThanOrEqual(600);
    expect(detail).not.toMatch(/[\r\n\u2028]/);
    const output=JSON.stringify([vi.mocked(log.warn).mock.calls,f.history,d.status()]);
    for(const secret of [...secrets,f.settings.polishApiKey]) {
      expect(output).not.toContain(secret);expect(output).not.toContain(encodeURIComponent(secret));
    }
  });
  it.each([
    '{"request":{"audio":"PRIVATE_AUDIO","text":"PRIVATE_TRANSCRIPT"}}',
    'request payload: PRIVATE_AUDIO PRIVATE_TRANSCRIPT',
    'transcript="PRIVATE_TRANSCRIPT" audio=PRIVATE_AUDIO',
    '请求体：PRIVATE_AUDIO PRIVATE_TRANSCRIPT',
  ])("omits server-echoed user content: %s", async suffix => {
    useSeed();f.error=new Error(reason+" "+suffix.replace("：",":"));await record();
    const output=JSON.stringify([vi.mocked(log.warn).mock.calls,f.history,d.status()]);
    expect(failureLog().detail).toContain(reason);
    expect(output).not.toContain("PRIVATE_AUDIO");expect(output).not.toContain("PRIVATE_TRANSCRIPT");
  });
  it("handles isolated UTF-16 surrogates in credentials without breaking error recovery", async () => {
    useSeed();f.settings.polishApiKey="fixture-\ud800-key";
    f.error=new Error(reason+" "+f.settings.polishApiKey+" "+JSON.stringify(f.settings.polishApiKey));
    await record();
    expect(d.status().state).toBe("error");
    expect(failureLog().detail).toContain(reason);
    expect(failureLog().detail).not.toContain(f.settings.polishApiKey);
    expect(failureLog().detail).not.toContain("\\ud800");
    expect(f.history).toHaveLength(1);
  });
  it.each(["empty","integrity","network","timeout"] as const)("retains quiet.%s UX while logging the underlying reason", async kind => {
    useSeed();f.error=new QuietRecognitionError(kind,reason);await record();
    expect(failureLog()).toMatchObject({kind,detail:reason});
    expect(f.history[0]).toMatchObject({error:"quiet."+kind,failureKind:kind,audioComplete:kind!=="integrity"});
    const canRetry = kind !== "integrity" && kind !== "empty";
    expect(d.status()).toMatchObject({ canRetry, message: "quiet."+kind+(canRetry?" · error.retryHint":"") });
  });
  it("treats an empty Seed result as quiet.empty after one call", async () => {
    useSeed();f.nextText="";await record();
    expect(f.sessions).toHaveLength(1);
    expect(f.history[0]).toMatchObject({error:"quiet.empty",failureKind:"empty",audioComplete:true,audioSamples:16000});
    expect(d.status().message).toBe("quiet.empty");
  });
});

describe("quiet release and cancellation boundaries", () => {
  it("snapshots processing at the start even if settings change before release", async () => {
    f.settings.quietProcessing = "raw";
    await d.start(); const original = desktopTone(); d.pushPcm(original);
    f.settings.quietProcessing = "highpass-gain";
    vi.advanceTimersByTime(1000); await d.stop();
    expect(f.sessions[0].frames).toEqual(renderQuietAudio([original], "adaptive", true).frames);
    expect(f.history[0].processing).toBe("adaptive");
    f.nextText = "候选"; await d.retryHistory(f.history[0].id);
    expect(f.sessions[1].frames).toEqual(renderQuietAudio([original], "adaptive", true).frames);
  });

  it("keeps polishing after ASR and falls back to raw within the shared 30 second budget", async () => {
    f.delayMs = 18000;
    vi.mocked(polishText).mockImplementationOnce(() => new Promise<string>(() => {}));
    await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000);
    const releasedAt = Date.now(), finished = d.stop();
    await vi.advanceTimersByTimeAsync(18000);
    expect(polishText).toHaveBeenCalledWith(expect.objectContaining({ quietMode: true }), "轻声输入内容", expect.any(Function), expect.any(AbortSignal));
    expect(f.history).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(12000); await finished;
    expect(Date.now() - releasedAt).toBe(30000);
    expect(f.sessions).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ raw: "轻声输入内容", text: "轻声输入内容" });
  });

  it("cancels a manual candidate and discards late provider results", async () => {
    await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000); await d.stop();
    vi.mocked(clipboard.writeText).mockClear(); f.delayMs = 1000;
    const retry = d.retryHistory(f.history[0].id);
    await vi.advanceTimersByTimeAsync(0); expect(d.cancelByKey()).toBe(true);
    expect((await retry).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.history[0].candidates).toBeUndefined();
    expect(clipboard.writeText).not.toHaveBeenCalled(); expect(pasteText).not.toHaveBeenCalled();
  });

  it("rejects a hardware interruption even when sample totals match", async () => {
    await d.start(); const token = send.mock.calls.find(c => c[0] === "recorder:start")![1].captureToken;
    d.captureMetadata({ kind: "start", captureToken: token, contextSampleRate: 16000, requested: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    d.capturePcm(desktopTone(), token, 1); d.captureMetadata({ kind: "interrupted", captureToken: token });
    d.captureDrained(token, 16000); vi.advanceTimersByTime(1000); await d.stop();
    expect(f.sessions).toHaveLength(1); expect(f.sessions[0].finish).not.toHaveBeenCalled(); expect(f.history[0]).toMatchObject({ failureKind: "integrity", audioComplete: false });
  });

  it("routes queued tail frames into the queued capture while its drain is pending", async () => {
    let releasePolish!: (s: string) => void, releaseDrain!: () => void;
    vi.mocked(polishText).mockImplementationOnce(() => new Promise(resolve => { releasePolish = resolve; }));
    await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000);
    const first = d.stop(); await vi.advanceTimersByTimeAsync(0);
    await d.start(); const starts = send.mock.calls.filter(c => c[0] === "recorder:start"), token = starts[1]![1].captureToken;
    d.captureMetadata({ kind: "start", captureToken: token, contextSampleRate: 16000, requested: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    d.capturePcm(desktopTone(80, 8000), token, 1); vi.advanceTimersByTime(1000);
    drain.mockImplementationOnce(() => new Promise(resolve => { releaseDrain = resolve; }));
    await d.stop(); releasePolish("第一句"); await first; await vi.advanceTimersByTimeAsync(0);
    d.capturePcm(desktopTone(80, 8000), token, 2); d.captureDrained(token, 16000); releaseDrain();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.history).toHaveLength(2); expect(f.history[1]).toMatchObject({ audioSamples: 16000, audioComplete: true });
    expect(f.sessions[1].frames.reduce((n: number, frame: Int16Array) => n + frame.length, 0)).toBe(16000);
  });

  it("does not restart a queued recording cancelled while waiting for tail drain", async () => {
    let releasePolish!: (s: string) => void, releaseDrain!: () => void;
    vi.mocked(polishText).mockImplementationOnce(() => new Promise(resolve => { releasePolish = resolve; }));
    await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000);
    const first = d.stop(); await vi.advanceTimersByTimeAsync(0);
    await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000);
    drain.mockImplementationOnce(() => new Promise(resolve => { releaseDrain = resolve; }));
    await d.stop(); releasePolish("第一句"); await first; await vi.advanceTimersByTimeAsync(0);
    d.cancelByKey(); releaseDrain(); await vi.advanceTimersByTimeAsync(0);
    expect(d.isBusy()).toBe(false); expect(f.history).toHaveLength(1); expect(f.sessions).toHaveLength(1);
  });
});


it("honors Esc while a failed recording is opening its explicit retry session", async () => {
  f.fail = true; await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000); await d.stop();
  expect(f.sessions).toHaveLength(1); f.fail = false;
  const retry = d.retryLast(); expect(d.cancelByKey()).toBe(true); await retry;
  expect(f.sessions).toHaveLength(1); expect(f.history).toHaveLength(1); expect(d.isBusy()).toBe(false);
});

describe("phone capture diagnostics integration",()=>{
 it("submits the complete phone recording without starting or draining the PC microphone",async()=>{
  await d.start(true);d.remoteCaptureStarted({requested:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},actual:{sampleRate:48000},contextSampleRate:16000,streamReadyMs:42});
  d.remoteCapturePcm(desktopTone(),1);d.remoteCapturePcm(desktopTone(80,100),2);d.remoteCaptureDrained(16100,18);vi.advanceTimersByTime(1100);await d.stop();
  expect(send).not.toHaveBeenCalledWith("recorder:start",expect.anything());expect(drain).not.toHaveBeenCalled();expect(f.history[0]).toMatchObject({source:"phone",raw:"轻声输入内容",audioSamples:16100,audioComplete:true});expect(f.sessions[0].frames.reduce((n:number,a:Int16Array)=>n+a.length,0)).toBe(16100);
 });
 it("does not finalize phone audio before a matching tail drain",async()=>{
  await d.start(true);d.remoteCaptureStarted({requested:{echoCancellation:true,noiseSuppression:false,autoGainControl:false},actual:{},contextSampleRate:16000,streamReadyMs:10});d.remoteCapturePcm(tone(),1);vi.advanceTimersByTime(1000);await d.stop();expect(f.sessions).toHaveLength(0);expect(f.history[0]).toMatchObject({status:"failed",failureKind:"integrity",audioComplete:false});
 });
 it("does not recognize a phone capture whose declared sample count differs",async()=>{
  await d.start(true);d.remoteCaptureStarted({requested:{echoCancellation:true,noiseSuppression:false,autoGainControl:false},actual:{},contextSampleRate:16000,streamReadyMs:10});
  d.remoteCapturePcm(tone(),1);d.remoteCaptureDrained(15999);vi.advanceTimersByTime(1000);await d.stop();expect(f.sessions).toHaveLength(0);expect(f.history[0]).toMatchObject({status:"failed",failureKind:"integrity",audioComplete:false,source:"phone"});
 });
});

describe("phone adaptive streaming DSP (session input, not provider streaming upload)", () => {
  const flatten = (frames: Int16Array[]) => frames.flatMap(frame => Array.from(frame));
  const metadata = { requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, actual: {}, contextSampleRate: 48000, streamReadyMs: 2 };
  it.each(["openai", "seed-asr"] as const)("matches %s desktop and phone session PCM with Stage 4 offline replay", async provider => {
    Object.assign(f.settings, { asrProvider: provider, seedAsrAuthMode: "api-key", seedAsrApiKey: "test-only", seedAsrResourceId: "volc.seedasr.sauc.duration" });
    const { startOpenAiAsrSession } = await import("./asr");
    const audio = desktopTone(1800, 16037), original = audio.slice();
    const cuts = [0, 33, 672, 4807, 8121, 16000, audio.length];
    const frames = cuts.slice(1).map((end, i) => audio.subarray(cuts[i], end));
    const expected = flatten(renderQuietAudio(frames, "adaptive", true).frames);
    expect(expected).toHaveLength(original.length);
    expect(expected.some((v, i) => v !== original[i])).toBe(true);
    const compare = (output: Int16Array[]) => {
      const pcm = flatten(output);
      expect(pcm).toHaveLength(original.length);
      expect(pcm.filter((v, i) => v !== expected[i])).toHaveLength(0);
      expect(audio).toEqual(original);
    };
    for (const remote of [false, true]) {
      const before = f.sessions.length;
      await d.start(remote);
      if (remote) d.remoteCaptureStarted(metadata);
      const push = (frame: Int16Array, i: number) => remote ? d.remoteCapturePcm(frame, i + 1) : d.pushPcm(frame);
      push(frames[0]!, 0); await vi.advanceTimersByTimeAsync(0);
      expect(d.status().state).toBe("recording"); expect(f.sessions).toHaveLength(before);
      for (let i = 1; i < frames.length; i++) push(frames[i]!, i);
      await vi.advanceTimersByTimeAsync(1000);
      expect(f.sessions).toHaveLength(before + 1);
      const session = f.sessions[before];
      expect(flatten(session.frames).length).toBeGreaterThan(0);
      expect(session.finish).not.toHaveBeenCalled();
      if (remote) d.remoteCaptureDrained(audio.length, 12);
      await d.stop();
      expect(session.finish).toHaveBeenCalledOnce(); expect(f.sessions).toHaveLength(before + 1);
      compare(session.frames);
      expect(f.history.at(-1)).toMatchObject({ raw: f.nextText, processing: "adaptive", timing: { source: remote ? "phone" : "desktop", processing: "adaptive", mode: "streaming" } });
    }
    d.armDiagnosis(true); await d.start(true); d.remoteCaptureStarted(metadata);
    frames.forEach((frame, i) => d.remoteCapturePcm(frame, i + 1)); d.remoteCaptureDrained(audio.length, 12); await d.stop();
    const saved = saveDiagnosis.mock.calls[0]![0] as DiagnosisCaptureInput;
    expect(f.sessions).toHaveLength(2);
    expect(startOpenAiAsrSession).toHaveBeenCalledTimes(provider === "openai" ? 2 : 0);
    expect(startChunkedOpenAiSession).not.toHaveBeenCalled();
    expect(saved.settings).toEqual({ quietMode: true, echoCancellation: false, processing: "adaptive", provider, model: expect.any(String) });
    expect(flatten(saved.frames)).toEqual(Array.from(original)); compare(saved.phone!.postQuietFrames!);
  });
  it("discards pending gate audio when disconnected during stop drain, ignoring late tail and stop", async () => {
    const phone = phoneProtocolFixture(), id = 71;
    phone.control(phoneStartMessage(id)); await phone.waitStarted();
    phone.pcm(id, 1, new Int16Array(4800));
    phone.control({ type: "stop-request", id });
    phone.pcm(id, 2, new Int16Array(320));
    expect(phone.receiver.active).toBe(true); expect(f.sessions).toHaveLength(0);
    phone.receiver.disconnect();
    phone.pcm(id, 3, desktopTone());
    phone.control({ type: "stop", id, frames: 3, samples: 21120 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(phone.receiver.active).toBe(false); expect(d.isBusy()).toBe(false);
    expect(f.sessions).toHaveLength(0); expect(f.history).toHaveLength(0);
  });
  it("retries failed phone audio and recent candidates from raw PCM without losing source", async () => {
    const audio = desktopTone(), expected = flatten(renderQuietAudio([audio], "adaptive", true).frames);
    f.fail = true; await d.start(true); d.remoteCaptureStarted(metadata); d.remoteCapturePcm(audio, 1);
    d.remoteCaptureDrained(audio.length); vi.advanceTimersByTime(1000); await d.stop();
    expect(f.history[0]).toMatchObject({ source: "phone", status: "failed", processing: "adaptive", timing: { source: "phone", mode: "streaming" } });
    f.fail = false; f.settings.quietMode = false; await d.retryLast();
    expect(d.status().captureSource).toBe("phone");
    expect(f.history[0]).toMatchObject({ source: "phone", timing: { source: "retry", processing: "adaptive" } });
    expect(flatten(f.sessions[1].frames)).toEqual(expected);
    expect((await d.retryHistory(f.history[0].id)).ok).toBe(true);
    expect(flatten(f.sessions[2].frames)).toEqual(expected); expect(drain).not.toHaveBeenCalled();
  });
  it.each([[199, 300, 0], [200, 300, 1], [250, 400, 0]])("applies the shared %i ms guard with minimum %i", async (ms, min, count) => {
    f.settings.minRecordMs = min; await d.start(true); d.remoteCaptureStarted(metadata);
    const audio = tone(10, ms * 16); d.remoteCapturePcm(audio, 1); d.remoteCaptureDrained(audio.length);
    vi.advanceTimersByTime(ms); await d.stop(); expect(f.sessions).toHaveLength(count);
  });
});

describe("capture source status", () => {
  it("identifies phone audio separately from the recognition computer", async () => {
    await d.start(true); expect(d.status().captureSource).toBe("phone");
    expect(send).not.toHaveBeenCalledWith("recorder:start", expect.anything());
    d.cancel(); await d.start(false); expect(d.status().captureSource).toBe("desktop");
  });
});


describe("new phone recording after an error", () => {
  const metadata = {
    requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    actual: { sampleRate: 48000, channelCount: 1 }, contextSampleRate: 16000, streamReadyMs: 42,
  };

  it("keeps immediate phone metadata after a configuration error and completes quiet audio", async () => {
    f.settings.asrBaseUrl = ""; await d.start(true);
    expect(d.status().state).toBe("error");
    f.settings.asrBaseUrl = "https://example.test";
    // Production index sends metadata immediately after start, before awaiting it.
    const opening = d.start(true); d.remoteCaptureStarted(metadata); await opening;
    d.remoteCapturePcm(desktopTone(), 1); d.remoteCaptureDrained(16000, 18);
    vi.advanceTimersByTime(1000); await d.stop();
    expect(f.history).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ source: "phone", quietMode: true,
      raw: "轻声输入内容", audioSamples: 16000, audioComplete: true });
    expect(d.status().state).toBe("idle");
    expect(drain).not.toHaveBeenCalled();
  });

  it("starts new phone audio while keeping the prior failed recording in history", async () => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    expect(d.status().state).toBe("error");
    expect(f.history[0]).toMatchObject({ status: "failed", audioComplete: true });
    const failedId = f.history[0].id;
    f.fail = false;
    const opening = d.start(true); d.remoteCaptureStarted(metadata); await opening;
    expect(d.status()).toMatchObject({ state: "recording", captureSource: "phone" });
    expect(f.sessions).toHaveLength(1); // No new audio has arrived yet.
    d.remoteCapturePcm(desktopTone(120, 8000), 1); d.remoteCaptureDrained(8000, 12);
    vi.advanceTimersByTime(600); await d.stop();
    expect(f.sessions).toHaveLength(2);
    expect(f.sessions[1].frames.reduce((n: number, frame: Int16Array) => n + frame.length, 0)).toBe(8000);
    expect(f.history).toHaveLength(2);
    expect(f.history[0]).toMatchObject({ id: failedId, status: "failed" });
    expect(f.history[1]).toMatchObject({ source: "phone", audioSamples: 8000, audioComplete: true });
    expect(d.status().state).toBe("idle");
  });

  it.each(["hold", "toggle"])("starts a fresh recording from error via %s", async mode => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    expect(d.status().canRetry).toBe(true);
    f.fail = false; send.mockClear();
    if (mode === "toggle") await d.toggle("hold");
    else await d.start();
    d.dismissError();
    expect(d.status()).toMatchObject({ state: "recording", canRetry: false });
    expect(send).toHaveBeenCalledWith("recorder:start", expect.anything());
    expect(await d.retryLast()).toBe(false);
    expect(f.history[0].status).toBe("failed");
    d.cancel();
  });
  it.each(["cancel", "dismissError"] as const)("discards the failed recording on %s", async action => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    expect(d.status().canRetry).toBe(true);
    d[action]();
    expect(d.status()).toMatchObject({ state: "idle", canRetry: false });
    expect(await d.retryLast()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("consumes a retry once and expires a second failure after five seconds", async () => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    const retry = d.retryLast();
    d.dismissError();
    expect(d.isBusy()).toBe(true);
    expect(d.status().canRetry).toBe(false);
    expect(await d.retryLast()).toBe(false);
    await retry;
    expect(d.status()).toMatchObject({ state: "error", canRetry: false });
    expect(d.status().message).not.toContain("error.retryHint");
    expect(await d.retryLast()).toBe(false);
    expect(f.history).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(d.status().state).toBe("idle");
  });
  it("does not recreate deleted history when an in-flight retry fails", async () => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    f.delayMs = 1000;
    const retry = d.retryLast();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.status().state).toBe("transcribing");
    d.forgetRecordings([f.history[0].id]);
    f.history.length = 0;
    await vi.advanceTimersByTimeAsync(1000);
    await retry;
    expect(f.history).toHaveLength(0);
    expect(d.status()).toMatchObject({ state: "error", canRetry: false, partial: "" });
    expect(d.isBusy()).toBe(false);
  });
  it("blocks retry while copying a selection, including after cancellation", async () => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    vi.mocked(copySelection).mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
      return "selection";
    });
    const rewrite = d.toggle("rewrite");
    expect(await d.retryLast()).toBe(false);
    await d.toggle("rewrite");
    expect(await d.retryLast()).toBe(false);
    expect(d.status().canRetry).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    await rewrite;
    expect(f.sessions).toHaveLength(1);
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(d.status().canRetry).toBe(true);
  });
  it("expires a retained recording after 60 seconds", async () => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(d.status().canRetry).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(d.status()).toMatchObject({ state: "idle", canRetry: false });
    expect(await d.retryLast()).toBe(false);
  });
  it("consumes the retry even if session initialization throws", async () => {
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    vi.mocked(getSettings).mockImplementationOnce(() => { throw new Error("settings unavailable"); });
    await d.retryLast();
    expect(d.status()).toMatchObject({ state: "error", canRetry: false });
    expect(await d.retryLast()).toBe(false);
    expect(d.isBusy()).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(d.status().state).toBe("idle");
  });
  it("copies explicitly retried memory audio without pasting or saving a WAV", async () => {
    f.settings.keepFailedAudio = false;
    f.settings.autoPaste = true;
    f.fail = true; await d.start(); d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000); await d.stop();
    expect(d.status().state).toBe("error");
    const failedId = f.history[0].id, failedFrames = f.sessions[0].frames.map((frame: Int16Array) => frame.slice());
    expect(f.history[0].audioFile).toBeUndefined();
    f.fail = false; send.mockClear(); drain.mockClear(); await d.retryLast();
    expect(clipboard.writeText).toHaveBeenCalledWith("轻声输入内容");
    expect(pasteText).not.toHaveBeenCalled();
    expect(await d.retryLast()).toBe(false);
    expect(f.sessions).toHaveLength(2);
    expect(f.sessions[1].frames).toEqual(failedFrames);
    expect(send).not.toHaveBeenCalledWith("recorder:start", expect.anything());
    expect(drain).not.toHaveBeenCalled();
    expect(f.history).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ id: failedId, raw: "轻声输入内容" });
    expect(d.status().state).toBe("idle");
  });
});


describe("recognition diagnosis capture and isolation", () => {
  const token = () => send.mock.calls.find(c => c[0] === "recorder:start")![1].captureToken as number;
  const metadata = (captureToken: number) => d.captureMetadata({ kind: "start", captureToken, contextSampleRate: 16000, requested: { echoCancellation: true, noiseSuppression: false, autoGainControl: false }, actual: { echoCancellation: false } });
  const assertNoOutput = () => { expect(f.sessions).toHaveLength(0); expect(f.history).toHaveLength(0); expect(polishText).not.toHaveBeenCalled(); expect(pasteText).not.toHaveBeenCalled(); expect(clipboard.writeText).not.toHaveBeenCalled(); };

  it("arms without model credentials and skips all network warmups", async () => {
    f.settings.asrProvider = "seed-asr"; f.settings.polishEnabled = true;
    expect(d.armDiagnosis(true)).toEqual({ armed: true }); d.warmUp();
    expect(preconnectAsr).not.toHaveBeenCalled(); expect(preconnectPolish).not.toHaveBeenCalled();
    await d.start(); expect(d.diagnosisStatus()).toEqual({ armed: false, source: "desktop" });
    expect(d.status().state).toBe("recording"); d.cancel(); assertNoOutput();
  });
  it("copies original desktop PCM and includes the drained final frame without ASR or output", async () => {
    d.armDiagnosis(true); await d.start(); const t = token(); metadata(t);
    const head = tone(70,8000), expected = head.slice(), tail = tone(33,8000);
    d.capturePcm(head,t,1); head.fill(0);
    drain.mockImplementation(async () => { d.capturePcm(tail,t,2); d.captureDrained(t,16000); });
    await d.stop();
    expect(saveDiagnosis).toHaveBeenCalledOnce();
    const saved = saveDiagnosis.mock.calls[0]![0] as {frames:Int16Array[];source:string;capture:any;settings:any};
    expect(saved.frames).toEqual([expected,tail]); expect(saved.source).toBe("desktop");
    expect(saved.capture).toMatchObject({drained:true,samples:16000,frames:2,actual:{echoCancellation:false}});
    expect(saved.settings).toMatchObject({quietMode:true,provider:"openai",model:"stepaudio-3-asr-max"});
    expect(d.isBusy()).toBe(false); expect(d.diagnosisStatus()).toEqual({armed:false}); assertNoOutput();
  });
  it("saves complete phone PCM and never starts the computer microphone", async () => {
    d.armDiagnosis(true); await d.start(true);
    d.remoteCaptureStarted({requested:{echoCancellation:true,noiseSuppression:false,autoGainControl:false},actual:{echoCancellation:true},contextSampleRate:16000,streamReadyMs:4});
    const audio = tone(45); d.remoteCapturePcm(audio,1); d.remoteCaptureDrained(audio.length,12);
    await d.stop(); expect(drain).not.toHaveBeenCalled();
    expect(send.mock.calls.some(c=>c[0]==="recorder:start")).toBe(false);
    expect(saveDiagnosis).toHaveBeenCalledWith(expect.objectContaining({source:"phone",frames:[audio]})); assertNoOutput();
  });
  it.each(["sequence","sample-count","missing-drain","empty","interrupted"])("rejects %s capture without creating a saved recording", async issue => {
    d.armDiagnosis(true); await d.start(); const t=token(); metadata(t);
    if(issue!=="empty") d.capturePcm(desktopTone(),t,issue==="sequence"?2:1);
    if(issue!=="missing-drain") d.captureDrained(t,issue==="empty"?0:issue==="sample-count"?16001:16000);
    if(issue==="interrupted") d.captureMetadata({kind:"interrupted",captureToken:t});
    await d.stop(); expect(saveDiagnosis).not.toHaveBeenCalled(); expect(d.status().state).toBe("error"); expect(d.isBusy()).toBe(false); assertNoOutput();
  });
  it("saves raw phone diagnosis with a 48 kHz context and a drained 16 kHz PCM tail", async () => {
    d.armDiagnosis(true); await d.start(true);
    d.remoteCaptureStarted({ requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      actual: { sampleRate: 48000 }, contextSampleRate: 48000, streamReadyMs: 353 });
    // Match the failing Android recording's packet count and short final packet.
    const audio = tone(90, 161835);
    for (let offset = 0; offset < audio.length; offset += 320) d.remoteCapturePcm(audio.subarray(offset, offset + 320), 1 + offset / 320);
    d.remoteCaptureDrained(audio.length, 514);
    await d.stop();
    expect(saveDiagnosis).toHaveBeenCalledOnce();
    const saved = saveDiagnosis.mock.calls[0]![0] as DiagnosisCaptureInput;
    expect(saved.source).toBe("phone");
    expect(saved.settings).not.toHaveProperty("comparisonPreset");
    expect(saved.capture).toMatchObject({ contextSampleRate: 48000, sampleRate: 16000, sampleCount: 161835, frameCount: 506, drained: true });
    expect(saved.capture?.issue).toBeUndefined();
    expect(saved.frames.at(-1)).toEqual(audio.slice(161600));
    expect(d.status().state).toBe("idle"); assertNoOutput();
  });
  it.each(["desktop-rate", "phone-sequence", "phone-sample-count", "phone-missing-drain"])("still rejects %s", async problem => {
    const desktop = problem === "desktop-rate";
    const requested = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    d.armDiagnosis(true);
    if (desktop) {
      await d.start(); const t = token();
      d.captureMetadata({ kind: "start", captureToken: t, contextSampleRate: 48000, requested });
      d.capturePcm(desktopTone(), t, 1); d.captureDrained(t, 16000);
    } else {
      await d.start(true);
      d.remoteCaptureStarted({ requested, actual: {}, contextSampleRate: 48000, streamReadyMs: 1 });
      d.remoteCapturePcm(tone(), problem === "phone-sequence" ? 2 : 1);
      if (problem !== "phone-missing-drain") d.remoteCaptureDrained(problem === "phone-sample-count" ? 16001 : 16000);
    }
    await d.stop();
    expect(saveDiagnosis).not.toHaveBeenCalled(); expect(d.status().state).toBe("error"); assertNoOutput();
  });
  it("does not save a phone recording when its connection drops", async () => {
    d.armDiagnosis(true); await d.start(true);
    d.remoteCaptureStarted({requested:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},actual:{},contextSampleRate:16000,streamReadyMs:0});
    d.remoteCapturePcm(tone(),1); d.captureProblem(); d.cancel(); await d.stop();
    expect(saveDiagnosis).not.toHaveBeenCalled(); expect(d.isBusy()).toBe(false); assertNoOutput();
  });
  it("does not save when draining fails", async () => {
    d.armDiagnosis(true); await d.start(); const t=token(); metadata(t); d.capturePcm(desktopTone(),t,1);
    drain.mockRejectedValue(new Error("pipe unavailable")); await d.stop();
    expect(saveDiagnosis).not.toHaveBeenCalled(); expect(d.isBusy()).toBe(false); assertNoOutput();
  });
  it("keeps a cancelled draining capture isolated until its drain finishes", async () => {
    d.armDiagnosis(true); await d.start(); const t=token(); metadata(t); d.capturePcm(desktopTone(),t,1);
    let release!:()=>void; drain.mockImplementation(()=>new Promise<void>(resolve=>{release=resolve;}));
    const stopped=d.stop(); d.cancel(); await d.start();
    expect(send.mock.calls.filter(c=>c[0]==="recorder:start")).toHaveLength(1);
    release(); await stopped; expect(saveDiagnosis).not.toHaveBeenCalled(); expect(d.status().state).toBe("idle"); assertNoOutput();
  });
  it("deletes a newly saved recording when cancelled during the save", async () => {
    let release!:(record:DiagnosisRecord)=>void;
    saveDiagnosis.mockImplementation(()=>new Promise<DiagnosisRecord>(resolve=>{release=resolve;}));
    d.armDiagnosis(true); await d.start(); const t=token(); metadata(t); d.capturePcm(desktopTone(),t,1); d.captureDrained(t,16000);
    const stopped=d.stop(); await Promise.resolve(); expect(saveDiagnosis).toHaveBeenCalledOnce();
    d.cancel(); await d.start(); expect(send.mock.calls.filter(c=>c[0]==="recorder:start")).toHaveLength(1);
    release({id:"saved-then-cancelled",source:"desktop",durationMs:1000} as DiagnosisRecord); await stopped;
    expect(discardDiagnosis).toHaveBeenCalledWith("saved-then-cancelled"); expect(d.status().state).toBe("idle"); assertNoOutput();
  });
  it("reports a storage failure without generating a failed dictation item", async () => {
    saveDiagnosis.mockRejectedValue(new Error("disk full")); d.armDiagnosis(true); await d.start(); const t=token(); metadata(t); d.capturePcm(desktopTone(),t,1); d.captureDrained(t,16000);
    await d.stop(); expect(d.status().state).toBe("error"); expect(d.isBusy()).toBe(false); assertNoOutput();
  });
  it("cancels after the sample or wall-clock limit instead of retaining partial audio", async () => {
    d.armDiagnosis(true); await d.start(); d.pushPcm(new Int16Array(16000*120+1));
    expect(d.isBusy()).toBe(false); expect(saveDiagnosis).not.toHaveBeenCalled();
    d.armDiagnosis(true); await d.start(); await vi.advanceTimersByTimeAsync(120000);
    expect(d.isBusy()).toBe(false); expect(saveDiagnosis).not.toHaveBeenCalled(); assertNoOutput();
  });
  it("recognizes exactly the chosen PCM once without quiet enhancement, polish or cursor output", async () => {
    const original=tone(50); f.settings.autoPaste=true;
    expect(await d.recognizeDiagnosis([original],f.settings)).toBe("轻声输入内容");
    expect(f.sessions).toHaveLength(1); expect(f.sessions[0].frames).toEqual([original]);
    expect(startChunkedOpenAiSession).not.toHaveBeenCalled(); expect(f.history).toHaveLength(0);
    expect(polishText).not.toHaveBeenCalled(); expect(pasteText).not.toHaveBeenCalled(); expect(clipboard.writeText).not.toHaveBeenCalled(); expect(d.isBusy()).toBe(false);
  });
  it("rejects concurrent capture or another diagnosis and cancels a provider that ignores cancellation", async () => {
    f.delayMs=1000; const pending=d.recognizeDiagnosis([tone()],f.settings); await vi.advanceTimersByTimeAsync(0);
    expect(d.isBusy()).toBe(true); await expect(d.recognizeDiagnosis([tone()],f.settings)).rejects.toThrow(); expect(()=>d.armDiagnosis(true)).toThrow();
    await d.start(); expect(send.mock.calls.some(c=>c[0]==="recorder:start")).toBe(false);
    const result=expect(pending).rejects.toMatchObject({name:"AbortError"}); expect(d.cancelByKey()).toBe(true); await result;
    await vi.advanceTimersByTimeAsync(1000); expect(d.isBusy()).toBe(false); expect(d.status().state).toBe("idle");
    expect(f.sessions[0].cancel).toHaveBeenCalled(); expect(f.history).toHaveLength(0); expect(pasteText).not.toHaveBeenCalled();
  });
});


describe("streaming quiet integration and stop timings", () => {
  function seed(quietMode: boolean) {
    Object.assign(f.settings, { asrProvider: "seed-asr", seedAsrAuthMode: "api-key", seedAsrApiKey: "fixture-key", seedAsrResourceId: "volc.seedasr.sauc.duration", quietMode, quietProcessing: "raw" });
  }
  it.each([
    ["resolve", "recording"], ["reject", "recording"],
    ["resolve", "draining"], ["reject", "draining"],
    ["resolve", "finishing"], ["reject", "finishing"],
  ] as const)("isolates cancelled A drain %s while B is %s and completes B with its own timings", async (outcome, phase) => {
    seed(true);
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
      return { promise, resolve, reject };
    };
    const aDrain = deferred<void>();
    const bDrain = deferred<void>();
    const bResult = deferred<string>();
    drain.mockImplementationOnce(() => aDrain.promise).mockImplementationOnce(() => bDrain.promise);
    const record = async (pcm: Int16Array) => {
      await d.start();
      const token = send.mock.calls.filter(call => call[0] === "recorder:start").at(-1)![1].captureToken as number;
      d.captureMetadata({ kind: "start", captureToken: token, requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, actual: {}, contextSampleRate: 16000, streamReadyMs: 1 });
      d.capturePcm(pcm, token, 1);
      await vi.advanceTimersByTimeAsync(0);
      return token;
    };
    const aToken = await record(desktopTone(1000));
    vi.advanceTimersByTime(1000);
    const aStopped = d.stop();
    expect(drain).toHaveBeenLastCalledWith(aToken);
    d.cancel();
    vi.advanceTimersByTime(40);
    const bToken = await record(desktopTone(2000, 8000));
    expect(bToken).not.toBe(aToken);
    expect(f.sessions).toHaveLength(2);
    const [aProvider, bProvider] = f.sessions;
    bProvider.finish.mockImplementationOnce(() => bResult.promise);
    bProvider.getDiagnostics = () => ({ queuedAudioMs: 13, audioTailMs: 17, finalResponseMs: 103 });
    expect(aProvider.cancel).toHaveBeenCalledOnce();
    expect(aProvider.finish).not.toHaveBeenCalled();
    expect(bProvider.frames.reduce((n: number, frame: Int16Array) => n + frame.length, 0)).toBe(7920);
    expect(d.status().state).toBe("recording");
    const settleA = async () => {
      const fields = ["session", "finishing", "closingSession", "finalizing", "timing", "deadlineAt", "stoppedMono", "releasedAt", "retryingAudio", "cachedSamples"] as const;
      const before = fields.map(key => Reflect.get(d, key));
      const state = d.status().state;
      const sends = send.mock.calls.length;
      if (outcome === "resolve") aDrain.resolve();
      else aDrain.reject(new Error("A drain failed after cancellation"));
      await aStopped;
      fields.forEach((key, i) => expect(Reflect.get(d, key), key).toBe(before[i]));
      expect(d.status().state).toBe(state);
      expect(d.isBusy()).toBe(true);
      expect(send).toHaveBeenCalledTimes(sends);
      expect(bProvider.cancel).not.toHaveBeenCalled();
      expect(bProvider.finish).toHaveBeenCalledTimes(phase === "finishing" ? 1 : 0);
      expect(f.history).toHaveLength(0);
      expect(pasteText).not.toHaveBeenCalled();
    };
    if (phase === "recording") await settleA();
    vi.advanceTimersByTime(400);
    const bStopped = d.stop();
    expect(drain).toHaveBeenCalledTimes(2);
    expect(drain).toHaveBeenLastCalledWith(bToken);
    const bDeadline = Reflect.get(d, "deadlineAt");
    expect(bDeadline).toBeGreaterThan(Date.now());
    vi.advanceTimersByTime(80);
    if (phase === "draining") {
      await settleA();
      await d.stop(); // A's finally must not unlock B's pending drain.
      expect(drain).toHaveBeenCalledTimes(2);
    }
    d.captureDrained(bToken, 8000);
    bDrain.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(bProvider.finish).toHaveBeenCalledOnce();
    expect(d.status().state).toBe("transcribing");
    expect(Reflect.get(d, "finalizing")).toBe(true);
    expect(Reflect.get(d, "deadlineAt")).toBe(bDeadline);
    if (phase === "finishing") await settleA();
    vi.advanceTimersByTime(120);
    bResult.resolve("B 独立完成");
    await bStopped;
    expect(bProvider.cancel).not.toHaveBeenCalled();
    expect(aProvider.cancel).toHaveBeenCalledOnce();
    expect(aProvider.finish).not.toHaveBeenCalled();
    expect(f.history).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ text: "B 独立完成", raw: "B 独立完成", durationMs: 400, audioSamples: 8000, audioComplete: true,
      timing: { source: "desktop", provider: "seed-asr", outcome: "success", captureDrainMs: 80, recognitionMs: 120, totalAfterStopMs: 200, queuedAudioMs: 13, audioTailMs: 17, finalResponseMs: 103 } });
    expect(d.status()).toMatchObject({ state: "idle", partial: "" });
    expect(d.isBusy()).toBe(false);
    expect(Reflect.get(d, "closingSession")).toBeNull();
    expect(Reflect.get(d, "deadlineAt")).toBe(0);
  });
  it.each([[true, 16000], [false, 16000], [true, 48000], [false, 48000]] as const)("sends phone audio before stop, with quietMode=%s and context rate %s, and persists independent stage timings", async (quiet, contextSampleRate) => {
    seed(quiet); f.delayMs=250;
    await d.start(true);
    d.remoteCaptureStarted({ requested: {echoCancellation:false,noiseSuppression:false,autoGainControl:false}, actual:{}, contextSampleRate, streamReadyMs:1 });
    const original=desktopTone(2000); d.remoteCapturePcm(original,1);
    for(let i=0;i<8;i++) await Promise.resolve();
    expect(f.sessions).toHaveLength(1);
    expect(f.sessions[0].frames.length).toBeGreaterThan(0);
    expect(f.sessions[0].finish).not.toHaveBeenCalled();
    f.sessions[0].getDiagnostics=()=>({queuedAudioMs:40,audioTailMs:50,finalResponseMs:200});
    d.remoteCaptureDrained(16000,5,{phoneDrainMs:20,phoneDeliveryMs:30,phoneStopToDesktopMs:70});
    vi.advanceTimersByTime(1000);
    const pending=d.stop(); await vi.advanceTimersByTimeAsync(250); await pending;
    expect(f.history[0].timing).toMatchObject({source:"phone",provider:"seed-asr",mode:"streaming",quietMode:true,processing:"adaptive",phoneDrainMs:20,phoneDeliveryMs:30,phoneStopToDesktopMs:70,recognitionMs:250,totalAfterStopMs:250,queuedAudioMs:40,audioTailMs:50,finalResponseMs:200,outcome:"success"});
    expect(f.history[0].timing).not.toHaveProperty("captureDrainMs");
    expect(original).toEqual(desktopTone(2000));
    expect(f.sessions[0].frames).toEqual(renderQuietAudio([original], "adaptive", true).frames);
  });
  it("does not carry phone stop measurements into the next desktop recording", async()=>{
    seed(true);await d.start(true);
    d.remoteCaptureStarted({requested:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},actual:{},contextSampleRate:16000,streamReadyMs:1});
    d.remoteCapturePcm(desktopTone(),1);d.remoteCaptureDrained(16000,1,{phoneStopToDesktopMs:90});
    vi.advanceTimersByTime(1000);await d.stop();
    await d.start();d.pushPcm(desktopTone());vi.advanceTimersByTime(1000);await d.stop();
    expect(f.history[1].timing).toMatchObject({source:"desktop",outcome:"success"});
    expect(f.history[1].timing).not.toHaveProperty("phoneStopToDesktopMs");
  });
  it("retains failed recognition timings without claiming a final response", async()=>{
    seed(true);f.error=new Error("service rejected request");
    await d.start();d.pushPcm(desktopTone());for(let i=0;i<8;i++)await Promise.resolve();
    f.sessions[0].getDiagnostics=()=>({queuedAudioMs:200});
    vi.advanceTimersByTime(1000);await d.stop();
    expect(f.history[0].timing).toMatchObject({source:"desktop",outcome:"error",mode:"streaming",queuedAudioMs:200});
    expect(f.history[0].timing).not.toHaveProperty("finalResponseMs");
  });
});


describe("shared adaptive defaults", () => {
  it.each([["seed-asr", undefined], ["openai", undefined], ["seed-asr", 8], ["openai", 8]] as const)("sends desktop adaptive audio to mocked %s and ignores legacy gain %s", async (asrProvider, configuredGain) => {
    f.settings.quietFixedGainDb = configuredGain;
    f.settings.asrProvider = asrProvider;
    Object.assign(f.settings, { seedAsrAuthMode: "api-key", seedAsrApiKey: "test-only", seedAsrResourceId: "volc.seedasr.sauc.duration" });
    const input = desktopTone(80, 16137), chunks = [input.subarray(0, 37), input.subarray(37, 9999), input.subarray(9999)];
    await d.start();
    for (const frame of chunks) d.pushPcm(frame);
    await vi.advanceTimersByTimeAsync(1100);
    await d.stop();
    expect(f.sessions).toHaveLength(1);
    const flat = (frames: Int16Array[]) => frames.flatMap(frame => Array.from(frame));
    expect(flat(f.sessions[0].frames)).toEqual(flat(renderQuietAudio(chunks, "adaptive", true).frames));
    expect(f.history[0]).toMatchObject({ quietMode: true, processing: "adaptive", timing: { processing: "adaptive", mode: "streaming" } });
  });
  it.each(["legacy", "effects-off", "optimized"] as const)("ignores old %s settings and client fields for both legacy gains", async comparisonPreset => {
    const audio = desktopTone(80, 16037), original = audio.slice();
    for (const fixedGainDb of [12, 30]) {
      const phoneCapture = { comparisonPreset, processing: "highpass-fixed", fixedGainDb };
      Object.assign(f.settings, { quietMode: false, quietProcessing: "raw", quietFallbackProcessing: "raw", phoneCapture });
      const phone = phoneProtocolFixture();
      phone.control({ ...phoneStartMessage(47), ...phoneCapture, capturePolicy: undefined }); await phone.waitStarted();
      const before = f.sessions.length;
      const frames = await sendPhoneRecording(phone, audio, 47);
      expect(f.sessions).toHaveLength(before + 1);
      expect(f.sessions[before].frames).toEqual(renderQuietAudio(frames, "adaptive", true).frames);
      expect(audio).toEqual(original);
    }
  });
});


describe("phone adaptive processing ignores retired gain settings", () => {
  it.each(["seed-asr", "openai"] as const)("uses adaptive PCM for %s even with old fixed-gain fields", async asrProvider => {
    Object.assign(f.settings, { asrProvider, quietMode: false, quietProcessing: "highpass-fixed", quietFixedGainDb: 30,
      seedAsrAuthMode: "api-key", seedAsrApiKey: "fixture-key", seedAsrResourceId: "volc.seedasr.sauc.duration" });
    const phone = phoneProtocolFixture(); await startPhoneCapture(phone, asrProvider === "seed-asr" ? 601 : 602);
    const input = desktopTone(180, 16037);
    const frames = await sendPhoneRecording(phone, input, asrProvider === "seed-asr" ? 601 : 602);
    const flat = (chunks: Int16Array[]) => chunks.flatMap(chunk => Array.from(chunk));
    expect(flat(f.sessions[0]!.frames)).toEqual(flat(renderQuietAudio(frames, "adaptive", true).frames));
    expect(f.history[0]).toMatchObject({ source: "phone", processing: "adaptive", timing: { mode: "streaming" } });
  });
});

describe("desktop adaptive release", () => {
  it.each([200, 280, 300, 320])("uploads a %i ms take despite the legacy quiet flag", async ms => {
    f.settings.quietMode = false;
    const input = ms === 320 ? desktopTone(10, 5120) : tone(10, ms * 16);
    await d.start(); d.pushPcm(input); vi.advanceTimersByTime(ms);
    expect(f.sessions).toHaveLength(0);
    await d.stop("hold");
    expect(f.sessions).toHaveLength(1);
    expect(f.sessions[0].frames).toEqual(renderQuietAudio([input], "adaptive", true).frames);
    expect(f.sessions[0].finish).toHaveBeenCalledOnce();
    expect(f.history).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ raw: f.nextText, processing: "adaptive", durationMs: ms, audioSamples: input.length });
    expect(d.status()).toMatchObject({ state: "idle", partial: "" });
  });

  it("keeps the accidental tap guard and longer configured minimum", async () => {
    for (const [ms, minimum] of [[100, 300], [250, 750]] as const) {
      f.settings.minRecordMs = minimum;
      await d.start(); d.pushPcm(tone(10, ms * 16)); vi.advanceTimersByTime(ms); await d.stop();
      expect(d.isBusy()).toBe(false); expect(f.sessions).toHaveLength(0); expect(f.history).toHaveLength(0);
    }
  });

  it("uses a partial voice frame from recorder drain and retries a connection failure exactly once", async () => {
    const provider = await import("./recognition-provider");
    const open = vi.spyOn(provider, "startConfiguredAsr").mockRejectedValueOnce(new Error("fetch failed"));
    try {
      const frames = [new Int16Array(4800), tone(10, 173)];
      drain.mockImplementationOnce(async () => { d.pushPcm(frames[1]!); });
      await d.start(); d.pushPcm(frames[0]!); vi.advanceTimersByTime(320);
      expect(open).not.toHaveBeenCalled(); await d.stop();
      expect(open).toHaveBeenCalledTimes(2); expect(f.sessions).toHaveLength(1);
      expect(f.sessions[0].frames).toEqual(renderQuietAudio(frames, "adaptive", false).frames);
      expect(f.sessions[0].finish).toHaveBeenCalledOnce();
      expect(f.history).toHaveLength(1); expect(f.history[0].raw).toBe(f.nextText);
    } finally { open.mockRestore(); }
  });

  it.each(["recording", "finishing", "tail"])("Esc while %s discards late connections, PCM and transcripts", async phase => {
    const provider = await import("./recognition-provider");
    const session = { pushPcm: vi.fn(), finish: vi.fn(async () => "late text"), cancel: vi.fn() };
    let resolve!: (value: typeof session) => void;
    const opening = new Promise<typeof session>(yes => { resolve = yes; });
    const open = vi.spyOn(provider, "startConfiguredAsr").mockReturnValueOnce(opening);
    try {
      await d.start();
      d.pushPcm(phase === "tail" ? desktopTone(80, 5120 + 137) : desktopTone());
      expect(open).toHaveBeenCalledTimes(phase === "tail" ? 0 : 1);
      let stopped: Promise<void> | undefined;
      if (phase !== "recording") {
        vi.advanceTimersByTime(500); stopped = d.stop(); await vi.advanceTimersByTimeAsync(0);
        expect(d.status().state).toBe("transcribing");
      }
      expect(open).toHaveBeenCalledOnce(); expect(d.cancelByKey()).toBe(true);
      await stopped; expect(d.isBusy()).toBe(false);
      resolve(session); await vi.advanceTimersByTimeAsync(0);
      open.mock.calls[0]![1]!("late partial");
      expect(d.status()).toMatchObject({ state: "idle", partial: "" });
      expect(session.pushPcm).not.toHaveBeenCalled(); expect(session.cancel).toHaveBeenCalledOnce();
      expect(session.finish).not.toHaveBeenCalled(); expect(f.history).toHaveLength(0);
      expect(pasteText).not.toHaveBeenCalled(); expect(polishText).not.toHaveBeenCalled();
    } finally { open.mockRestore(); }
  });

  it("preserves the recognition budget for a released take queued behind a slow previous sentence", async () => {
    let release!: (value: string) => void;
    vi.mocked(polishText).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await d.start(); d.pushPcm(desktopTone()); vi.advanceTimersByTime(1000);
    const first = d.stop(); await vi.advanceTimersByTimeAsync(0);
    await d.start(); d.pushPcm(desktopTone(80, 5120 + 137)); vi.advanceTimersByTime(350);
    await d.stop(); await vi.advanceTimersByTimeAsync(26000);
    f.delayMs = 5000; release("first"); await first;
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.sessions).toHaveLength(2); expect(f.sessions[1].finish).toHaveBeenCalledOnce();
    expect(f.history).toHaveLength(2);
    expect(f.history[1]).toMatchObject({ raw: f.nextText, durationMs: 350, timing: { outcome: "success" } });
  });

  it("reports desktop quiet mode after a phone recording with the flag off", async () => {
    f.settings.quietMode = false;
    expect(d.status()).toMatchObject({ captureSource: "desktop", quietMode: true });
    const captureStates: [string, string | undefined, boolean | undefined][] = [];
    const status = d.status.bind(d);
    vi.spyOn(d, "status").mockImplementation(() => {
      const payload = status();
      if (payload.state === "recording" || payload.state === "connecting") {
        captureStates.push([payload.state, payload.captureSource, payload.quietMode]);
      }
      return payload;
    });
    await d.start(true); d.cancel();
    await d.start(); d.cancel();
    expect(captureStates).toEqual([
      ["connecting", "phone", true], ["recording", "phone", true], ["recording", "phone", true],
      ["connecting", "desktop", true], ["recording", "desktop", true], ["recording", "desktop", true],
    ]);
  });
});

describe("toggle-to-talk mode", () => {
  it("starts on first toggle press and stops, transcribes, and writes history on second press", async () => {
    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");
    expect(d.status().state).toBe("idle");
    expect(d.isBusy()).toBe(false);
    expect(f.sessions).toHaveLength(1);
    expect(f.history).toHaveLength(1);
    expect(f.history[0]?.raw).toBe("轻声输入内容");
  });

  it.each(["drain", "integrity"])("clears rewrite selection after a %s failure before ordinary dictation", async issue => {
    await d.toggle("rewrite");
    const token = send.mock.calls.find(call => call[0] === "recorder:start")![1].captureToken;
    d.captureMetadata({ kind: "start", captureToken: token, contextSampleRate: 16000 });
    d.capturePcm(desktopTone(), token, 1);
    vi.advanceTimersByTime(1000);
    if (issue === "drain") drain.mockRejectedValueOnce(new Error("pipe unavailable"));
    else d.captureProblem();
    await d.toggle("rewrite");
    expect(d.status().state).toBe("error");
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");
    expect(rewriteSelection).not.toHaveBeenCalled();
    expect(pasteText).not.toHaveBeenCalled();
    expect(f.history[1].text).toBe(f.nextText);
  });

  it("toggles rewrite on/off without calling copySelection twice and ignores mismatched keys", async () => {
    await d.toggle("rewrite");
    expect(copySelection).toHaveBeenCalledTimes(1);
    expect(d.status()).toMatchObject({ state: "recording", rewrite: true });
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);

    // Pressing normal dictation toggle while rewrite is active must be ignored.
    await d.toggle("hold");
    expect(d.status()).toMatchObject({ state: "recording", rewrite: true });
    expect(rewriteSelection).not.toHaveBeenCalled();

    // Second rewrite toggle press stops rewrite without re-copying selection.
    await d.toggle("rewrite");
    expect(copySelection).toHaveBeenCalledTimes(1);
    expect(rewriteSelection).toHaveBeenCalledTimes(1);
    expect(d.status().state).toBe("idle");
    expect(f.history).toHaveLength(1);
    expect(f.history[0]?.text).toBe("改写后文字");

    // Conversely, pressing rewrite toggle during normal dictation must be ignored.
    vi.mocked(copySelection).mockClear();
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("rewrite");
    expect(copySelection).not.toHaveBeenCalled();
    expect(d.status().state).toBe("recording");
    await d.toggle("hold");
    expect(d.status().state).toBe("idle");
    expect(f.history).toHaveLength(2);
  });

  it("ignores toggle presses during finalizing without entering queueStart and shows busy toast", async () => {
    let releasePolish!: (value: string) => void;
    vi.mocked(polishText).mockImplementationOnce(() => new Promise(resolve => { releasePolish = resolve; }));
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    const stopping = d.toggle("hold");
    await vi.advanceTimersByTimeAsync(0);
    const startsBefore = send.mock.calls.filter(c => c[0] === "recorder:start").length;

    await d.toggle("hold");
    await d.toggle("rewrite");
    expect(send.mock.calls.filter(c => c[0] === "recorder:start").length).toBe(startsBefore);
    expect(showToast).toHaveBeenCalledWith("toast.busy", "toast.busyBody", undefined, 2500);

    releasePolish("第一句");
    await stopping;
    await vi.advanceTimersByTimeAsync(0);
    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("idle");
    expect(f.sessions).toHaveLength(1);
    expect(f.history).toHaveLength(1);
  });

  it("ignores desktop toggle while a phone mic session is active, and resumes working once idle", async () => {
    await d.start(true);
    d.remoteCaptureStarted({ requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, actual: {}, contextSampleRate: 16000, streamReadyMs: 10 });
    d.remoteCapturePcm(desktopTone(), 1);
    vi.advanceTimersByTime(1000);

    await d.toggle("hold");
    await d.toggle("rewrite");
    expect(d.isRecording()).toBe(true);
    expect(d.status().captureSource).toBe("phone");
    expect(showToast).toHaveBeenCalledWith("toast.phoneRecording", "toast.phoneRecordingBody", undefined, 2500);
    expect(copySelection).not.toHaveBeenCalled();

    d.remoteCaptureDrained(16000);
    await d.stop();
    expect(d.status().state).toBe("idle");
    expect(f.history).toHaveLength(1);

    // After phone recording finishes, desktop toggle works normally again.
    await d.toggle("hold");
    expect(d.status()).toMatchObject({ state: "recording", captureSource: "desktop" });
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");
    expect(f.history).toHaveLength(2);
    expect(f.history[1]?.source).toBeUndefined();
  });

  it("blocks toggle entry while microphoneTest is active and allows it after stopping the test", async () => {
    const micTest = new MicrophoneTestState({
      unavailable: () => d.isBusy() || d.diagnosisStatus().armed,
      start: async () => undefined,
      stop: async () => undefined,
      reset: () => undefined,
    });
    const onMicUnavailable = vi.fn();
    const onToggle = createToggleHotkeyHandler({
      dictation: d,
      microphoneTest: micTest,
      onMicUnavailable,
    });

    await micTest.start();
    expect(micTest.isTesting()).toBe(true);
    await onToggle("hold");
    await onToggle("rewrite");
    await onToggle("translation");
    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("idle");
    expect(send).not.toHaveBeenCalled();
    expect(onMicUnavailable).not.toHaveBeenCalled();

    await micTest.stop();
    await onToggle("hold");
    expect(d.status().state).toBe("recording");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await onToggle("hold");
    expect(d.status().state).toBe("idle");
    expect(f.history).toHaveLength(1);
  });

  it("auto-stops toggle dictation after 180 seconds and completes normal recognition", async () => {
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    await vi.advanceTimersByTimeAsync(179_999);
    expect(d.status().state).toBe("recording");
    expect(f.history).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(d.status().state).toBe("idle");
    expect(d.isBusy()).toBe(false);
    expect(f.sessions).toHaveLength(1);
    expect(f.history).toHaveLength(1);
    expect(f.history[0]?.raw).toBe("轻声输入内容");
  });

  it("auto-stops toggle rewrite after 180 seconds and completes rewrite flow", async () => {
    await d.toggle("rewrite");
    d.pushPcm(desktopTone());
    await vi.advanceTimersByTimeAsync(180_000);
    expect(d.status().state).toBe("idle");
    expect(rewriteSelection).toHaveBeenCalledTimes(1);
    expect(f.history).toHaveLength(1);
    expect(f.history[0]?.text).toBe("改写后文字");
  });

  it("keeps the second start error visible for its full five seconds", async () => {
    f.settings.asrBaseUrl = "";
    await d.toggle("hold");
    expect(d.status().state).toBe("error");

    vi.advanceTimersByTime(4_000);
    await d.toggle("hold");
    const second = d.status();
    expect(second.state).toBe("error");

    vi.advanceTimersByTime(1_000);
    expect(d.status()).toMatchObject({ state: "error", message: second.message });
    vi.advanceTimersByTime(3_999);
    expect(d.status().state).toBe("error");
    vi.advanceTimersByTime(1);
    expect(d.status().state).toBe("idle");
  });

  it("clears the 180s timer directly on manual stop, cancel, and start failure, and never arms it for hold mode or diagnosis", async () => {
    const stopSpy = vi.spyOn(d, "stop");

    // 1. Manual stop leaves only the 60s recent audio timer.
    await d.toggle("hold");
    expect(vi.getTimerCount()).toBe(1);
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(10_000);
    await d.toggle("hold");
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(d.status()).toMatchObject({ state: "idle", partial: "" });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(stopSpy).toHaveBeenCalledTimes(1);

    // 2. Cancel clears the 180s timer immediately with zero timers left.
    await d.toggle("hold");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(50_000);
    d.cancel();
    expect(vi.getTimerCount()).toBe(0);

    // 3. Start failure clears the 180s timer (only the 5s error linger timer remains).
    f.settings.asrBaseUrl = "";
    await d.toggle("hold");
    expect(d.status().state).toBe("error");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(d.status().state).toBe("error");
    await vi.advanceTimersByTimeAsync(1);
    expect(d.status().state).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
    f.settings.asrBaseUrl = "https://example.test";

    // 4. Hold mode never arms a 180s timer.
    await d.start(false, false);
    expect(vi.getTimerCount()).toBe(0);
    d.cancel();

    // 5. Diagnosis capture triggered via toggle arms only its 120s timer, never the 180s toggle timer.
    d.armDiagnosis(true);
    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(d.status().state).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
    expect(saveDiagnosis).not.toHaveBeenCalled();
  });

  it.each(["second-toggle", "escape", "hold-release", "reconfigure"] as const)(
    "aborts pending rewrite copySelection without opening mic on %s",
    async (action) => {
      let resolveCopy!: (value: string) => void;
      vi.mocked(copySelection).mockImplementationOnce(() => new Promise<string>(resolve => { resolveCopy = resolve; }));

      const starting = action === "hold-release" ? d.startRewrite(false) : d.toggle("rewrite");
      await Promise.resolve();
      expect(d.hasPendingStart()).toBe(true);
      expect(send).not.toHaveBeenCalled();

      if (action === "second-toggle") {
        await d.toggle("rewrite");
      } else if (action === "escape") {
        expect(d.cancelByKey()).toBe(true);
      } else if (action === "hold-release") {
        await d.stop("rewrite");
      } else {
        d.cancelPendingStart();
      }

      // Physical clipboard copy lock stays held until copySelection resolves and restores clipboard.
      expect(d.hasPendingStart()).toBe(true);
      resolveCopy("选中的待改写文字");
      await starting;

      expect(d.hasPendingStart()).toBe(false);
      expect(send).not.toHaveBeenCalled();
      expect(d.isBusy()).toBe(false);
      expect(d.status().state).toBe("idle");
      expect(f.sessions).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("aborts rewrite start without opening mic when foreground window changes during copySelection", async () => {
    let resolveCopy!: (value: string) => void;
    vi.mocked(foregroundWindowKey).mockReturnValueOnce("window-a").mockReturnValueOnce("window-b");
    vi.mocked(copySelection).mockImplementationOnce(() => new Promise<string>(resolve => { resolveCopy = resolve; }));

    const starting = d.toggle("rewrite");
    await Promise.resolve();
    resolveCopy("选中的文字");
    await starting;

    expect(send).not.toHaveBeenCalled();
    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("idle");
    expect(showToast).toHaveBeenCalledWith("toast.rewriteFocusLost", "toast.rewriteFocusLostBody");
  });

  it("resets busy and recovers cleanly when finalizing throws while writing history", async () => {
    vi.mocked(addHistoryWithStats).mockImplementationOnce(() => {
      throw new Error("EACCES: history.json is read-only");
    });

    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");

    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("error");
    expect(f.history).toHaveLength(0);

    // Next toggle press immediately starts a fresh session and succeeds.
    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");

    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("idle");
    expect(f.history).toHaveLength(1);
    expect(f.history[0]?.raw).toBe("轻声输入内容");
  });

  it("does not re-enter copySelection or leak previous clipboard contents on 0/100/200ms triple-tap F8", async () => {
    let clipboardText = "PRIVATE_CLIPBOARD_SECRET";
    vi.mocked(copySelection).mockImplementation(async () => {
      const previous = clipboardText;
      const probe = "\u200b qingshuo-probe";
      clipboardText = probe;
      await new Promise(resolve => setTimeout(resolve, 60));
      // Simulate no selection copied by target app; only restore previous clipboard at 310ms.
      await new Promise(resolve => setTimeout(resolve, 250));
      const copied = clipboardText;
      const selection = copied === probe ? "" : copied;
      clipboardText = previous;
      return selection;
    });

    const first = d.toggle("rewrite"); // 0ms
    await vi.advanceTimersByTimeAsync(100);
    await d.toggle("rewrite"); // 100ms: cancels first rewrite start, but copySelection is still restoring clipboard
    await vi.advanceTimersByTimeAsync(100);
    await d.toggle("rewrite"); // 200ms: must be blocked by rewriteCopyInFlight, never re-entering copySelection

    expect(copySelection).toHaveBeenCalledTimes(1);
    expect(d.hasPendingStart()).toBe(true);

    await vi.advanceTimersByTimeAsync(110); // 310ms: first copySelection finishes and restores clipboard
    await first;
    await vi.advanceTimersByTimeAsync(400);

    expect(copySelection).toHaveBeenCalledTimes(1);
    expect(clipboardText).toBe("PRIVATE_CLIPBOARD_SECRET");
    expect(send).not.toHaveBeenCalled();
    expect(rewriteSelection).not.toHaveBeenCalled();
    expect(d.isBusy()).toBe(false);
    expect(d.hasPendingStart()).toBe(false);
    expect(d.status().state).toBe("idle");

    // Once copySelection has finished and restored the clipboard, a subsequent F8 works normally.
    vi.mocked(copySelection).mockResolvedValueOnce("新的选中文本");
    await d.toggle("rewrite");
    expect(d.status()).toMatchObject({ state: "recording", rewrite: true });
    d.cancel();
  });

  it("prevents interleaved hold F8 and RightCtrl from starting an unstoppable normal recording", async () => {
    let resolveCopy!: (value: string) => void;
    vi.mocked(copySelection).mockImplementationOnce(() => new Promise<string>(resolve => { resolveCopy = resolve; }));

    // 0ms hold F8 -> 120ms rewrite copySelection starts.
    const rewriteStart = d.startRewrite(false);
    await Promise.resolve();
    expect(d.hasPendingStart()).toBe(true);

    // 150ms hold RightCtrl -> 270ms normal hold start must be excluded while rewrite copy is in flight.
    await d.start(false, false);
    expect(send).not.toHaveBeenCalled();
    expect(d.isBusy()).toBe(false);

    // Releasing RightCtrl (stop("hold")) must neither hang nor cancel F8's pending rewrite.
    await d.stop("hold");
    expect(d.hasPendingStart()).toBe(true);

    // Once copySelection finishes, rewrite starts and releasing F8 stops it cleanly.
    resolveCopy("选中的待改写文字");
    await rewriteStart;
    expect(d.status()).toMatchObject({ state: "recording", rewrite: true });
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.stop("rewrite");
    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("idle");
    expect(rewriteSelection).toHaveBeenCalledTimes(1);
  });

  it("still resets busy and recovers even if recorder:stop throws during finalize error cleanup", async () => {
    vi.mocked(addHistoryWithStats).mockImplementationOnce(() => {
      throw new Error("EACCES: history write failed");
    });

    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    // Let the first recorder:stop in finalizeSession succeed so addHistoryWithStats throws,
    // then throw on the second recorder:stop inside finalize() error cleanup.
    let stopCalls = 0;
    send.mockImplementation((channel: string) => {
      if (channel === "recorder:stop" && ++stopCalls >= 2) throw new Error("webContents destroyed");
    });
    await d.toggle("hold");

    expect(addHistoryWithStats).toHaveBeenCalledOnce();
    expect(stopCalls).toBe(2);
    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("error");

    send.mockImplementation(() => undefined);
    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    d.cancel();
  });

  it("cancels the open ASR session and resets busy if the first recorder:stop throws before finishing handoff", async () => {
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    expect(f.sessions).toHaveLength(1);

    send.mockImplementation((channel: string) => {
      if (channel === "recorder:stop") throw new Error("webContents destroyed");
    });
    await d.toggle("hold");

    expect(f.sessions[0].cancel).toHaveBeenCalledOnce();
    expect(d.isBusy()).toBe(false);
    expect(d.status().state).toBe("error");

    send.mockImplementation(() => undefined);
    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    d.cancel();
  });

  it("still cancels ASR and resets busy if getSettings throws during finalizeSession and failureDetail", async () => {
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    expect(f.sessions).toHaveLength(1);

    vi.mocked(getSettings).mockImplementation(() => {
      throw new Error("corrupt config read");
    });
    await d.toggle("hold");

    expect(f.sessions[0].cancel).toHaveBeenCalledOnce();
    expect(d.isBusy()).toBe(false);

    vi.mocked(getSettings).mockImplementation(() => ({ ...f.settings }));
    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    d.cancel();
  });

  it("does not reject, releases Esc, leaves recording state, and recovers when both getSettings and t() throw during finalize", async () => {
    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    expect(f.sessions).toHaveLength(1);

    vi.mocked(unblockEscape).mockClear();
    vi.mocked(getSettings).mockImplementation(() => {
      throw new Error("fetch failed");
    });
    vi.mocked(i18nT).mockImplementation(() => {
      throw new Error("i18n config read failed");
    });

    await expect(d.toggle("hold")).resolves.toBeUndefined();
    expect(i18nT).toHaveBeenCalled();
    expect(f.sessions[0].cancel).toHaveBeenCalledOnce();
    expect(unblockEscape).toHaveBeenCalledOnce();
    expect(d.isBusy()).toBe(false);

    vi.mocked(getSettings).mockImplementation(() => ({ ...f.settings }));
    vi.mocked(i18nT).mockImplementation((s: string) => s);
    expect(["error", "idle"]).toContain(d.status().state);
    expect(d.status().message).toBe("Recording failed");

    await d.toggle("hold");
    expect(d.status().state).toBe("recording");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");
    expect(d.status().state).toBe("idle");
    expect(f.history).toHaveLength(1);
    expect(f.history[0]?.raw).toBe("轻声输入内容");
  });
});

describe("autoLearn live setting guard", () => {
  it("skips starting watchPastedText when autoLearn is turned off before paste finishes", async () => {
    f.settings.autoPaste = true;
    f.settings.autoLearn = true;
    f.settings.hotwords = [];
    vi.mocked(polishText).mockImplementationOnce(async (_s, text) => {
      f.settings.autoLearn = false;
      return text;
    });

    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");

    expect(pasteText).toHaveBeenCalledOnce();
    expect(f.history).toHaveLength(1);
    expect(d.status().state).toBe("idle");
    expect(watchPastedText).not.toHaveBeenCalled();
  });

  it("does not add hotwords or show toast when a pending watcher fires after autoLearn is disabled", async () => {
    f.settings.autoPaste = true;
    f.settings.autoLearn = true;
    f.settings.hotwords = [];
    let onLearn: ((items: Array<{ wrong: string; right: string }>) => void) | undefined;
    let onInaccessible: (() => void) | undefined;
    vi.mocked(watchPastedText).mockImplementationOnce((_text, learnCb, inaccessibleCb) => {
      onLearn = learnCb;
      onInaccessible = inaccessibleCb;
    });

    await d.toggle("hold");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("hold");

    expect(watchPastedText).toHaveBeenCalledOnce();
    expect(onLearn).toBeDefined();

    // User turns off autoLearn while the watcher is still running.
    f.settings.autoLearn = false;
    vi.mocked(setSettings).mockClear();
    showToast.mockClear();

    onLearn!([{ wrong: "答复", right: "回执" }]);
    onInaccessible?.();

    expect(setSettings).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe("voice translation sessions", () => {
  beforeEach(() => {
    f.settings.autoPaste = true;
    f.settings.autoLearn = true;
    f.settings.polishEnabled = false;
    f.settings.hotwords = [];
  });

  it.each([
    ["  ", "model"],
    ["invalid", "model"],
    ["ftp://example.test", "model"],
    ["https://example.test", "  "],
  ])("opens model settings without recording for endpoint %j and model %j", async (url, model) => {
    f.settings.polishBaseUrl = url;
    f.settings.polishModel = model;
    await d.toggle("translation");
    expect(openModelSettings).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledWith("toast.translateNoModel", "toast.translateNoModelBody");
    expect(send).not.toHaveBeenCalled();
    expect(d.status().state).toBe("idle");
  });

  it("keeps diagnosis armed when translation is requested", async () => {
    d.armDiagnosis(true);
    await d.toggle("translation");
    expect(d.diagnosisStatus()).toEqual({ armed: true });
    expect(showToast).toHaveBeenCalledWith("\u7b49\u5f85\u8bca\u65ad\u5f55\u97f3", expect.any(String));
    expect(send).not.toHaveBeenCalled();
    expect(d.status().state).toBe("idle");
  });

  it("starts translation with a local model and no API key", async () => {
    f.settings.polishBaseUrl = "http://localhost:11434/v1";
    f.settings.polishApiKey = "";
    await d.startTranslation();
    expect(d.status().state).toBe("recording");
    d.cancel();
  });

  it("isolates ownership, publishes the translation and skips learning", async () => {
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    for (const action of ["hold", "rewrite"] as const) {
      await d.toggle(action);
      await d.stop(action);
    }
    expect(d.status().state).toBe("recording");
    f.settings.translationTargetLanguage = "fr";
    await d.toggle("translation");
    expect(translateText).toHaveBeenCalledWith(expect.anything(), f.nextText, "ja", expect.any(AbortSignal));
    expect(pasteText).toHaveBeenCalledExactlyOnceWith("Translated text", expect.any(Function));
    expect(watchPastedText).not.toHaveBeenCalled();
    expect(polishText).not.toHaveBeenCalled();
    expect(polishTextStrict).not.toHaveBeenCalled();
    expect(f.history[0]).toMatchObject({ text: "Translated text", raw: f.nextText, translationTargetLanguage: "ja" });
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ state: "polishing", translating: true, partial: "Translated text" }));
    expect(d.status().translating).toBeUndefined();
    await d.start();
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.stop("hold");
    expect(f.history[1].text).toBe(f.nextText);
    expect(f.history[1].translationTargetLanguage).toBeUndefined();
  });

  describe("polish before translation", () => {
    beforeEach(async () => {
      f.settings.polishEnabled = true;
      await d.startTranslation();
      d.pushPcm(desktopTone());
      vi.advanceTimersByTime(1000);
    });

    it("publishes both stages and translates only the cleaned text", async () => {
      await d.stop("translation");
      const stages = broadcast.mock.calls.filter(([status]) => status.state === "polishing");
      expect(stages[0]![0].translating).toBeUndefined();
      expect(stages[1]![0].translating).toBe(true);
      expect(polishTextStrict).toHaveBeenCalledWith(expect.anything(), f.nextText, expect.any(AbortSignal));
      const signal = vi.mocked(polishTextStrict).mock.calls[0]![2];
      expect(translateText).toHaveBeenCalledWith(expect.anything(), "Cleaned text", "ja", signal);
      expect(f.history[0]).toMatchObject({ text: "Translated text", raw: f.nextText, translationTargetLanguage: "ja" });
      expect(watchPastedText).not.toHaveBeenCalled();
    });

    it.each([["network", "network"], ["timeout", "timeout"], ["empty", "protocol"]] as const)(
      "keeps the failed recording after polish %s and retries with the original target", async (error, failureKind) => {
        vi.mocked(polishTextStrict).mockResolvedValueOnce({ error });
        await d.stop("translation");
        expect(d.status()).toMatchObject({ state: "error", canRetry: true });
        expect(f.history[0]).toMatchObject({ status: "failed", failureKind, translationTargetLanguage: "ja" });
        expect(translateText).not.toHaveBeenCalled();
        expect(pasteText).not.toHaveBeenCalled();
        expect(clipboard.writeText).not.toHaveBeenCalled();
        f.settings.translationTargetLanguage = "de";
        expect(await d.retryLast()).toBe(true);
        expect(translateText).toHaveBeenCalledWith(expect.anything(), "Cleaned text", "ja", expect.any(AbortSignal));
      },
    );

    it.each(["polish", "handoff", "translation"])("discards results on Esc during %s", async stage => {
      if (stage === "translation") {
        vi.mocked(translateText).mockImplementationOnce(async () => {
          d.cancelByKey();
          return "Late translation";
        });
      } else if (stage === "polish") {
        vi.mocked(polishTextStrict).mockImplementationOnce(async () => {
          d.cancelByKey();
          return { error: "aborted" };
        });
      } else {
        broadcast.mockImplementation(status => {
          if (status.state === "polishing" && status.translating) d.cancelByKey();
        });
      }
      try {
        await d.stop("translation");
      } finally {
        broadcast.mockReset();
      }
      expect(vi.mocked(polishTextStrict).mock.calls[0]![2]?.aborted).toBe(true);
      expect(translateText).toHaveBeenCalledTimes(stage === "translation" ? 1 : 0);
      expect(d.status()).toMatchObject({ state: "idle", canRetry: false });
      expect(f.history).toHaveLength(0);
      expect(pasteText).not.toHaveBeenCalled();
      expect(clipboard.writeText).not.toHaveBeenCalled();
    });

    it.each([
      { existing: 0, cleanupFails: false },
      { existing: 20, cleanupFails: false },
      { existing: 0, cleanupFails: true },
    ])("cancels during the failure audio write with $existing existing files and cleanupFails=$cleanupFails", async ({ existing, cleanupFails }) => {
      const dir = await mkdtemp(join(tmpdir(), "translation-cancel-"));
      const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
      try {
        const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
        const asr = await vi.importActual<typeof import("./asr")>("./asr");
        const audioDir = join(dir, "failed-audio");
        await fs.mkdir(audioDir);
        const previous = Array.from({ length: existing }, (_, index) => `previous-${index}.wav`);
        await Promise.all(previous.map(name => fs.writeFile(join(audioDir, name), asr.pcmToWav([desktopTone()]))));
        f.settings.keepFailedAudio = true;
        vi.mocked(pcmToWav).mockImplementationOnce(asr.pcmToWav);
        vi.mocked(polishTextStrict).mockResolvedValueOnce({ error: "timeout" });
        vi.mocked(writeFile).mockImplementationOnce(async (file, data) => {
          await fs.writeFile(file, data);
          if (cleanupFails) vi.mocked(rm).mockRejectedValueOnce(new Error("File locked"));
          d.cancelByKey();
        });
        await d.stop("translation");
        expect(writeFile).toHaveBeenCalledOnce();
        expect(rm).toHaveBeenCalledWith(vi.mocked(writeFile).mock.calls[0]![0], { force: true });
        if (!cleanupFails) expect((await readdir(audioDir)).sort()).toEqual(previous.sort());
        expect(f.history).toHaveLength(0);
        expect(d.status()).toMatchObject({ state: "idle", canRetry: false });
        expect(broadcast).not.toHaveBeenCalledWith(expect.objectContaining({ state: "error" }));
        expect(showToast).not.toHaveBeenCalledWith("toast.translateFailed", "toast.translateFailedBody");
        expect(showToast).toHaveBeenCalledWith("toast.canceled", "toast.canceledBody", undefined, 2500);
      } finally {
        getPath.mockRestore();
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  it.each([["network", "network"], ["timeout", "timeout"], ["http", "protocol"]] as const)(
    "retains the original target for retryLast after %s", async (error, failureKind) => {
      vi.mocked(translateText).mockResolvedValueOnce(error === "http" ? { error, status: 503 } : { error });
      await d.startTranslation();
      d.pushPcm(desktopTone());
      vi.advanceTimersByTime(1000);
      await d.stop("translation");
      expect(d.status()).toMatchObject({ state: "error", canRetry: true });
      expect(f.history[0]).toMatchObject({ status: "failed", failureKind, translationTargetLanguage: "ja" });
      expect(pasteText).not.toHaveBeenCalled();
      expect(clipboard.writeText).not.toHaveBeenCalled();
      f.settings.translationTargetLanguage = "de";
      expect(await d.retryLast()).toBe(true);
      expect(translateText).toHaveBeenLastCalledWith(expect.anything(), f.nextText, "ja", expect.any(AbortSignal));
      expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("Translated text");
      expect(pasteText).not.toHaveBeenCalled();
      expect(f.history[0]).toMatchObject({ raw: f.nextText, text: "Translated text", translationTargetLanguage: "ja" });
      expect(await d.retryLast()).toBe(false);
    },
  );

  it.each([
    ["ftp://example.test", "model"],
    ["invalid", "model"],
    ["https://example.test", "  "],
  ])("keeps failed translation audio when retry settings are invalid (%j, %j)", async (url, model) => {
    vi.mocked(translateText).mockResolvedValueOnce({ error: "network" });
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("translation");
    f.settings.polishBaseUrl = url;
    f.settings.polishModel = model;
    expect(await d.retryLast()).toBe(false);
    expect(d.status()).toMatchObject({ state: "error", canRetry: true });
    expect(openModelSettings).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledWith("toast.translateNoModel", "toast.translateNoModelBody");
    expect(f.sessions).toHaveLength(1);
    expect(translateText).toHaveBeenCalledOnce();
    f.settings.polishBaseUrl = "http://localhost:11434/v1";
    f.settings.polishModel = "local";
    expect(await d.retryLast()).toBe(true);
    expect(f.history[0].text).toBe("Translated text");
  });

  it.each([
    ["file:///model", "model"],
    ["https://example.test", ""],
  ])("blocks history translation before ASR for invalid settings (%j, %j)", async (url, model) => {
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("translation");
    const id = f.history[0].id;
    f.settings.polishBaseUrl = url;
    f.settings.polishModel = model;
    expect(await d.retryHistory(id)).toEqual({ ok: false, detail: "toast.translateNoModelBody" });
    expect(d.status()).toMatchObject({ state: "idle", retryableRecording: { id } });
    expect(openModelSettings).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledWith("toast.translateNoModel", "toast.translateNoModelBody");
    expect(f.sessions).toHaveLength(1);
    expect(translateText).toHaveBeenCalledOnce();
    f.settings.polishBaseUrl = "https://example.test";
    f.settings.polishModel = "model";
    expect(await d.retryHistory(id)).toEqual({ ok: true, detail: "Translated text" });
  });

  it("consumes the retry window once and allows a fresh translation from error", async () => {
    vi.mocked(translateText).mockResolvedValueOnce({ error: "empty" }).mockResolvedValueOnce({ error: "badResponse" });
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("translation");
    expect(await d.retryLast()).toBe(true);
    expect(d.status()).toMatchObject({ state: "error", canRetry: false });
    expect(await d.retryLast()).toBe(false);
    await d.toggle("translation");
    expect(d.status().state).toBe("recording");
  });

  it("retries history with its original target and copies the result only", async () => {
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    await d.toggle("translation");
    vi.mocked(pasteText).mockClear();
    f.settings.translationTargetLanguage = "es";
    vi.mocked(translateText).mockResolvedValueOnce("New translation");
    expect(await d.retryHistory(f.history[0].id)).toEqual({ ok: true, detail: "New translation" });
    expect(translateText).toHaveBeenLastCalledWith(expect.anything(), f.nextText, "ja", expect.any(AbortSignal));
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("New translation");
    expect(pasteText).not.toHaveBeenCalled();
  });

  it.each([false, true])("retries retained translation history after expiry with polishEnabled=%s", async polishEnabled => {
    const dir = await mkdtemp(join(tmpdir(), "translation-retry-"));
    const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
    try {
      const asr = await vi.importActual<typeof import("./asr")>("./asr");
      vi.mocked(pcmToWav).mockImplementationOnce(asr.pcmToWav);
      f.settings.keepFailedAudio = true;
      f.settings.polishEnabled = polishEnabled;
      if (polishEnabled) {
        vi.mocked(polishTextStrict).mockResolvedValueOnce({ error: "timeout" }).mockResolvedValueOnce({ error: "network" });
      } else {
        vi.mocked(translateText).mockResolvedValueOnce({ error: "network" });
      }
      await d.toggle("translation");
      d.pushPcm(desktopTone());
      vi.advanceTimersByTime(1000);
      await d.toggle("translation");
      const entry = f.history[0];
      expect(entry.audioFile).toBe(join(dir, "failed-audio", entry.id + ".wav"));
      expect(await readFile(entry.audioFile)).toEqual(asr.pcmToWav([desktopTone()]));
      await vi.advanceTimersByTimeAsync(60000);
      f.settings.translationTargetLanguage = "fr";
      if (polishEnabled) {
        const failed = { ...entry };
        expect((await d.retryHistory(entry.id)).ok).toBe(false);
        expect(entry).toEqual(failed);
        expect(translateText).not.toHaveBeenCalled();
        expect(d["translateAbort"]).toBeNull();
      }
      expect(await d.retryHistory(entry.id)).toEqual({ ok: true, detail: "Translated text" });
      expect(d["translateAbort"]).toBeNull();
      const signal = polishEnabled ? vi.mocked(polishTextStrict).mock.calls[2]![2] : expect.any(AbortSignal);
      expect(translateText).toHaveBeenLastCalledWith(expect.anything(), polishEnabled ? "Cleaned text" : f.nextText, "ja", signal);
      expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith("Translated text");
      expect(pasteText).not.toHaveBeenCalled();
      expect(entry).toMatchObject({ text: "Translated text", raw: f.nextText, translationTargetLanguage: "ja" });
    } finally {
      getPath.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("aborts the translation on Esc without writing failure history", async () => {
    vi.mocked(translateText).mockImplementationOnce((_settings, _raw, _target, signal) =>
      new Promise(resolve => signal!.addEventListener("abort", () => resolve({ error: "aborted" }))));
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    vi.advanceTimersByTime(1000);
    const stopping = d.toggle("translation");
    await vi.advanceTimersByTimeAsync(0);
    expect(d.status()).toMatchObject({ state: "polishing", translating: true });
    await d.toggle("translation");
    expect(showToast).toHaveBeenCalledWith("toast.busy", "toast.busyBody", undefined, 2500);
    expect(d.cancelByKey()).toBe(true);
    await stopping;
    expect(d.status()).toMatchObject({ state: "idle", canRetry: false });
    expect(f.history).toHaveLength(0);
    expect(pasteText).not.toHaveBeenCalled();
  });

  it("protects an active phone recording from both translation entry points", async () => {
    await d.start(true);
    await d.startTranslation();
    await d.toggle("translation");
    await d.stop("translation");
    expect(d.status().captureSource).toBe("phone");
    expect(d.isRecording()).toBe(true);
    expect(showToast).toHaveBeenCalledTimes(2);
    expect(showToast).toHaveBeenCalledWith("toast.phoneRecording", "toast.phoneRecordingBody", undefined, 2500);
    d.cancel();
  });

  it("auto-stops translation after 180 seconds in toggle mode", async () => {
    await d.toggle("translation");
    d.pushPcm(desktopTone());
    await vi.advanceTimersByTimeAsync(179999);
    expect(d.isRecording()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(d.status().state).toBe("idle");
    expect(translateText).toHaveBeenCalledOnce();
  });
});
