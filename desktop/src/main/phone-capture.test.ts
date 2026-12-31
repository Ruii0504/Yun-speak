import { afterEach, describe, expect, it, vi } from "vitest";
import vm from "node:vm";
import ts from "typescript";
import { phonePage } from "../../../relay/src/phone";
import { PhoneCaptureReceiver, PHONE_PCM_MAGIC, type PhoneCaptureStart } from "./phone-capture";
import { PHONE_DIAGNOSIS_MAGIC, type PhoneCaptureEvidence } from "./phone-capture-tap";
import { relayAddress } from "./relay-address";
const requested = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
function fixture() {
 const c = {isBusy:vi.fn(()=>false),start:vi.fn(async(_capture:PhoneCaptureStart)=>{}),pcm:vi.fn(),drained:vi.fn(),stop:vi.fn(async()=>{}),cancel:vi.fn(),send:vi.fn(),completed:vi.fn(),diagnostic:vi.fn()};
 const receiver = new PhoneCaptureReceiver(c);
 const control=(data:unknown)=>receiver.message(Buffer.from(JSON.stringify(data)),false);
 const start=(id=1)=>control({type:"start",protocol:2,id,sampleRate:16000,contextSampleRate:16000,requested,trackSettings:{sampleRate:48000,deviceId:"must-not-log",noiseSuppression:false},streamReadyMs:12});
 const pcm=(id=1,sequence=1,values=[8,9,10])=>{const b=Buffer.alloc(16+values.length*2);b.writeUInt32LE(PHONE_PCM_MAGIC,0);b.writeUInt32LE(id,4);b.writeUInt32LE(sequence,8);b.writeUInt32LE(values.length,12);values.forEach((v,i)=>b.writeInt16LE(v,16+2*i));receiver.message(b,true);};
 return {c,receiver,control,start,pcm};
}
describe("phone complete-audio protocol",()=>{
 it("commits exactly once after every ordered sample including the short final frame",async()=>{const f=fixture();f.start();f.pcm();f.pcm(1,2,[-4]);f.control({type:"stop",id:1,frames:2,samples:4,firstFrameMs:19});f.control({type:"stop",id:1,frames:2,samples:4});await Promise.resolve();expect(f.c.pcm.mock.calls.map(c=>Array.from(c[0]))).toEqual([[8,9,10],[-4]]);expect(f.c.drained).toHaveBeenCalledWith(4,19);expect(f.c.stop).toHaveBeenCalledOnce();expect(f.c.cancel).not.toHaveBeenCalled();expect(f.c.completed).toHaveBeenCalledWith(expect.objectContaining({samples:4,audioMs:.25}));});
 it("rejects a lost frame before any ASR submission",()=>{const f=fixture();f.start();f.pcm(1,2);f.control({type:"stop",id:1,frames:1,samples:3});expect(f.c.cancel).toHaveBeenCalledOnce();expect(f.c.pcm).not.toHaveBeenCalled();expect(f.c.stop).not.toHaveBeenCalled();});
 it("rejects sample-count disagreement and preserves no apparently complete commit",()=>{const f=fixture();f.start();f.pcm();f.control({type:"stop",id:1,frames:1,samples:4});expect(f.c.stop).not.toHaveBeenCalled();expect(f.c.cancel).toHaveBeenCalledOnce();});
 it("cancels on peer loss and ignores stale PCM, cancel and stop from the former session",()=>{const f=fixture();f.start(1);f.receiver.disconnect();f.start(2);f.pcm(1);f.control({type:"cancel",id:1});f.control({type:"stop",id:1,frames:0,samples:0});f.pcm(2);expect(f.c.cancel).toHaveBeenCalledOnce();expect(f.c.stop).not.toHaveBeenCalled();expect(f.c.pcm).toHaveBeenCalledOnce();});
 it("deduplicates completed start IDs and an in-flight repeated start",()=>{const f=fixture();f.start();f.start();expect(f.c.start).toHaveBeenCalledOnce();f.control({type:"stop",id:1,frames:0,samples:0});f.start();expect(f.c.start).toHaveBeenCalledOnce();});
 it("does not interrupt an occupied computer dictation",()=>{const f=fixture();f.c.isBusy.mockReturnValue(true);f.start();f.pcm();expect(f.c.start).not.toHaveBeenCalled();expect(f.c.pcm).not.toHaveBeenCalled();expect(f.c.cancel).not.toHaveBeenCalled();expect(f.c.send).toHaveBeenCalledWith({type:"busy",id:1});});
 it("records actual capture properties without device IDs or labels",()=>{const f=fixture();f.start();expect(f.c.start).toHaveBeenCalledWith({id:1,requested:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},actual:{sampleRate:48000,noiseSuppression:false},contextSampleRate:16000,streamReadyMs:12});});
 it("drops capture ownership on desktop cancellation and ignores the late phone stop",()=>{const f=fixture();f.start();f.receiver.finished();f.control({type:"stop",id:1,frames:0,samples:0});expect(f.c.stop).not.toHaveBeenCalled();});
 it("limits malformed and oversized traffic",()=>{const f=fixture();f.start();f.receiver.message(Buffer.alloc(65537),true);expect(f.c.cancel).toHaveBeenCalledOnce();expect(f.c.stop).not.toHaveBeenCalled();});
 it("does not cancel a complete recording when the phone disconnects during ASR",()=>{const f=fixture();f.start();f.pcm();f.control({type:"stop",id:1,frames:1,samples:3});f.receiver.disconnect();expect(f.c.stop).toHaveBeenCalledOnce();expect(f.c.cancel).not.toHaveBeenCalled();});
});

