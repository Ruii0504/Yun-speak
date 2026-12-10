import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import log from "electron-log/main.js";
import QRCode from "qrcode";
import selfsigned from "selfsigned";
import { WebSocketServer, WebSocket } from "ws";
import type { RemoteMicInfo, StatusPayload } from "../shared/types";
import { currentLanguage, t } from "./i18n";
import { phonePage } from "../../../relay/src/phone";
import type { PhoneCaptureEvidence } from "./phone-capture-tap";
import { DEFAULT_PHONE_CAPTURE } from "../shared/phone-capture-settings";
import { PhoneCaptureReceiver, type PhoneCaptureStart, type PhoneCaptureTiming } from "./phone-capture";
import { relayAddress } from "./relay-address";
import { getSettings } from "./store";
import { certificateFingerprint, discoverLanAddresses, lanPairingUrl, reusableLanCertificate } from "./lan-pairing";

const PORT_BASE = 43117;
const PORT_TRIES = 10;

export interface RemoteMicDeps {
  start: (capture: PhoneCaptureStart) => Promise<void>;
  stop: () => Promise<void>;
  cancel: () => void;
  pushPcm: (frame: Int16Array, sequence: number) => void;
  drained: (samples: number, firstFrameMs?: number, timing?: PhoneCaptureTiming) => void;
  diagnosisConsent?: () => { armed: boolean; raw: boolean };
  captureEvidence?: (value: PhoneCaptureEvidence) => void;
  /** 听写会话占用中（含录音后的转写/润色窗口）：此间手机 start 会被 dictation 静默吞掉，必须回 busy */
  isBusy: () => boolean;
  onClients: (count: number) => void;
}

let server: Server | null = null;
let wss: WebSocketServer | null = null;
let deps: RemoteMicDeps | null = null;
let token = "";
// 公网中转模式：桌面端作为客户端连入 Cloudflare Worker 房间，手机页由 Worker 托管
let relayWs: WebSocket | null = null;
let relayRoom = "";
let relayBase = "";
let relaySocketBase = "";
let relayGeneration = 0;
let reconnectTimer: NodeJS.Timeout | null = null;
const receivers = new WeakMap<WebSocket, PhoneCaptureReceiver>();
let relayStopped = true;
let relayPhoneConnected = false;
/** 中转连续建联失败计数：达到阈值后在设置页显示可见错误，成功建联即清零 */
let relayFails = 0;
const RELAY_FAIL_VISIBLE = 3;
let info: RemoteMicInfo = { running: false, url: "", qrDataUrl: "", clients: 0 };
/** 当前持有录音会话的手机连接：只有它能推流/结束，避免多台手机互相打架 */
let activeWs: WebSocket | null = null;

let activeCaptureId: number | undefined;
/** Until the first phone startup state, broadcasts may still describe the previous session. */
let startingCapture: { ws: WebSocket; id: number } | null = null;
let lanPort = 0;
let lanFingerprint = "";
let lanHeartbeat: NodeJS.Timeout | null = null;

/** The QR binds the exact certificate; expired or mismatched persisted keys are replaced. */
async function loadCert(): Promise<{ key: string; cert: string }> {
  const dir = join(app.getPath("userData"), "remote-mic");
  const keyFile = join(dir, "key.pem"), certFile = join(dir, "cert.pem");
  if (existsSync(keyFile) && existsSync(certFile)) {
    const key = readFileSync(keyFile, "utf8"), cert = readFileSync(certFile, "utf8");
    if (reusableLanCertificate(key, cert)) return { key, cert };
  }
  const pems = await selfsigned.generate([{ name: "commonName", value: "qingshuo.local" }], {
    notAfterDate: new Date(Date.now() + 365 * 24 * 3600 * 1000), keySize: 2048, algorithm: "sha256",
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(keyFile, pems.private, { mode: 0o600 });
  writeFileSync(certFile, pems.cert);
  return { key: pems.private, cert: pems.cert };
}

async function lanLinks(port: number, pairingToken: string, fingerprint: string): Promise<NonNullable<RemoteMicInfo["lanAddresses"]>> {
  const addresses = discoverLanAddresses(networkInterfaces());
  if (!addresses.length) throw new Error("未找到可用的局域网地址，请将电脑连接到与手机相通的 Wi-Fi 或有线网络。");
  return Promise.all(addresses.map(async address => {
    const url = lanPairingUrl(address.address, port, pairingToken, fingerprint);
    return { ...address, url, qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 260 }) };
  }));
}

function allowedLanOrigin(host: string | undefined): string | null {
  if (!host || !lanPort || !info.lanAddresses?.some(item => host === item.address + ":" + lanPort)) return null;
  return "https://" + host;
}

