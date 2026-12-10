import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../shared/types";

const f = vi.hoisted(() => ({ settings: {} as Settings, sessions: [] as any[], history: [] as any[], nextText: "轻声输入内容", replies: [] as string[], delayMs: 0, fail: false, sockets: [] as any[] }));
vi.mock("electron", () => ({ app: {getPath: () => "unused"}, BrowserWindow: {}, clipboard:{writeText:vi.fn()}, globalShortcut:{register:vi.fn(),unregister:vi.fn()} }));
vi.mock("electron-log/main.js", () => ({default:{info:vi.fn(),warn:vi.fn(),error:vi.fn()}}));
vi.mock("./escblock", () => ({blockEscape:() => true,unblockEscape:vi.fn()}));
vi.mock("./activeapp", () => ({foregroundPid:()=>0,foregroundWindowKey:()=>"target",hasPasteTarget:()=>true,isTerminalForeground:()=>false}));
vi.mock("./asr", () => {
  function open() { const frames: Int16Array[]=[]; const s={frames,pushPcm:vi.fn((frame:Int16Array)=>frames.push(frame)),cancel:vi.fn(),finish:vi.fn(async()=>{if(f.delayMs) await new Promise(resolve=>setTimeout(resolve,f.delayMs)); if(f.fail)throw new Error("temporary outage");return f.replies.length ? f.replies.shift()! : f.nextText;})}; f.sessions.push(s); return s; }
  return {pcmToWav:vi.fn(),preconnectAsr:vi.fn(),startOpenAiAsrSession:open,startLocalAsrSession:open,startChatgptAsrSession:open};
});
vi.mock("./chunked-asr", () => ({startChunkedOpenAiSession:vi.fn(()=>{const s={frames:[] as Int16Array[],pushPcm:vi.fn((frame:Int16Array)=>s.frames.push(frame)),cancel:vi.fn(),finish:vi.fn(async()=>f.nextText)};f.sessions.push(s);return s;})}));
vi.mock("./chatgpt", () => ({warmChatgpt:vi.fn()}));
vi.mock("./doubao", () => ({ensureBridge:vi.fn(),hasAppKey:()=>false,startDoubaoSession:vi.fn()}));
vi.mock("./hotwords", () => ({correctHotwords:(s:string)=>s}));
vi.mock("./localasr", () => ({isSherpaModel:()=>false,isSherpaModelLoading:()=>false,localModelStatus:()=>({downloaded:true}),onSherpaModelLoaded:vi.fn(),prewarmSherpa:vi.fn()}));
vi.mock("./i18n", () => ({t:(s:string)=>s,currentLanguage:()=>"zh-CN"}));
vi.mock("./mute", () => ({muteForRecording:vi.fn(),unmuteAfterRecording:vi.fn()}));
vi.mock("./paste", () => ({copySelection:vi.fn(async()=>"选择的文字"),pasteText:vi.fn(async()=>true)}));
vi.mock("./polish", () => ({deformatForTerminal:(s:string)=>s,polishText:vi.fn(async(_s:Settings,text:string)=>text),preconnectPolish:vi.fn(),rewriteSelection:vi.fn(async()=>"改写后文字"),usesLlmPolish:()=>false}));
vi.mock("./store", () => ({getSettings:()=>({...f.settings}),setSettings:vi.fn(),addHistory:vi.fn((h:any)=>f.history.push(h)),addHistoryWithStats:vi.fn((h:any)=>f.history.push(h)),addStats:vi.fn(),getHistory:()=>f.history,updateHistoryItem:vi.fn((id:string,patch:any)=>{const h=f.history.find((h:any)=>h.id===id);if(h)Object.assign(h,patch);return h;})}));
vi.mock("./watchedit", () => ({watchPastedText:vi.fn()}));

// Real Dictation.start/forgetRecordings, connector callbacks and receiver;
// only platform, ASR and socket edges are replaced. No network ASR is invoked.
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(async () => "test-qr") } }));
vi.mock("../../../relay/src/phone", () => ({ phonePage: vi.fn() }));
vi.mock("ws", async () => {
  const { EventEmitter } = await import("node:events");
  class Socket extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    sent: Record<string, any>[] = [];
    constructor() { super(); f.sockets.push(this); }
    send(data: string) { this.sent.push(JSON.parse(data)); }
    terminate() { this.readyState = 3; this.emit("close"); }
    ping() {}
  }
  return { WebSocket: Socket, WebSocketServer: class {} };
});
import { Dictation } from "./dictation";
import { PHONE_PCM_MAGIC, type PhoneCaptureTiming } from "./phone-capture";
import { broadcastToPhones, configureRemoteMic, remoteCaptureConfig, startRemoteMic, stopRemoteMic } from "./remotemic";
import type { StatusPayload } from "../shared/types";
import log from "electron-log/main.js";

