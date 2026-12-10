/* Native LAN socket adapter. Installed before the paired phone page's own script. */
(() => {
  'use strict';
  const epoch = __EPOCH_JSON__;
  const native = window.QingshuoNative;
  const sockets = new Map(), encoder = new TextEncoder();
  let nextId = 0;
  function post(id, op, fields = {}) { native.postMessage(JSON.stringify({ epoch, id, op, ...fields })); }
  function fire(s, type, fields = {}) {
    const ev = { type, target: s, ...fields };
    if (typeof s['on' + type] === 'function') { try { s['on' + type](ev); } catch (e) { console.error(e); } }
    for (const fn of s._listeners[type] || []) { try { fn(ev); } catch (e) { console.error(e); } }
  }
  function finish(s, code, reason, wasClean) {
    if (s.readyState === 3) return;
    s.readyState = 3; s._pending.clear(); s._buffered = 0;
    clearInterval(s._poll); sockets.delete(s._id);
    fire(s, 'close', { code, reason, wasClean });
  }
  native.onmessage = ({data}) => {
    let m; try { m = JSON.parse(data); } catch { return; }
    if (m.epoch !== epoch) return;
    const s = sockets.get(m.id); if (!s) return;
    if (m.type === 'open' && s.readyState === 0) { s.readyState = 1; fire(s, 'open'); }
    else if (m.type === 'message' && s.readyState === 1) {
      let data = m.data;
      if (m.binary) {
        const str = atob(data), bytes = Uint8Array.from(str, c => c.charCodeAt(0));
        data = s.binaryType === 'arraybuffer' ? bytes.buffer : new Blob([bytes]);
      }
      fire(s, 'message', { data, origin: __ORIGIN_JSON__ });
    } else if (m.type === 'ack') {
      for (const seq of s._pending.keys()) if (seq <= m.seq) s._pending.delete(seq);
      s._buffered = m.buffered;
    } else if (m.type === 'buffered') s._buffered = m.buffered;
    else if (m.type === 'error') fire(s, 'error');
    else if (m.type === 'close') finish(s, m.code, m.reason, m.clean);
  };
  class LanSocket {
    constructor(url) {
      if (sockets.size) throw new Error('Close the previous LAN socket first');
      this.url = String(url); this.readyState = 0; this.binaryType = 'blob';
      this.onopen = this.onmessage = this.onerror = this.onclose = null;
      this._id = ++nextId; this._seq = 0; this._pending = new Map(); this._buffered = 0; this._listeners = {};
      sockets.set(this._id, this);
      this._poll = setInterval(() => { if (this.readyState === 1) post(this._id, 'poll'); }, 100);
      try { post(this._id, 'open', {url: this.url}); }
      catch (e) { clearInterval(this._poll); sockets.delete(this._id); throw e; }
    }
    get bufferedAmount() { let n = this._buffered; for (const size of this._pending.values()) n += size; return n; }
    send(data) {
      if (this.readyState !== 1) throw new DOMException('Socket is not open', 'InvalidStateError');
      const binary = typeof data !== 'string'; let size, wire;
      if (binary) {
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data)
          : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
        if (!bytes) throw new TypeError('LAN send supports string / ArrayBuffer');
        size = bytes.byteLength;
        if (size > 65536) throw new RangeError('LAN message exceeds 64 KiB');
        let str = ''; for (let i = 0; i < bytes.length; i += 8192) str += String.fromCharCode(...bytes.subarray(i, i + 8192));
        wire = btoa(str);
      } else { size = encoder.encode(data).length; wire = data; }
      if (size > 65536 || this.bufferedAmount + size > 1048576 || this._pending.size >= 1024) {
        this.close(); throw new RangeError('LAN backpressure');
      }
      const seq = ++this._seq; this._pending.set(seq, size);
      try { post(this._id, 'send', {seq, binary, data: wire}); }
      catch (e) { this.close(); throw e; }
    }
    close(code = 1000, reason = '') {
      if (code !== 1000 && (code < 3000 || code > 4999)) throw new DOMException('Invalid close code', 'InvalidAccessError');
      if (encoder.encode(reason).length > 123) throw new DOMException('Close reason too long', 'SyntaxError');
      if (this.readyState >= 2) return;
      this.readyState = 2;
      post(this._id, 'close', {code, reason});
      // Permit the phone page to immediately create its replacement socket. Ids never repeat.
      sockets.delete(this._id); clearInterval(this._poll);
      queueMicrotask(() => finish(this, code, reason, true));
    }
    addEventListener(type, fn) { (this._listeners[type] ||= new Set()).add(fn); }
    removeEventListener(type, fn) { this._listeners[type]?.delete(fn); }
  }
  for (const [key, value] of Object.entries({CONNECTING:0, OPEN:1, CLOSING:2, CLOSED:3})) {
    Object.defineProperty(LanSocket, key, {value}); Object.defineProperty(LanSocket.prototype, key, {value});
  }
  Object.defineProperty(window, 'QingshuoLanTransport', {value: Object.freeze({createWebSocket: url => new LanSocket(url)}), writable: false});
  window.addEventListener('qingshuo-pause', () => { for (const s of [...sockets.values()]) s.close(); });
  window.addEventListener('pagehide', () => { for (const s of [...sockets.values()]) s.close(); });
})();