describe("raw PCM capture policy", () => {
  const request = { type: "start", protocol: 2, id: 41, sampleRate: 16000, contextSampleRate: 48000, capturePolicy: "raw-pcm", requested };
  it("advertises only raw capture, with the quietMode hint for cached clients", () => {
    const f = fixture(); f.receiver.config();
    expect(f.c.send).toHaveBeenCalledExactlyOnceWith({ type: "config", protocol: 2, capturePolicy: "raw-pcm", quietMode: true, ...requested });
  });
  it.each([16000, 44100, 48000, 384000])("accepts %i Hz contexts independently of track and wire rates", contextSampleRate => {
    const f = fixture(); f.control({ ...request, contextSampleRate, trackSettings: { sampleRate: 44100 } });
    expect(f.c.start).toHaveBeenCalledExactlyOnceWith({ id: 41, requested, actual: { sampleRate: 44100 }, contextSampleRate, streamReadyMs: 0 });
  });
  it.each(["legacy", "effects-off", "optimized"])("ignores %s DSP fields on cached v2 pages with all requests off", comparisonPreset => {
    const f = fixture(); f.control({ ...request, capturePolicy: undefined, comparisonPreset, quietMode: false, fixedGainDb: 30, processing: "raw" });
    expect(f.c.start).toHaveBeenCalledOnce(); expect(f.c.start.mock.calls[0]![0]).not.toHaveProperty("profile");
  });
  it("accepts the original v2 quiet start without capturePolicy or top-level NS/AGC", () => {
    const f = fixture();
    f.control({ type: "start", protocol: 2, id: 41, quietMode: true, echoCancellation: false, requested,
      sampleRate: 16000, contextSampleRate: 48000, streamReadyMs: 12, trackSettings: { ...requested, sampleRate: 48000 } });
    expect(f.c.start).toHaveBeenCalledExactlyOnceWith({ id: 41, requested, actual: { ...requested, sampleRate: 48000 }, contextSampleRate: 48000, streamReadyMs: 12 });
  });
  it.each([["echoCancellation", "remote-only"], ["noiseSuppression", true], ["autoGainControl", "all"]] as const)("reports actual %s without unrelated track data", (name, value) => {
    const f = fixture(); f.control({ ...request, trackSettings: { [name]: value, deviceId: "private-id" } });
    expect(f.c.start).not.toHaveBeenCalled();
    expect(f.c.send).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining(`${name}=${JSON.stringify(value)}`) }));
    expect(JSON.stringify(f.c.send.mock.calls)).not.toContain("private-id");
  });
  it("fails closed on unsupported rates, effects, or unproven requests, then accepts a corrected start", () => {
    for (const change of [{ protocol: 1 }, { sampleRate: 48000 }, { capturePolicy: "other" }, { echoCancellation: true },
      ...[15999, 16000.5, 384001, null].map(contextSampleRate => ({ contextSampleRate })),
      ...Object.keys(requested).flatMap(name => [{ requested: { ...requested, [name]: true } },
        { capturePolicy: undefined, requested: { ...requested, [name]: undefined } }, { trackSettings: { [name]: true } }]),
      { capturePolicy: undefined, quietMode: true, echoCancellation: false, requested: undefined }, { trackSettings: { echoCancellation: "remote-only" } }]) {
      const f = fixture(); f.control({ ...request, ...change });
      expect(f.c.start).not.toHaveBeenCalled(); expect(f.receiver.active).toBe(false);
      expect(f.c.send).toHaveBeenCalledWith(expect.objectContaining({ type: "capture-error", message: expect.stringContaining("刷新") }));
      f.control(request); expect(f.c.start).toHaveBeenCalledOnce();
    }
  });
});