function requestUrl(value: string | undefined): URL | null {
  try {
    if (!value?.startsWith("/") || value.startsWith("//")) return null;
    const url = new URL(value, "https://qingshuo.invalid");
    return url.origin === "https://qingshuo.invalid" ? url : null;
  } catch { return null; }
}

function invalidLinkPage(): string {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>轻说 · 配对已失效</title><body><h1>轻说</h1><p>链接已失效，请回电脑重新扫码。</p></body></html>';
}

export function configureRemoteMic(d: RemoteMicDeps): void { deps = d; }
export function remoteMicInfo(): RemoteMicInfo { return { ...info, lanAddresses: info.lanAddresses?.map(item => ({ ...item })) }; }
export function refreshRemoteMicConfig(): void {
  if (wss) for (const ws of wss.clients) receivers.get(ws)?.config();
  if (relayWs?.readyState === WebSocket.OPEN && relayPhoneConnected) receivers.get(relayWs)?.config();
}
/** The hidden public relay keeps its old capture behavior. Never change PC recorder defaults here. */
export function remoteCaptureConfig(s: ReturnType<typeof getSettings>, local: boolean) {
  const legacy = { quietMode: s.quietMode, echoCancellation: s.quietMode ? s.quietEchoCancellation !== false : true };
  if (!local) return legacy;
  const phone = { ...DEFAULT_PHONE_CAPTURE, ...s.phoneCapture };
  if (phone.comparisonPreset === "legacy") return { ...legacy, comparisonPreset: phone.comparisonPreset };
  const custom = phone.comparisonPreset === "optimized";
  return { quietMode: s.quietMode, comparisonPreset: phone.comparisonPreset,
    echoCancellation: custom && phone.echoCancellation, noiseSuppression: custom && phone.noiseSuppression,
    autoGainControl: custom && phone.autoGainControl,
    ...(custom ? { processing: phone.processing, fixedGainDb: phone.fixedGainDb } : {}) };
}

