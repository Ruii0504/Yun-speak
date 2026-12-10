/** 轻说公网音频中转。Both endpoints dial out; no LAN discovery or inbound desktop port is required. */
import { ICON_192_B64, ICON_512_B64 } from "./icons";
import { manifest, swJs, phonePage } from "./phone";
export interface Env { ROOM: DurableObjectNamespace; }
const ROOM_RE = /^(?:[0-9a-f]{12}|[0-9a-f]{32})$/;
const OPEN = 1;
const MAX_MESSAGE_BYTES = 65536;

export class Room {
  private desktop: WebSocket | null;
  private phone: WebSocket | null;
  private traffic = new WeakMap<WebSocket, { at: number; bytes: number }>();
  constructor(private state: DurableObjectState) {
    // Socket attachments contain only role/order metadata. Audio is never written to storage.
    const latest = (role: string) => state.getWebSockets(role).filter(ws => ws.readyState === OPEN).sort((a,b) => (b.deserializeAttachment()?.order ?? 0) - (a.deserializeAttachment()?.order ?? 0))[0] ?? null;
    this.desktop = latest("desktop"); this.phone = latest("phone");
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }
  fetch(request: Request): Response {
    const url = new URL(request.url), role = url.searchParams.get("role");
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket" || (role !== "desktop" && role !== "phone")) return new Response("expected websocket", { status: 400 });
    const pair = new WebSocketPair(); const [client, server] = [pair[0], pair[1]];
    const order = 1 + Math.max(0, ...this.state.getWebSockets().map(ws => Number(ws.deserializeAttachment()?.order) || 0));
    this.state.acceptWebSocket(server, [role]); server.serializeAttachment({ role, order });
    if (role === "desktop") { const old = this.desktop; this.desktop = server; old?.close(1000, "replaced"); }
    else { const old = this.phone; this.phone = server; old?.close(1000, "replaced"); }
    if (this.desktop?.readyState === OPEN && this.phone?.readyState === OPEN) {
      this.desktop.send('{"type":"peer","connected":true}'); this.phone.send('{"type":"peer","connected":true}');
    } else if (role === "phone") server.send('{"type":"peer","connected":false}');
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const role = ws.deserializeAttachment()?.role as string;
    if ((role === "phone" ? this.phone : this.desktop) !== ws) return;
    const size = typeof message === "string" ? new TextEncoder().encode(message).byteLength : message.byteLength;
    const now = Date.now(), traffic = this.traffic.get(ws) ?? { at: now, bytes: 0 };
    if (now - traffic.at >= 1000) { traffic.at = now; traffic.bytes = 0; }
    traffic.bytes += size; this.traffic.set(ws, traffic);
    if (size > MAX_MESSAGE_BYTES || traffic.bytes > 1024 * 1024) { ws.close(1009, "audio traffic limit"); return; }
    const dst = role === "phone" ? this.desktop : this.phone;
    // Hibernation delivers string/ArrayBuffer directly: no asynchronous Blob conversion can reorder tail PCM and stop.
    if (dst?.readyState === OPEN) dst.send(message);
  }
  private detach(ws: WebSocket): void {
    if (this.desktop === ws) { this.desktop = null; if (this.phone?.readyState === OPEN) this.phone.send('{"type":"peer","connected":false}'); }
    else if (this.phone === ws) { this.phone = null; if (this.desktop?.readyState === OPEN) this.desktop.send('{"type":"peer","connected":false}'); }
  }
  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    this.detach(ws); try { ws.close(code, reason); } catch { /* Already closed. */ }
  }
  webSocketError(ws: WebSocket): void { this.detach(ws); try { ws.close(1011, "connection failed"); } catch {} }
}
const PAGE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "permissions-policy": "microphone=(self), camera=(self)", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'" };
function png(base64: string): Response {
  const bin = atob(base64); const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return new Response(bytes, { headers: { "content-type": "image/png", "cache-control": "public,max-age=3600", "x-content-type-options": "nosniff" } });
}
export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    const url = new URL(request.url);
    const prefixed = url.pathname === "/relay" || url.pathname.startsWith("/relay/");
    const base = prefixed ? "/relay" : "";
    const path = prefixed ? url.pathname.slice(6) || "/" : url.pathname;
    if (path === "/health") return Response.json({ service: "qingshuo-relay", protocol: 2, audioStorage: false }, { headers: { "cache-control": "no-store" } });
    const lang = url.searchParams.get("lang") ?? request.headers.get("accept-language");
    if (path === "/app" || path === "/") return new Response(phonePage(null, base, lang), { headers: PAGE_HEADERS });
    if (path === "/manifest.webmanifest") return new Response(manifest(base, lang), { headers: { "content-type": "application/manifest+json", "cache-control": "no-store" } });
    if (path === "/sw.js") return new Response(swJs(base), { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "service-worker-allowed": base + "/" } });
    if (path === "/icon-192.png") return png(ICON_192_B64);
    if (path === "/icon-512.png") return png(ICON_512_B64);
    const page = path.match(/^\/m\/([0-9a-f]+)$/);
    if (page && ROOM_RE.test(page[1]!)) return new Response(phonePage(page[1]!, base, lang), { headers: PAGE_HEADERS });
    const ws = path.match(/^\/ws\/([0-9a-f]+)$/);
    if (ws && ROOM_RE.test(ws[1]!)) {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) return new Response("origin not allowed", { status: 403 });
      return env.ROOM.get(env.ROOM.idFromName(ws[1]!)).fetch(request);
    }
    return new Response("轻说中转服务：请从电脑端扫码配对。", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};