let d: Dictation;
let wire: any;
let statuses: StatusPayload[];
let cancel = vi.fn<() => void>();
let drained = vi.fn<(samples: number, firstFrameMs?: number, timing?: PhoneCaptureTiming) => void>();
const control = (message: unknown) => wire.emit("message", Buffer.from(JSON.stringify(message)), false);
const start = (id = 101) => control({ type: "start", id, protocol: 2, sampleRate: 16000, contextSampleRate: 16000 });
function pcm(id = 101, sequence = 1) {
  const frame = Buffer.alloc(16 + 640);
  frame.writeUInt32LE(PHONE_PCM_MAGIC, 0); frame.writeUInt32LE(id, 4);
  frame.writeUInt32LE(sequence, 8); frame.writeUInt32LE(320, 12);
  for (let i = 0; i < 320; i++) frame.writeInt16LE(i % 2 ? 1000 : -1000, 16 + i * 2);
  wire.emit("message", frame, true);
}
async function settled() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
beforeEach(async () => {
  vi.useFakeTimers(); vi.clearAllMocks(); f.sessions = []; f.sockets = []; f.history = [];
  f.settings = { asrProvider: "openai", asrBaseUrl: "https://example.test", asrModel: "test",
    quietMode: false, minRecordMs: 300, autoPaste: false, autoLearn: false,
    keepFailedAudio: false, hotkeyHold: "RightCtrl" } as Settings;
  statuses = [];
  d = new Dictation({ recorder: () => null, drainRecorder: async () => {},
    broadcast: payload => { statuses.push(payload); broadcastToPhones(payload); },
    pushSettings: vi.fn(), showToast: vi.fn(), openModelSettings: vi.fn() });
  cancel = vi.fn(() => d.cancel());
  drained = vi.fn((samples, firstFrameMs, timing) => d.remoteCaptureDrained(samples, firstFrameMs, timing));
  configureRemoteMic({ start: capture => { const opening = d.start(true, capture.profile); d.remoteCaptureStarted(capture); return opening; },
    stop: () => d.stop(), cancel, pushPcm: (frame, sequence) => d.remoteCapturePcm(frame, sequence),
    drained,
    isBusy: () => d.isBusy(), onClients: vi.fn() });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ service: "qingshuo-relay", protocol: 2 }) })));
  await startRemoteMic("relay", "http://127.0.0.1:8787", "ab".repeat(16));
  wire = f.sockets[0]; wire.emit("open"); control({ type: "peer", connected: true }); wire.sent = [];
});
afterEach(async () => {
  d.cancel(); await settled(); await stopRemoteMic(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("production Dictation / phone receiver startup ownership", () => {
  it("forwards bounded stop timing as drained's third argument only after the complete stop", async () => {
    start(); await settled(); pcm();
    control({ type: "stop-request", id: 101 });
    expect(drained).not.toHaveBeenCalled();
    expect(d.status()).toMatchObject({ state: "recording", captureSource: "phone" });
    pcm(101, 2);
    control({ type: "stop", id: 101, frames: 2, samples: 640, firstFrameMs: 8,
      phoneDrainMs: 12.5, phoneDeliveryMs: 7, phoneStopToDesktopMs: "untrusted", transcript: "private" });
    expect(drained).toHaveBeenCalledExactlyOnceWith(640, 8, {
      phoneDrainMs: 12.5, phoneDeliveryMs: 7, phoneStopToDesktopMs: expect.any(Number),
    });
    expect(log.info).toHaveBeenCalledWith("phone capture completed", {
      id: 101, frames: 2, samples: 640, audioMs: 40, firstFrameMs: 8,
      phoneDrainMs: 12.5, phoneDeliveryMs: 7, phoneStopToDesktopMs: expect.any(Number),
    });
    await settled();
  });

  it.each([
    { previous: "idle", source: "desktop" },
    { previous: "idle", source: "phone" },
    { previous: "error", source: "phone" },
  ] as const)("does not stamp old $source $previous from forgetRecordings with the new phone id", async ({ previous, source }) => {
    if (previous === "idle" && source === "phone") {
      await d.start(true); d.cancel();
      f.sessions = []; statuses = []; wire.sent = [];
    }
    if (previous === "error") {
      f.settings.asrBaseUrl = ""; await d.start(true); f.settings.asrBaseUrl = "https://example.test";
      expect(d.status().state).toBe("error");
      statuses = []; wire.sent = [];
    }
    start(); await settled();
    // Real broadcast from forgetRecordings, before report(connecting).
    expect(statuses[0]).toMatchObject({ state: previous, captureSource: source });
    expect(wire.sent.filter((m: any) => m.type === "status" && m.id === 101 && ["idle", "error"].includes(m.state))).toEqual([]);
    expect(wire.sent).toContainEqual({ type: "accepted", id: 101 });
    const startupStatuses = wire.sent.filter((m: any) => m.type === "status");
    expect(startupStatuses[0]).toMatchObject({ id: 101, state: "connecting", captureSource: "phone" });
    expect(startupStatuses.length).toBeGreaterThan(1);
    expect(startupStatuses.slice(1).every((m: any) => m.id === 101 && m.state === "recording" && m.captureSource === "phone")).toBe(true);
    // Every fresh phone start initializes synchronously, including from error.
    expect(wire.sent[0].type).toBe("status");
    pcm(); await settled();
    expect(d.status()).toMatchObject({ state: "recording", captureSource: "phone" });
    expect(f.sessions).toHaveLength(1);
    expect(f.sessions[0].frames).toHaveLength(1);
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining("dictation pcm: first frame"));
    start(102); expect(wire.sent.at(-1)).toEqual({ type: "busy", id: 102 });
  });
  it("completes a quiet phone restart from configuration error with its immediate capture metadata", async () => {
    f.settings.asrBaseUrl = ""; start(); await settled();
    expect(d.status().state).toBe("error");
    f.settings.asrBaseUrl = "https://example.test"; f.settings.quietMode = true; f.settings.quietEchoCancellation = false;
    control({ type: "start", id: 102, protocol: 2, sampleRate: 16000, contextSampleRate: 16000,
      requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      trackSettings: { sampleRate: 48000, channelCount: 1 }, streamReadyMs: 42 });
    await settled();
    for (let sequence = 1; sequence <= 50; sequence++) pcm(102, sequence);
    vi.advanceTimersByTime(1000);
    control({ type: "stop", id: 102, frames: 50, samples: 16000, firstFrameMs: 18 }); await settled();
    await vi.advanceTimersByTimeAsync(0);
    expect(log.info).toHaveBeenCalledWith("capture settings", expect.objectContaining({
      requested: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      actual: { sampleRate: 48000, channelCount: 1 }, contextSampleRate: 16000, streamReadyMs: 42,
    }));
    expect(f.history).toHaveLength(1);
    expect(f.history[0]).toMatchObject({ source: "phone", quietMode: true,
      raw: "轻声输入内容", audioSamples: 16000, audioComplete: true });
    expect(wire.sent).toContainEqual(expect.objectContaining({ type: "status", id: 102, state: "idle" }));
  });
  it("keeps a genuine startup configuration error tied to the new id and releases it", async () => {
    f.settings.asrBaseUrl = ""; start(); await settled();
    expect(wire.sent).toContainEqual(expect.objectContaining({ type: "status", id: 101, state: "error", captureSource: "phone" }));
    expect(d.isBusy()).toBe(false);
    f.settings.asrBaseUrl = "https://example.test"; start(102); await settled(); pcm(102); await settled();
    expect(f.sessions.at(-1)?.frames).toHaveLength(1);
  });
  it.each(["cancel", "disconnect"])("releases the owning connection on %s and accepts the next id", async reason => {
    start(); pcm(); await settled();
    if (reason === "cancel") control({ type: "cancel", id: 101 });
    else { control({ type: "peer", connected: false }); control({ type: "peer", connected: true }); }
    await settled(); expect(cancel).toHaveBeenCalledOnce(); expect(d.isBusy()).toBe(false);
    start(102); control({ type: "cancel", id: 101 }); pcm(101); pcm(102); await settled();
    expect(f.sessions.at(-1)?.frames).toHaveLength(1);
    expect(d.status()).toMatchObject({ state: "recording", captureSource: "phone" });
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("preserves terminal status for a real desktop cancellation after recording starts", async () => {
    start(); pcm(); await settled(); d.cancel();
    expect(wire.sent).toContainEqual(expect.objectContaining({ type: "status", id: 101, state: "idle" }));
    start(102); pcm(102); await settled(); expect(f.sessions.at(-1)?.frames).toHaveLength(1);
  });
});


describe("mobile capture settings isolation", () => {
  const settings = { quietMode: true, quietEchoCancellation: true } as Settings;
  it("defaults LAN phones to all audio effects off and 0 dB without changing hidden public settings", () => {
    expect(remoteCaptureConfig(settings, true)).toEqual({ quietMode: true, comparisonPreset: "optimized",
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, processing: "highpass-fixed", fixedGainDb: 0 });
    expect(remoteCaptureConfig(settings, false)).toEqual({ quietMode: true, echoCancellation: true });
    expect(settings).toEqual({ quietMode: true, quietEchoCancellation: true });
  });
  it("keeps A on legacy audio, switches only effects in B, and keeps C custom settings scoped to C", () => {
    const phoneCapture = { echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      processing: "raw", fixedGainDb: 12 } as const;
    const config = (comparisonPreset: "legacy" | "effects-off" | "optimized") =>
      remoteCaptureConfig({ ...settings, phoneCapture: { ...phoneCapture, comparisonPreset } }, true);
    expect(config("legacy")).toEqual({ quietMode: true, comparisonPreset: "legacy", echoCancellation: true });
    expect(config("effects-off")).toEqual({ quietMode: true, comparisonPreset: "effects-off",
      echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    expect(config("optimized")).toEqual({ quietMode: true, ...phoneCapture, comparisonPreset: "optimized" });
  });
});