function receiverFor(d: RemoteMicDeps, ws: WebSocket): PhoneCaptureReceiver {
  let receiver = receivers.get(ws);
  if (receiver) return receiver;
  const local = wss?.clients.has(ws) === true;
  receiver = new PhoneCaptureReceiver({
    ...(local ? { diagnosisConsent: d.diagnosisConsent,
      evidence: (value: PhoneCaptureEvidence) => { if (activeWs === ws) d.captureEvidence?.(value); } } : {}),
    isBusy: () => d.isBusy() || Boolean(activeWs),
    settings: () => remoteCaptureConfig(getSettings(), local),
    start: async capture => {
      activeWs = ws; activeCaptureId = capture.id;
      const starting = startingCapture = { ws, id: capture.id };
      log.info("phone capture start", { id: capture.id, preset: capture.profile.comparisonPreset, contextSampleRate: capture.contextSampleRate, pcmSampleRate: 16000 });
      try { await d.start(capture); }
      finally { if (startingCapture === starting) startingCapture = null; }
    },
    pcm: (frame, sequence) => { if (activeWs === ws) d.pushPcm(frame, sequence); },
    drained: (samples, firstFrameMs, timing) => d.drained(samples, firstFrameMs, timing),
    stop: async () => {
      const id = activeCaptureId;
      try {
        await d.stop();
        // stop may defer while the ASR session is still starting; retain the id through its terminal status.
        if (!d.isBusy() && activeWs === ws && activeCaptureId === id) { activeWs = null; activeCaptureId = undefined; }
      } catch (error) {
        if (activeWs === ws && activeCaptureId === id) {
          try { d.cancel(); } finally { activeWs = null; activeCaptureId = undefined; }
        }
        throw error;
      }
    },
    cancel: () => { if (activeWs === ws) { activeWs = null; activeCaptureId = undefined; d.cancel(); } },
    send: msg => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); },
    diagnostic: value => log.info("phone capture diagnostic", value),
    completed: capture => log.info("phone capture completed", capture),
  });
  receivers.set(ws, receiver);
  return receiver;
}
export function broadcastToPhones(payload: StatusPayload): void {
  if (startingCapture && activeWs === startingCapture.ws && activeCaptureId === startingCapture.id) {
    // Dictation.start calls forgetRecordings before changing state/source. Its
    // old idle/error must neither end this reservation nor reach the new phone.
    if (payload.state === "idle" || payload.state === "error") {
      log.info("phone capture pre-start status ignored", { id: startingCapture.id, state: payload.state, captureSource: payload.captureSource });
      return;
    }
    // From the first real phone startup state onward, errors/idle are genuine.
    if (payload.captureSource === "phone" && (payload.state === "connecting" || payload.state === "recording")) startingCapture = null;
  }
  const id = activeWs ? activeCaptureId : undefined;
  if (activeWs && (payload.state === "idle" || payload.state === "error")) { receivers.get(activeWs)?.finished(); activeWs = null; activeCaptureId = undefined; }
  const msg = JSON.stringify({ type: "status", id, state: payload.state, captureSource: payload.captureSource, partial: payload.partial ?? "", message: payload.message ?? "" });
  if (wss) for (const client of wss.clients) if (client.readyState === WebSocket.OPEN) client.send(msg);
  if (relayWs?.readyState === WebSocket.OPEN && relayPhoneConnected) relayWs.send(msg);
}
function handlePhoneMessage(d: RemoteMicDeps, ws: WebSocket, data: Buffer, isBinary: boolean): void {
  if (!isBinary) {
    try {
      const msg = JSON.parse(data.toString()) as { type?: string; connected?: boolean };
      if (msg.type === "peer" && ws === relayWs) {
        receivers.get(ws)?.disconnect();
        relayPhoneConnected = Boolean(msg.connected); info.clients = relayPhoneConnected ? 1 : 0;
        d.onClients(info.clients);
        if (relayPhoneConnected) receiverFor(d, ws).config();
        return;
      }
    } catch { /* The capture receiver rejects malformed control messages. */ }
  }
  receiverFor(d, ws).message(data, isBinary);
}
export async function stopRemoteMic(): Promise<void> {
  relayStopped = true; relayGeneration++;
  if (lanHeartbeat) { clearInterval(lanHeartbeat); lanHeartbeat = null; }
  lanPort = 0; lanFingerprint = ""; activeCaptureId = undefined;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (activeWs) { receivers.get(activeWs)?.disconnect(); activeWs = null; }
  relayPhoneConnected = false;
  if (relayWs) { const ws = relayWs; relayWs = null; ws.terminate(); }
  if (wss) { for (const client of wss.clients) client.terminate(); wss.close(); wss = null; }
  if (server) { const srv = server; server = null; srv.closeAllConnections(); await new Promise<void>(resolve => srv.close(() => resolve())); }
  info = { running: false, url: "", qrDataUrl: "", clients: 0 };
}
const RELAY_PING_INTERVAL = 25_000;
function connectRelay(d: RemoteMicDeps, generation: number): void {
  if (relayStopped || generation !== relayGeneration) return;
  const ws = new WebSocket(relaySocketBase + "/ws/" + relayRoom + "?role=desktop", { handshakeTimeout: 10_000, maxPayload: 65536 });
  relayWs = ws;
  let alive = true, heartbeat: NodeJS.Timeout | null = null;
  ws.on("open", () => {
    if (relayStopped || generation !== relayGeneration) { ws.terminate(); return; }
    relayFails = 0; info.error = undefined; d.onClients(info.clients);
    heartbeat = setInterval(() => { if (!alive) { ws.terminate(); return; } alive = false; ws.ping(); }, RELAY_PING_INTERVAL);
  });
  ws.on("pong", () => { alive = true; });
  ws.on("message", (data, binary) => { if (generation === relayGeneration && relayWs === ws) handlePhoneMessage(d, ws, Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer), binary); });
  ws.on("error", () => log.warn("轻说中转连接失败；请检查服务地址与网络"));
  ws.on("close", () => {
    if (heartbeat) clearInterval(heartbeat);
    if (generation !== relayGeneration || relayWs !== ws) return;
    receivers.get(ws)?.disconnect(); relayWs = null; relayPhoneConnected = false; info.clients = 0;
    if (!relayStopped) { relayFails++; if (relayFails >= RELAY_FAIL_VISIBLE) info.error = t("settings.remoteMicRelayError"); }
    d.onClients(0);
    if (!relayStopped) reconnectTimer = setTimeout(() => { reconnectTimer = null; if (!relayWs) connectRelay(d, generation); }, 2000);
  });
}
async function startRelayMic(relayUrl: string, room: string): Promise<RemoteMicInfo> {
  const d = deps; if (!d) throw new Error("remote mic not configured");
  const address = relayAddress(relayUrl);
  try {
    const health = await fetch(address.base + "/health", { signal: AbortSignal.timeout(6000), redirect: "error", cache: "no-store" });
    if (!health.ok) throw new Error("unavailable");
    const result = await health.json() as { service?: string; protocol?: number };
    if (result.service !== "qingshuo-relay" || result.protocol !== 2) throw new Error("incompatible");
  } catch { throw new Error("无法验证轻说中转服务，请检查 HTTPS 地址、网络及服务版本 v2"); }
  if (!/^(?:[0-9a-f]{12}|[0-9a-f]{32})$/.test(room)) throw new Error("轻说配对码格式错误，请重新配对");
  relayBase = address.base; relaySocketBase = address.websocket; relayRoom = room; relayFails = 0;
  const url = relayBase + "/m/" + room + "?lang=" + currentLanguage();
  const qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 220 });
  info = { running: true, url, qrDataUrl, clients: 0, pairCode: room };
  relayStopped = false; const generation = ++relayGeneration; connectRelay(d, generation);
  log.info("轻说手机麦克风正在连接自有中转服务");
  return remoteMicInfo();
}
export async function refreshRemoteMicQr(): Promise<void> {
  if (server && info.running) {
    const currentToken = token, currentServer = server;
    const links = await lanLinks(lanPort, currentToken, lanFingerprint);
    if (server !== currentServer || token !== currentToken) return;
    info = { ...info, url: links[0]!.url, qrDataUrl: links[0]!.qrDataUrl, lanAddresses: links };
    deps?.onClients(info.clients); return;
  }
  if (!info.running || !relayWs || relayStopped) return;
  const url = relayBase + "/m/" + relayRoom + "?lang=" + currentLanguage();
  if (url === info.url) return;
  info.url = url; info.qrDataUrl = await QRCode.toDataURL(url, { margin: 1, width: 220 }); deps?.onClients(info.clients);
}
export function newPairCode(): string { return randomBytes(16).toString("hex"); }
export async function startRemoteMic(mode: "lan" | "relay" = "lan", relayUrl = "", relayRoomId = ""): Promise<RemoteMicInfo> {
  if (server || relayWs) return remoteMicInfo();
  if (mode === "relay") return startRelayMic(relayUrl.trim(), relayRoomId || newPairCode());
  const d = deps; if (!d) throw new Error("remote mic not configured");
  // Fail before opening any listener when this computer has no usable LAN adapter.
  if (!discoverLanAddresses(networkInterfaces()).length) throw new Error("未找到可用的局域网地址，请将电脑连接到与手机相通的 Wi-Fi 或有线网络。");
  const pairingToken = randomBytes(16).toString("hex");
  const { key, cert } = await loadCert();
  const fingerprint = certificateFingerprint(cert);
  const srv = createServer({ key, cert, handshakeTimeout: 10_000 }, (req, res) => {
    const origin = allowedLanOrigin(req.headers.host);
    const url = requestUrl(req.url);
    res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "GET" && origin && url && url.pathname === "/" && url.searchParams.getAll("t").length === 1 && url.searchParams.get("t") === pairingToken && (!req.headers.origin || req.headers.origin === origin)) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(phonePage(null, "", currentLanguage(), { lanToken: pairingToken, lanEndpoint: origin }));
    } else { res.writeHead(403, { "content-type": "text/html; charset=utf-8" }); res.end(invalidLinkPage()); }
  });
  srv.headersTimeout = 10_000; srv.requestTimeout = 15_000;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536 });
  const alive = new WeakSet<WebSocket>();
  srv.on("upgrade", (req, socket, head) => {
    const origin = allowedLanOrigin(req.headers.host);
    const url = requestUrl(req.url);
    if (!origin || !url || url.pathname !== "/ws" || url.searchParams.getAll("t").length !== 1 || url.searchParams.get("t") !== pairingToken || req.headers.origin !== origin || sockets.clients.size >= 4) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit("connection", ws));
  });
  sockets.on("connection", ws => {
    alive.add(ws); ws.on("pong", () => alive.add(ws));
    info.clients = sockets.clients.size; d.onClients(info.clients); receiverFor(d, ws).config();
    ws.on("close", () => {
      receivers.get(ws)?.disconnect();
      if (wss !== sockets) return;
      info.clients = sockets.clients.size; d.onClients(info.clients);
    });
    ws.on("error", () => { receivers.get(ws)?.disconnect(); });
    ws.on("message", (data, binary) => {
      if (wss === sockets) handlePhoneMessage(d, ws, Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer), binary);
    });
  });
  let port = PORT_BASE;
  try {
    for (let i = 0; i < PORT_TRIES; i++) {
      try { await new Promise<void>((resolve, reject) => { srv.once("error", reject); srv.listen(port, "0.0.0.0", () => { srv.removeListener("error", reject); resolve(); }); }); break; }
      catch (error) { if (i === PORT_TRIES - 1 || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error; port++; }
    }
    const links = await lanLinks(port, pairingToken, fingerprint);
    token = pairingToken; lanPort = port; lanFingerprint = fingerprint;
    server = srv; wss = sockets;
    info = { running: true, url: links[0]!.url, qrDataUrl: links[0]!.qrDataUrl, clients: 0, lanAddresses: links };
    lanHeartbeat = setInterval(() => {
      for (const ws of sockets.clients) {
        if (!alive.has(ws)) { ws.terminate(); continue; }
        alive.delete(ws); ws.ping();
      }
    }, 25_000);
    lanHeartbeat.unref?.();
    log.info("轻说手机麦克风局域网服务已启动", { port });
    return remoteMicInfo();
  } catch (error) {
    sockets.close(); srv.closeAllConnections(); await new Promise<void>(resolve => srv.close(() => resolve()));
    throw error;
  }
}