describe("private relay addressing",()=>{
 it("supports HTTPS root and /relay endpoints without exposing pairing keys",()=>{expect(relayAddress("https://relay.example/relay/")).toEqual({base:"https://relay.example/relay",websocket:"wss://relay.example/relay",origin:"https://relay.example"});});
 it("permits HTTP only on loopback for local acceptance",()=>{expect(relayAddress("http://127.0.0.1:8787").websocket).toBe("ws://127.0.0.1:8787");for(const url of ["http://192.168.1.8:8787","http://relay.example","ftp://relay.example"])expect(()=>relayAddress(url)).toThrow();});
 it("rejects blank endpoints, URL credentials, queries and fragments",()=>{for(const url of ["","https://user:secret@example.com","https://relay.example?token=secret","https://relay.example#pair"])expect(()=>relayAddress(url)).toThrow();});
});

describe("phone startup diagnostics", () => {
  it("logs bounded stage metadata before start without reserving the microphone or exposing arbitrary text", () => {
    const f = fixture();
    const msg = { type: "capture-diagnostic", id: 44, stage: "no-frames", elapsedMs: 3000, frames: 0, samples: 0, contextState: "running", trackMuted: true, deviceId: "private", message: "secret" };
    f.control(msg); f.control(msg);
    expect(f.c.diagnostic).toHaveBeenCalledExactlyOnceWith({ id: 44, stage: "no-frames", elapsedMs: 3000, frames: 0, samples: 0, contextState: "running", trackMuted: true });
    expect(f.receiver.active).toBe(false); expect(f.c.start).not.toHaveBeenCalled();
    for (const bad of [{stage:"arbitrary"},{elapsedMs:-1},{samples:Infinity},{id:0},{contextState:"private"}]) f.control({...msg, id:45, ...bad});
    expect(f.c.diagnostic).toHaveBeenCalledTimes(2);
    expect(f.c.diagnostic.mock.calls[1]![0]).not.toHaveProperty("contextState");
  });
});


