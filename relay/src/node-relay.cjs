'use strict';
/** Self-hosted transport adapter. Reuses the Worker HTTP routes and exact phone page/protocol. */
const http = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');
const routes = require('./index.ts').default;
function createRelay({ publicOrigin, host = '127.0.0.1', port = 8788, allowLoopbackHttp = false, maxRooms = 1000, heartbeatMs = 30000 } = {}) {
  const u = new URL(publicOrigin);
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/' || (u.protocol !== 'https:' && !(allowLoopbackHttp && u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))) throw Error('QINGSHUO_PUBLIC_ORIGIN must be an HTTPS origin, without path or credentials');
  const trustedOrigin = u.origin, rooms = new Map(), sockets = new Set();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false, clientTracking: false });
  const send = (ws, value) => { if (ws?.readyState === WebSocket.OPEN && ws.bufferedAmount < 1024 * 1024) ws.send(JSON.stringify(value)); };
  const server = http.createServer(async (req, res) => {
    // Public TLS terminates at the reverse proxy. Never trust forwarded host/proto for origins.
    if (!['GET', 'HEAD'].includes(req.method) || !req.url.startsWith('/') || req.url.startsWith('//') || req.url.length > 1024) { res.writeHead(400); return res.end('invalid request'); }
    try {
      const url = new URL(req.url, trustedOrigin);
      if (/^\/(?:relay\/)?ws\//.test(url.pathname)) { res.writeHead(426); return res.end('expected websocket'); }
      const response = await routes.fetch(new Request(url, { headers: { 'accept-language': req.headers['accept-language'] || '' } }), {});
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(500); res.end('relay request failed'); }
  });
  server.requestTimeout = 10000; server.headersTimeout = 10000; server.maxHeadersCount = 40;
  function detach(ws) {
    sockets.delete(ws); const room = rooms.get(ws.roomId); if (!room || room[ws.role] !== ws) return;
    room[ws.role] = null; send(room[ws.role === 'phone' ? 'desktop' : 'phone'], { type: 'peer', connected: false });
    if (!room.desktop && !room.phone) rooms.delete(ws.roomId);
  }
  server.on('upgrade', (req, socket, head) => {
    const reject = status => { socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); };
    if (!req.url || req.url.length > 512 || !req.url.startsWith('/') || req.url.startsWith('//')) return reject('400 Bad Request');
    const url = new URL(req.url, trustedOrigin), roomId = url.pathname.match(/^\/(?:relay\/)?ws\/((?:[a-f0-9]{12}|[a-f0-9]{32}))$/)?.[1], role = url.searchParams.get('role');
    if (!roomId || !['desktop', 'phone'].includes(role)) return reject('400 Bad Request');
    if (req.headers.origin && req.headers.origin !== trustedOrigin) return reject('403 Forbidden');
    if ((!rooms.has(roomId) && rooms.size >= maxRooms) || sockets.size >= maxRooms * 2 + 10) return reject('503 Service Unavailable');
    wss.handleUpgrade(req, socket, head, ws => {
      ws.roomId = roomId; ws.role = role; ws.alive = true; ws.traffic = { at: Date.now(), bytes: 0 };
      const room = rooms.get(roomId) || { desktop: null, phone: null }; rooms.set(roomId, room);
      const previous = room[role]; room[role] = ws; sockets.add(ws); previous?.close(1000, 'replaced');
      if (room.desktop?.readyState === WebSocket.OPEN && room.phone?.readyState === WebSocket.OPEN) { send(room.desktop, { type: 'peer', connected: true }); send(room.phone, { type: 'peer', connected: true }); }
      else if (role === 'phone') send(ws, { type: 'peer', connected: false });
      ws.on('pong', () => { ws.alive = true; });
      ws.on('message', (data, binary) => {
        if (rooms.get(roomId)?.[role] !== ws) return;
        const now = Date.now(); if (now - ws.traffic.at >= 1000) ws.traffic = { at: now, bytes: 0 };
        ws.traffic.bytes += data.length;
        if (data.length > 65536 || ws.traffic.bytes > 1024 * 1024) return ws.close(1009, 'audio traffic limit');
        if (!binary && data.toString() === '{"type":"ping"}') return send(ws, { type: 'pong' });
        const peer = room[role === 'phone' ? 'desktop' : 'phone'];
        if (peer?.readyState === WebSocket.OPEN) {
          if (peer.bufferedAmount > 1024 * 1024) { peer.close(1013, 'slow connection'); return ws.close(1013, 'slow connection'); }
          // Synchronous ordered sends: no audio persistence, payload logs or Blob conversion.
          peer.send(data, { binary });
        }
      });
      ws.on('close', () => detach(ws)); ws.on('error', () => { detach(ws); ws.terminate(); });
    });
  });
  const heartbeat = setInterval(() => {
    for (const ws of sockets) { if (!ws.alive) { detach(ws); ws.terminate(); } else { ws.alive = false; ws.ping(); } }
  }, heartbeatMs); heartbeat.unref();
  return { server, listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); }); }), close: () => new Promise(resolve => { clearInterval(heartbeat); for (const ws of sockets) ws.terminate(); wss.close(); server.close(resolve); }), stats: () => ({ rooms: rooms.size, connections: sockets.size, audioStorage: false }) };
}
module.exports = { createRelay };
if (require.main === module) {
  try {
    const relay = createRelay({ publicOrigin: process.env.QINGSHUO_PUBLIC_ORIGIN, host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 8788), allowLoopbackHttp: process.env.QINGSHUO_LOCAL_TEST === '1' });
    relay.listen().then(address => console.log('轻说中转已监听 ' + address.address + ':' + address.port + '；音频仅内存转发。')).catch(() => { console.error('中转监听失败'); process.exitCode = 1; });
    let closing = false; const stop = () => { if (closing) return; closing = true; void relay.close().then(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); }; process.on('SIGTERM', stop); process.on('SIGINT', stop);
  } catch { console.error('请配置 QINGSHUO_PUBLIC_ORIGIN 为自有 HTTPS 根域，例如 https://relay.your-domain.example；开发文档见 README。'); process.exitCode = 1; }
}
