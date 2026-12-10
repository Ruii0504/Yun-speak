import { ipcRenderer } from "electron";
import { type Socket, connect } from "node:net";
const SAMPLE_RATE = 16000;
/** PCM and the final drain marker share one pipe to preserve ordering. */
export const WORKLET = `
class PcmCollector extends AudioWorkletProcessor {
  constructor() {
    super(); this.buffer = []; this.length = 0; this.peak = 0; this.closed = false; this.sequence = 0; this.samples = 0;
    this.port.onmessage = event => {
      if (event.data && event.data.flush) {
        this.closed = true; this.emit();
        this.port.postMessage({ flushed: event.data.flush, samples: this.samples });
      }
    };
  }
  emit() {
    if (!this.length) return;
    const merged = new Int16Array(this.length); let offset = 0;
    for (const part of this.buffer) { merged.set(part, offset); offset += part.length; }
    const peak = this.peak; this.buffer = []; this.length = 0; this.peak = 0;
    this.samples += merged.length;
    this.port.postMessage({ pcm: merged, peak, sequence: ++this.sequence }, [merged.buffer]);
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || this.closed) return true;
    const pcm = new Int16Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const v = Math.max(-1, Math.min(1, channel[i]));
      this.peak = Math.max(this.peak, Math.abs(v));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    this.buffer.push(pcm); this.length += pcm.length;
    if (this.length >= 3200) this.emit();
    return true;
  }
}
registerProcessor("pcm-collector", PcmCollector);
`;
const PCM_PIPE = (process.argv.find(a => a.startsWith("--pcm-pipe=")) ?? "").slice("--pcm-pipe=".length);
let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;
let node: AudioWorkletNode | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let sink: GainNode | null = null;
let pcmSock: Socket | null = null;
let starting = false;
let stopWhileStarting = false;
let activeDevice = "";
let activeQuietMode = false;
let activeToken = 0;
let captureStartedAt = 0;
let firstPacket = true;
let settled: Promise<void> = Promise.resolve();
function ensurePipe(): Socket {
  if (pcmSock && !pcmSock.destroyed) return pcmSock;
  const socket = connect(PCM_PIPE); pcmSock = socket;
  socket.on("error", () => { socket.destroy(); if (pcmSock === socket) pcmSock = null; });
  return socket;
}
/** Control packets and PCM use the same ordered socket. No audio or credentials in metadata. */
function control(value: object): void {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(16); header.writeUInt32LE(0xffffffff, 0); header.writeUInt32LE(body.length, 4);
  ensurePipe().write(Buffer.concat([header, body]));
}
function errorMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return name === "NotAllowedError" || name === "SecurityError" ? "@micDenied" : name === "NotFoundError" || name === "OverconstrainedError" ? "@micNotFound" : error instanceof Error ? error.message : String(error);
}
async function start(deviceId = "", requestId?: number, quietMode = false, captureToken = 0, pressedAt = Date.now(), echoCancellation = true): Promise<void> {
  if (starting) await settled;
  if (ctx && activeDevice === deviceId && activeQuietMode === quietMode && activeToken === captureToken) { ipcRenderer.send("recorder:ready", undefined, requestId); return; }
  if (ctx) await stop();
  starting = true; stopWhileStarting = false;
  let resolveSettled!: () => void;
  settled = new Promise(resolve => { resolveSettled = resolve; });
  try {
    const base = { channelCount: 1, echoCancellation: quietMode ? echoCancellation : true, noiseSuppression: !quietMode, autoGainControl: !quietMode };
    stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...base, deviceId: { exact: deviceId } } : base });
    activeToken = captureToken; captureStartedAt = pressedAt; firstPacket = true;
    activeDevice = deviceId;
    activeQuietMode = quietMode;
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    if (quietMode && ctx.sampleRate !== undefined && ctx.sampleRate !== SAMPLE_RATE) throw new Error("麦克风采样率与 16 kHz 录音格式不一致，请更换设备后重试。");
    const actual = stream.getAudioTracks?.()[0]?.getSettings?.() ?? {};
    control({ kind: "start", captureToken, requested: { echoCancellation: base.echoCancellation, noiseSuppression: base.noiseSuppression, autoGainControl: base.autoGainControl }, actual: { echoCancellation: actual.echoCancellation, noiseSuppression: actual.noiseSuppression, autoGainControl: actual.autoGainControl, sampleRate: actual.sampleRate, channelCount: actual.channelCount }, contextSampleRate: ctx.sampleRate ?? SAMPLE_RATE, streamReadyMs: Date.now() - captureStartedAt });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
    source = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, "pcm-collector");
    node.port.onmessage = (event: MessageEvent<{ pcm?: Int16Array; peak?: number; flushed?: number; samples?: number; sequence?: number }>) => {
      if (event.data.flushed) {
        const marker = Buffer.alloc(16); marker.writeUInt32LE(event.data.flushed, 4); marker.writeUInt32LE(activeToken, 8); marker.writeUInt32LE(event.data.samples ?? 0, 12); ensurePipe().write(marker); return;
      }
      const pcm = event.data.pcm;
      if (!pcm) return;
      if (firstPacket) {
        firstPacket = false;
        const firstPacketMs = Date.now() - captureStartedAt;
        control({ kind: "first", captureToken: activeToken, firstPacketMs, firstSampleEstimateMs: Math.max(0, firstPacketMs - pcm.length / SAMPLE_RATE * 1000) });
      }
      const frame = Buffer.allocUnsafe(16 + pcm.byteLength);
      frame.writeUInt32LE(pcm.byteLength, 0); frame.writeFloatLE(event.data.peak ?? 0, 4);
      frame.writeUInt32LE(activeToken, 8); frame.writeUInt32LE(event.data.sequence ?? 0, 12);
      Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).copy(frame, 16);
      ensurePipe().write(frame);
    };
    sink = ctx.createGain(); sink.gain.value = 0;
    source.connect(node); node.connect(sink); sink.connect(ctx.destination);
    await ctx.resume();
    const recordingContext = ctx;
    for (const track of stream.getAudioTracks?.() ?? []) track.addEventListener?.("ended", () => {
      if (ctx === recordingContext) control({ kind: "interrupted", captureToken });
    }, { once: true });
    recordingContext.addEventListener?.("statechange", () => {
      if (ctx === recordingContext && recordingContext.state !== "running") control({ kind: "interrupted", captureToken });
    });
    if (!stopWhileStarting) ipcRenderer.send("recorder:ready", undefined, requestId);
  } catch (error) {
    starting = false; await stop();
    ipcRenderer.send("recorder:error", errorMessage(error), requestId);
  } finally {
    starting = false; resolveSettled();
    if (stopWhileStarting) { stopWhileStarting = false; await stop(); }
  }
}
async function stop(): Promise<void> {
  if (starting) { stopWhileStarting = true; return; }
  const closing = ctx; ctx = null;
  node?.port.close(); node?.disconnect(); source?.disconnect(); sink?.disconnect();
  for (const track of stream?.getTracks() ?? []) track.stop();
  stream = null; node = null; source = null; sink = null;
  await closing?.close().catch(() => undefined);
}
async function enumerate(requestId?: number): Promise<void> {
  let probe: MediaStream | null = null;
  try {
    if (!stream) probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    const devices = await navigator.mediaDevices.enumerateDevices();
    ipcRenderer.send("recorder:devices", devices.filter(d => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications").map(d => ({ deviceId:d.deviceId, label:d.label || "麦克风 " + d.deviceId.slice(0,6) })), requestId);
  } catch (error) { ipcRenderer.send("recorder:error", errorMessage(error), requestId); }
  finally { for (const track of probe?.getTracks() ?? []) track.stop(); }
}
ipcRenderer.on("recorder:start", (_event, options: {deviceId?:string;requestId?:number;quietMode?:boolean;captureToken?:number;pressedAt?:number;echoCancellation?:boolean} = {}) => void start(options.deviceId ?? "", options.requestId, options.quietMode ?? false, options.captureToken ?? 0, options.pressedAt ?? Date.now(), options.echoCancellation ?? true));
ipcRenderer.on("recorder:stop", (_event, options?: {requestId?:number;captureToken?:number}) => { void (async () => { if (options?.captureToken !== undefined && options.captureToken !== activeToken) return; await stop(); await settled; await stop(); if (options?.requestId !== undefined) ipcRenderer.send("recorder:stopped", undefined, options.requestId); })(); });
ipcRenderer.on("recorder:flush", (_event, id: number, expectedToken?: number) => { void (async () => {
  await settled;
  if (node && (expectedToken === undefined || expectedToken === activeToken)) node.port.postMessage({flush:id});
  else { const marker = Buffer.alloc(16); marker.writeUInt32LE(id, 4); marker.writeUInt32LE(activeToken, 8); ensurePipe().write(marker); }
})(); });
ipcRenderer.on("recorder:enumerate", (_event, options?:{requestId?:number}) => void enumerate(options?.requestId));