describe("phone stop timing protocol", () => {
  afterEach(() => vi.restoreAllMocks());
  const stop = (extra: Record<string, unknown> = {}, id = 1) => ({ type: "stop", id, frames: 1, samples: 3, ...extra });

  it("treats stop-request as observation only, preserves tail PCM, and drains before stopping once", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    vi.spyOn(Date, "now").mockReturnValue(9e12);
    const f = fixture(); f.start(); f.pcm();
    f.control({ type: "stop-request", id: 1 });
    expect(f.receiver.active).toBe(true);
    expect(f.c.drained).not.toHaveBeenCalled(); expect(f.c.stop).not.toHaveBeenCalled();
    now.mockReturnValue(20); f.control({ type: "stop-request", id: 1 });
    f.pcm(1, 2, [-4]); now.mockReturnValue(42.5);
    f.control(stop({ frames: 2, samples: 4, firstFrameMs: 19, phoneDrainMs: 12.25, phoneDeliveryMs: 24.5, phoneStopToDesktopMs: 99999, transcript: "private", pcm: "private", stopRequestedAt: 123 }));
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(4, 19, { phoneDrainMs: 12.25, phoneDeliveryMs: 24.5, phoneStopToDesktopMs: 42.5 });
    expect(f.c.pcm.mock.calls.map(c => Array.from(c[0]))).toEqual([[8, 9, 10], [-4]]);
    expect(f.c.pcm.mock.invocationCallOrder.at(-1)).toBeLessThan(f.c.drained.mock.invocationCallOrder[0]!);
    expect(f.c.drained.mock.invocationCallOrder[0]).toBeLessThan(f.c.stop.mock.invocationCallOrder[0]!);
    expect(f.c.completed).toHaveBeenCalledExactlyOnceWith({ id: 1, frames: 2, samples: 4, audioMs: .25, firstFrameMs: 19, phoneDrainMs: 12.25, phoneDeliveryMs: 24.5, phoneStopToDesktopMs: 42.5 });
    f.control({ type: "stop-request", id: 1 }); f.control(stop());
    expect(f.c.stop).toHaveBeenCalledOnce(); expect(f.c.cancel).not.toHaveBeenCalled();
  });

  it("accepts legacy stop messages without timing or a preceding request", () => {
    const f = fixture(); f.start(); f.pcm(); f.control(stop());
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined);
    expect(f.c.stop).toHaveBeenCalledOnce();
  });

  it.each([0, .125, 610_000])("accepts bounded finite phone durations %s without a request", value => {
    const f = fixture(); f.start(); f.pcm();
    f.control(stop({ phoneDrainMs: value, phoneDeliveryMs: value, phoneStopToDesktopMs: 123, extraMs: 456 }));
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined, { phoneDrainMs: value, phoneDeliveryMs: value });
  });

  it.each([-1, 610_000.1, Number.MAX_VALUE, "20", true, null, {}, [], NaN, Infinity, -Infinity])("discards invalid duration %j independently without dropping audio", value => {
    const f = fixture(); f.start(); f.pcm(); f.control(stop({ phoneDrainMs: value, phoneDeliveryMs: 8 }));
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined, { phoneDeliveryMs: 8 });
    expect(f.c.stop).toHaveBeenCalledOnce(); expect(f.c.cancel).not.toHaveBeenCalled();
    const g = fixture(); g.start(); g.pcm(); g.control(stop({ phoneDrainMs: 9, phoneDeliveryMs: value }));
    expect(g.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined, { phoneDrainMs: 9 });
  });

  it("rejects JSON numeric overflow and arbitrary telemetry objects", () => {
    const f = fixture(); f.start(); f.pcm();
    f.receiver.message(Buffer.from('{"type":"stop","id":1,"frames":1,"samples":3,"phoneDrainMs":1e400,"phoneDeliveryMs":-1e400,"timing":{"phoneDrainMs":5},"phoneStopToDesktopMs":123}'), false);
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined); expect(f.c.stop).toHaveBeenCalledOnce();
  });

  it("ignores missing, malformed, future and retired request ids, and stale stops", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10);
    const f = fixture(); f.control({ type: "stop-request", id: 1 }); f.start();
    f.control({ type: "stop-request", id: 1 }); f.receiver.disconnect(); f.start(2);
    for (const id of [1, 3, undefined, "2", 0, -1]) f.control({ type: "stop-request", id });
    f.control(stop({ phoneDrainMs: 5 })); f.pcm(2); now.mockReturnValue(100);
    f.control(stop({}, 2));
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined);
    expect(f.c.cancel).toHaveBeenCalledOnce(); expect(f.c.stop).toHaveBeenCalledOnce();
  });

  it.each(["cancel", "disconnect", "finished", "invalid-tail"])("clears pending observation on %s without a premature stop", ending => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10);
    const f = fixture(); f.start(); f.pcm(); f.control({ type: "stop-request", id: 1 });
    if (ending === "cancel") f.control({ type: "cancel", id: 1 });
    else if (ending === "disconnect") f.receiver.disconnect();
    else if (ending === "finished") f.receiver.finished();
    else f.control(stop({ samples: 4 }));
    f.control(stop()); expect(f.c.stop).not.toHaveBeenCalled(); expect(f.c.drained).not.toHaveBeenCalled();
    f.start(2); f.pcm(2); now.mockReturnValue(100); f.control(stop({}, 2));
    expect(f.c.drained).toHaveBeenCalledExactlyOnceWith(3, undefined); expect(f.c.stop).toHaveBeenCalledOnce();
  });
});


