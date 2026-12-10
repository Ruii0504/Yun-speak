const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
let source = fs.readFileSync(path.resolve(__dirname, '../../app/src/main/assets/lan/transport.js'), 'utf8')
  .replace('__EPOCH_JSON__', '"epoch-one"').replace('__ORIGIN_JSON__', '"https://192.168.1.5:8443"');
let checks = 0;
function test(name, fn) { fn(); checks++; console.log('PASS ' + name); }
function fixture() {
  const sent = [], handlers = {}, timers = new Set();
  const window = {QingshuoNative: {postMessage(raw) { sent.push(JSON.parse(raw)); }}, addEventListener(k, fn) { handlers[k] = fn; }};
  const context = {window, console, TextEncoder, Uint8Array, ArrayBuffer, Blob, DOMException, queueMicrotask,
    btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
    setInterval(fn) {timers.add(fn); return fn;}, clearInterval(fn) {timers.delete(fn);} };
  vm.runInNewContext(source, context);
  const create = () => window.QingshuoLanTransport.createWebSocket('wss://192.168.1.5:8443/ws?t=' + 'a'.repeat(32));
  const deliver = (id, type, fields = {}) => window.QingshuoNative.onmessage({data: JSON.stringify({epoch:'epoch-one', id, type, ...fields})});
  return {sent, handlers, timers, window, create, deliver};
}
test('ready states, ordered JSON/P2 ArrayBuffer, exact binary payload and ack', () => {
  const f = fixture(), s = f.create(); let opened = 0; s.onopen = () => opened++;
  assert.equal(s.readyState, 0); assert.throws(() => s.send('before-open'));
  f.deliver(1, 'open'); assert.equal(opened, 1); assert.equal(s.readyState, s.OPEN);
  s.send('{"type":"start","id":123,"protocol":2}');
  const packet = new Uint8Array(656); const header = new DataView(packet.buffer);
  header.setUint32(0, 0x32505351, true); header.setUint32(4, 123, true); header.setUint32(8, 1, true); header.setUint32(12, 320, true);
  for (let i = 16; i < packet.length; i++) packet[i] = i & 255;
  s.send(packet.buffer); s.send('{"type":"stop","id":123}');
  assert.deepEqual(f.sent.map(x => x.op), ['open', 'send', 'send', 'send']);
  assert.deepEqual(f.sent.slice(1).map(x => x.seq), [1, 2, 3]);
  assert.deepEqual(Buffer.from(f.sent[2].data, 'base64'), Buffer.from(packet));
  assert.equal(f.sent[2].binary, true); assert(s.bufferedAmount > 656);
  f.deliver(1, 'ack', {seq:3, buffered:123}); assert.equal(s.bufferedAmount, 123);
  f.deliver(1, 'buffered', {buffered:0}); assert.equal(s.bufferedAmount, 0);
  s.close(); assert.equal(f.timers.size, 0); assert.equal(s.readyState, 2);
});
test('inbound string / ArrayBuffer, bad epoch and old socket callbacks isolated', () => {
  const f = fixture(), first = f.create(); let got = [];
  f.deliver(1, 'open'); first.onmessage = ev => got.push(ev.data); first.binaryType = 'arraybuffer';
  f.deliver(1, 'message', {data:'hello', binary:false}); f.deliver(1, 'message', {data:'AQID', binary:true});
  assert.equal(got[0], 'hello'); assert.deepEqual([...new Uint8Array(got[1])], [1,2,3]);
  f.window.QingshuoNative.onmessage({data: JSON.stringify({epoch:'stale', id:1, type:'message', data:'stale'})}); assert.equal(got.length, 2);
  first.close(); const second = f.create(); f.deliver(2, 'open'); let count = 0; second.onmessage = () => count++;
  f.deliver(1, 'message', {data:'stale'}); f.deliver(2, 'message', {data:'current'}); assert.equal(count, 1); second.close();
});
test('bounded send queue, oversized packets, close validation and release', () => {
  const f = fixture(), s = f.create(); f.deliver(1, 'open');
  assert.throws(() => s.send(new ArrayBuffer(65537)), /64 KiB/);
  assert.throws(() => s.close(1006)); assert.throws(() => s.close(1000, 'x'.repeat(124)));
  for (let i = 0; i < 16; i++) s.send(new ArrayBuffer(65536));
  assert.equal(s.bufferedAmount, 1048576); assert.throws(() => s.send('x'), /backpressure/);
  assert.equal(s.readyState, 2); assert.equal(f.timers.size, 0);
});
test('background cancels, replacement works and stale epoch cannot reopen', () => {
  const f = fixture(), s = f.create(); f.deliver(1, 'open'); f.handlers['qingshuo-pause']();
  assert.equal(f.sent.at(-1).op, 'close'); assert.equal(f.timers.size, 0);
  const second = f.create(); f.deliver(1, 'open'); assert.equal(second.readyState, 0);
  f.deliver(2, 'open'); assert.equal(second.readyState, 1); second.close();
});
console.log('Verified ' + checks + ' JS transport behavior groups; no browser / Android device / microphone used.');