// Execute the generated page's actual capture and message handlers with browser/audio
// edges replaced. No microphone, WebSocket connection or ASR service is opened.
function phonePageFixture() {
  const script = phonePage("ab".repeat(16), "/relay", "zh-CN").match(/<script>([\s\S]*)<\/script>/)![1]!;
  const ast = ts.createSourceFile("phone-client.js", script, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const names = ["stopTracks", "closeResources", "clearPress", "cancelCapture", "connect", "captureDiagnostic", "beginDesktopCapture", "sendQueued", "onFrame", "maybeFinish", "captureProblem", "startRecording", "finishRecording", "toggleRecording"];
  const functions = names.map(name => {
    const fn = ast.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!fn) throw new Error("Phone function missing: " + name);
    return fn.getText(ast);
  }).join("\n");
  let clock = 0;
  const sent: (string | ArrayBuffer)[] = [];
  const track = { stop: vi.fn(), getSettings: () => ({ sampleRate: 16000, channelCount: 1 }), muted: false };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const socket: any = { readyState: 1, bufferedAmount: 0, send: vi.fn((data: string | ArrayBuffer) => sent.push(data)), close: vi.fn() };
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextTimer = 0;
  class AudioContextMock {
    sampleRate = 16000; state = "running"; destination = {};
    audioWorklet = { addModule: vi.fn(async () => {}) };
    resume = vi.fn(async () => {}); close = vi.fn(async () => {});
    createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
  }
  class AudioWorkletMock {
    port: any = { onmessage: null, postMessage: vi.fn() };
    connect = vi.fn(); disconnect = vi.fn();
  }
  const env: any = {
    ArrayBuffer, Int16Array, DataView, Blob,
    URL: Object.assign(class extends URL {}, { createObjectURL: () => "blob:mock", revokeObjectURL: vi.fn() }),
    performance: { now: () => clock }, Date: { now: () => 9e12 },
    window: { AudioContext: AudioContextMock }, AudioWorkletNode: AudioWorkletMock,
    navigator: { onLine: true, mediaDevices: { getUserMedia: vi.fn(async () => stream) } },
    document: { hidden: false }, location: { href: "https://relay.example/m/" },
    WebSocket: function() { return socket; },
    BASE: "/relay", LAN: false, USB: false, ROOM_RE: /^[a-f0-9]{32}$/, room: "ab".repeat(16),
    L: {}, WORKLET_SOURCE: "", peer: true, ws: socket, config: { protocol: 2, capturePolicy: "raw-pcm", quietMode: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    session: null, pendingPress: null, permissionPending: false, pressNumber: 0,
    nextSessionId: 101, lastSubmittedId: null, desktopState: "idle", blocked: false, fails: 0,
    connectTimer: null, pingTimer: null, statusTimer: null, holdUntil: 0, queuedStatus: null,
    status: vi.fn(), busyStatus: vi.fn(), render: vi.fn(), stopScan: vi.fn(), disconnect: vi.fn(), scheduleReconnect: vi.fn(),
    ready: () => true, partialEl: { textContent: "" },
    setTimeout: (callback: () => void, delay: number) => { timers.set(++nextTimer, { callback, delay }); return nextTimer; },
    clearTimeout: (id: number) => { timers.delete(id); }, setInterval: () => 1, clearInterval: vi.fn(),
  };
  vm.createContext(env); vm.runInContext(functions, env); env.connect();
  const messages = () => sent.filter((data): data is string => typeof data === "string").map(data => JSON.parse(data));
  const control = (data: unknown) => socket.onmessage({ data: JSON.stringify(data) });
  const start = async () => { await env.toggleRecording({ preventDefault: vi.fn() }); for (let i = 0; i < 8; i++) await Promise.resolve(); return env.session; };
  const frame = (s: any, sequence: number, values: number[]) => s.node.port.onmessage({ data: { type: "frame", sequence, pcm: new Int16Array(values).buffer } });
  const flush = (s: any, counts = { frames: s.frames, samples: s.samples }) => s.node.port.onmessage({ data: { type: "flushed", ...counts } });
  const click = () => env.toggleRecording({ preventDefault: vi.fn() });
  return { env, socket, sent, messages, control, start, frame, flush, click, track, timers, time: (value: number) => { clock = value; } };
}

describe("generated phone page stop timing", () => {
  it.each([false, true])("preserves tail and sends stop only after drain and acceptance (accepted early: %s)", async acceptedEarly => {
    const f = phonePageFixture(); const s = await f.start();
    expect(s.phase).toBe("recording"); expect(f.messages().some(m => m.type === "stop")).toBe(false);
    f.time(10); f.frame(s, 1, [8, 9, 10]);
    if (acceptedEarly) f.control({ type: "accepted", id: s.id });
    f.time(100); f.click();
    expect(f.messages().filter(m => m.type === "stop-request")).toEqual([{ type: "stop-request", id: 101 }]);
    expect(s.phase).toBe("flushing"); expect(s.node.port.postMessage).toHaveBeenCalledWith({ type: "flush" });
    expect(f.track.stop).toHaveBeenCalled();
    f.time(110); f.click(); // Repeated stop clicks cannot reset the clock or send another request.
    expect(f.messages().filter(m => m.type === "stop-request")).toHaveLength(1);
    f.time(115); f.frame(s, 2, [-4]);
    expect(f.messages().some(m => m.type === "stop")).toBe(false);
    f.time(125); f.flush(s);
    if (!acceptedEarly) {
      expect(f.messages().some(m => m.type === "stop")).toBe(false);
      f.time(150); f.control({ type: "accepted", id: 100 });
      expect(f.messages().some(m => m.type === "stop")).toBe(false);
      f.time(175); f.control({ type: "accepted", id: 101 });
    }
    const finalStop = f.messages().filter(m => m.type === "stop");
    expect(finalStop).toEqual([{ type: "stop", id: 101, frames: 2, samples: 4, firstFrameMs: 10, phoneDrainMs: 25, phoneDeliveryMs: acceptedEarly ? 0 : 50 }]);
    const packets = f.sent.filter((data): data is ArrayBuffer => data instanceof ArrayBuffer);
    expect(packets.map(packet => Array.from(new Int16Array(packet, 16)))).toEqual([[8, 9, 10], [-4]]);
    expect(f.sent.indexOf(packets[1]!)).toBeLessThan(f.sent.findIndex(data => typeof data === "string" && JSON.parse(data).type === "stop"));
    expect(f.env.session).toBeNull();
    f.control({ type: "accepted", id: 101 });
    expect(f.messages().filter(m => m.type === "stop")).toHaveLength(1);
  });

  it("counts frontend packet sending time in delivery and never emits a terminal stop before the tail send", async () => {
    const f = phonePageFixture(); const s = await f.start(); f.frame(s, 1, [1, 2]);
    f.time(100); f.click(); f.time(120); f.frame(s, 2, [3]); f.time(125); f.flush(s);
    const send = f.socket.send.getMockImplementation()!;
    f.socket.send.mockImplementation((data: string | ArrayBuffer) => { if (data instanceof ArrayBuffer) f.time(185); send(data); });
    f.time(175); f.control({ type: "accepted", id: 101 });
    expect(f.messages().find(m => m.type === "stop")).toMatchObject({ phoneDrainMs: 25, phoneDeliveryMs: 60 });
  });

  it.each(["cancel", "disconnect", "invalid-tail", "flush-timeout", "send-failure"])("does not submit stop timing after %s or let a retired handler finish the next capture", async ending => {
    const f = phonePageFixture(); const s = await f.start(); f.frame(s, 1, [1]);
    f.time(100); f.click(); const retiredHandler = s.node.port.onmessage;
    if (ending === "cancel") f.env.cancelCapture(null, true);
    else if (ending === "disconnect") f.socket.onclose({ reason: "" });
    else if (ending === "invalid-tail") f.flush(s, { frames: 2, samples: 1 });
    else if (ending === "flush-timeout") [...f.timers.values()].find(timer => timer.delay === 2000)!.callback();
    else {
      f.time(125); f.flush(s); f.socket.send.mockImplementationOnce(() => { throw new Error("closed"); });
      f.control({ type: "accepted", id: 101 });
    }
    expect(f.env.session).toBeNull(); expect(f.messages().some(m => m.type === "stop")).toBe(false);
    f.env.ws = f.socket; f.env.peer = true; f.env.config = { protocol: 2, capturePolicy: "raw-pcm", quietMode: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const next = await f.start();
    retiredHandler({ data: { type: "flushed", frames: 1, samples: 1 } });
    f.control({ type: "accepted", id: 101 });
    expect(f.env.session).toBe(next); expect(next.phase).toBe("recording");
    expect(next.stopRequestedAt).toBeNull(); expect(f.messages().some(m => m.type === "stop")).toBe(false);
    f.env.cancelCapture(null, true);
  });
});

describe("LAN diagnostic tap", () => {
  function diagnosticFixture(armed = true, raw = true) {
    const c = {
      isBusy: () => false,
      diagnosisConsent: vi.fn(() => ({ armed, raw })), evidence: vi.fn<(value: PhoneCaptureEvidence) => void>(),
      start: vi.fn(async () => {}), pcm: vi.fn(), drained: vi.fn(), stop: vi.fn(async () => {}), cancel: vi.fn(), send: vi.fn(),
    };
    const r = new PhoneCaptureReceiver(c);
    const control = (input: unknown) => r.message(Buffer.from(JSON.stringify(input)), false);
    const start = (id = 1, advertised = true) => control({ type: "start", protocol: 2, id, sampleRate: 16000, contextSampleRate: 16000, requested,
      ...(advertised ? { diagnosisStage1Source: "pre-worklet" } : {}), trackSettings: { noiseSuppression: false, deviceId: "private" },
      diagnosisDevice: { model: "Honor", credential: "private" } });
    const push = (magic: number, sequence: number, value: number, id = 1) => {
      const packet = Buffer.alloc(18);
      [magic, id, sequence, 1].forEach((n, i) => packet.writeUInt32LE(n, i * 4));
      packet.writeInt16LE(value, 16);
      r.message(packet, true);
    };
    const stop = (id = 1, diagnosticSamples = 1) => control({ type: "stop", id, frames: 1, samples: 1, diagnosisRawSamples: diagnosticSamples });
    return { r, c, start, push, stop, control };
  }
  it.each([[false, false, true], [true, false, true], [true, true, false]])("never keeps unauthorized or unadvertised raw PCM (%s/%s/%s)", (armed, raw, advertised) => {
    const f = diagnosticFixture(armed, raw);
    f.start(1, advertised);
    f.push(PHONE_DIAGNOSIS_MAGIC, 0, 25);
    f.push(PHONE_PCM_MAGIC, 1, 20);
    f.stop();
    expect(f.c.stop).toHaveBeenCalledOnce();
    if (!armed) expect(f.c.evidence).not.toHaveBeenCalled();
    else expect(f.c.evidence.mock.calls[0]?.[0]).not.toHaveProperty("rawFrames");
  });
  it("freezes consent for the active capture and only commits it after validated production stop", () => {
    const f = diagnosticFixture();
    f.r.config();
    expect(f.c.send).toHaveBeenLastCalledWith(expect.objectContaining({ diagnosisAudio: true }));
    f.start();
    f.c.diagnosisConsent.mockReturnValue({ armed: false, raw: false });
    f.r.config();
    expect(f.c.send).toHaveBeenLastCalledWith(expect.objectContaining({ diagnosisAudio: true }));
    f.push(PHONE_DIAGNOSIS_MAGIC, 0, -19);
    f.push(PHONE_PCM_MAGIC, 1, 20);
    expect(f.c.evidence).not.toHaveBeenCalled();
    f.stop();
    expect(f.c.evidence).toHaveBeenCalledWith({ rawFrames: [Int16Array.of(-19)], rawSampleRate: 16000,
      telemetry: expect.objectContaining({ frames: 1, device: { model: "Honor" }, trackSettings: { noiseSuppression: false } }) });
    f.r.config();
    expect(f.c.send).toHaveBeenLastCalledWith(expect.objectContaining({ diagnosisAudio: false }));
  });
  it.each([[1, 1], [0, 2]])("never rejects production audio for raw ordinal/count corruption (%s/%s)", (sequence, declaredSamples) => {
    const f = diagnosticFixture();
    f.start();
    f.push(PHONE_DIAGNOSIS_MAGIC, sequence, 25);
    f.push(PHONE_PCM_MAGIC, 1, 20);
    f.stop(1, declaredSamples);
    expect(f.c.evidence.mock.calls[0]?.[0]).not.toHaveProperty("rawFrames");
    expect(f.c.cancel).not.toHaveBeenCalled();
    expect(f.c.stop).toHaveBeenCalledOnce();
    expect(f.c.pcm).toHaveBeenCalledWith(Int16Array.of(20), 1);
  });
  it.each(["disconnect", "cancel", "integrity"])("discards sidecar on %s and isolates the next capture", reason => {
    const f = diagnosticFixture();
    f.start();
    f.push(PHONE_DIAGNOSIS_MAGIC, 0, 25);
    if (reason === "disconnect") f.r.disconnect();
    else if (reason === "cancel") f.control({ type: "cancel", id: 1 });
    else f.stop();
    expect(f.c.evidence).not.toHaveBeenCalled();
    expect(f.c.cancel).toHaveBeenCalledOnce();
    f.start(2);
    f.push(PHONE_DIAGNOSIS_MAGIC, 0, 30, 1);
    f.push(PHONE_PCM_MAGIC, 1, 40, 2);
    f.stop(2, 0);
    expect(f.c.evidence.mock.calls[0]?.[0]).not.toHaveProperty("rawFrames");
    expect(f.c.stop).toHaveBeenCalledOnce();
  });
});
