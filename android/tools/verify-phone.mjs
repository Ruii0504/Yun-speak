import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ts = require(path.join(root, 'desktop/node_modules/typescript/lib/typescript.js'));
const source = fs.readFileSync(path.join(root, 'relay/src/phone.ts'), 'utf8');
const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true });
assert.equal(result.diagnostics.length, 0);
const module = { exports: {} };
const resampler = { exports: {} };
const resamplerSource = fs.readFileSync(path.join(root, 'relay/src/phone-resampler.ts'), 'utf8');
vm.runInNewContext(ts.transpileModule(resamplerSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, resampler);
vm.runInNewContext(result.outputText, { ...module, require(id) {
  assert.equal(id, './phone-resampler'); return resampler.exports;
} });
const { phonePage, manifest, swJs, PHONE_LANGS } = module.exports;
let checks = 0;
function check(name, fn) { fn(); checks++; console.log('PASS ' + name); }
const room = 'a'.repeat(32);
const page = phonePage(room, '/relay', 'zh-CN');
const scriptOf = (html) => html.match(/<script>([\s\S]*)<\/script>/)[1];
const script = scriptOf(page);
new vm.Script(script);
const ast = ts.createSourceFile('phone-client.js', script, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
const fn = (name) => ast.statements.find((s) => ts.isFunctionDeclaration(s) && s.name.text === name).getText(ast);
const constants = {};
vm.runInNewContext(script.slice(0, script.indexOf('const ROOM_RE')), constants);
const worklet = vm.runInNewContext(script.slice(0, script.indexOf('const ROOM_RE')) + '\nWORKLET_SOURCE;', {});
check('all language pages and service worker parse', () => {
  for (const lang of PHONE_LANGS) {
    const html = phonePage(room, '/relay', lang);
    new vm.Script(scriptOf(html));
    assert(!/speaktype|wookat|workers\.dev/i.test(html.replace(/<script>[\s\S]*<\/script>/, '')));
    assert.equal(JSON.parse(manifest('/relay', lang)).short_name, '轻说');
  }
  new vm.Script(swJs('/relay'));
});
check('LAN has no PWA resources and token is safely serialized', () => {
  const html = phonePage(null, '', 'zh-CN', { lanToken: '</script>?token' });
  assert(!/<link[^>]+(?:manifest|icon)/.test(html));
  assert.equal((html.match(/<\/script>/g) || []).length, 1);
  new vm.Script(scriptOf(html));
  assert(script.includes("url.search = LAN ? '?t=' + encodeURIComponent(TRANSPORT.lanToken)"));
  assert(script.includes("(LAN && TRANSPORT.lanEndpoint) || location.href"));
  assert(script.includes("url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'"));
});
check('room validation accepts only 12 or 32 hex characters', () => {
  const re = /^(?:[0-9a-f]{12}|[0-9a-f]{32})$/;
  assert(re.test('abcdef123456')); assert(re.test(room));
  for (const bad of ['a'.repeat(11), 'a'.repeat(13), 'a'.repeat(31), 'a'.repeat(33), 'g'.repeat(32)]) assert(!re.test(bad));
  assert(script.includes('const ROOM_RE = ' + re.toString()));
  assert(page.includes('maxlength="32"'));
});
function processor() {
  const messages = [];
  let Processor;
  class Base { constructor() { this.port = { postMessage: (m) => messages.push(m), onmessage: null }; } }
  vm.runInNewContext(worklet, { sampleRate: 16000, AudioWorkletProcessor: Base, registerProcessor: (_name, C) => { Processor = C; }, Int16Array, ArrayBuffer, Math });
  return { node: new Processor(), messages };
}
check('worklet preserves every sample including a short tail across irregular render quanta', () => {
  for (const length of [1, 127, 128, 319, 320, 321, 1664, 16001]) {
    const { node, messages } = processor();
    node.port.onmessage({ data: { type: 'begin' } });
    const values = Float32Array.from({ length }, (_, i) => Math.sin(i * .17) * 1.1);
    for (let pos = 0; pos < length; pos += 128) node.process([[values.slice(pos, pos + 128)]], [[new Float32Array(128)]]);
    node.port.onmessage({ data: { type: 'flush' } });
    const frames = messages.filter((m) => m.type === 'frame');
    const actual = frames.flatMap((m) => Array.from(new Int16Array(m.pcm)));
    const expected = Array.from(values, (v) => { const c = Math.max(-1, Math.min(1, v)); return Math.round(c * (c < 0 ? 32768 : 32767)); });
    assert.deepEqual(actual, expected);
    assert(frames.every((m, i) => m.sequence === i + 1 && m.pcm.byteLength <= 640));
    assert.equal(messages.at(-1).samples, length);
    assert.equal(messages.at(-1).frames, Math.ceil(length / 320));
    assert.equal(frames.at(-1).pcm.byteLength / 2, (length % 320) || 320);
    const count = messages.length;
    node.process([[new Float32Array(128)]], []);
    assert.equal(messages.length, count);
  }
});
check('worklet is silent before begin, silent at output, and discards a cancelled tail', () => {
  const { node, messages } = processor();
  node.process([[new Float32Array(128).fill(.5)]], []); assert.equal(messages.length, 0);
  node.port.onmessage({ data: { type: 'begin' } });
  const out = new Float32Array(128).fill(1);
  node.process([[new Float32Array(128).fill(1), new Float32Array(128).fill(-1)]], [[out]]);
  assert(out.every((v) => v === 0));
  node.port.onmessage({ data: { type: 'cancel' } });
  node.port.onmessage({ data: { type: 'flush' } });
  assert.equal(messages.filter((m) => m.type === 'frame').length, 0);
  assert.equal(messages.at(-1).samples, 0);
});
function packetFixture(raw) {
  const sent = [], errors = [];
  const socket = { readyState: 1, bufferedAmount: 0, send: (packet) => sent.push(packet) };
  const s = { id: 0xffffffff, socket, phase: 'recording', frames: 0, samples: 0, queue: [], firstFrameMs: null, startedAt: 0, accepted: false, flushed: false, stopRequestedAt: 19, drainedAt: 27, diagnostics: new Set(), ctx: { state: 'running', sampleRate: 16000 }, stream: { getAudioTracks: () => [{ muted: false }] }, startMessage: { type: 'start', protocol: 2, id: 0xffffffff }, ...(raw === undefined ? {} : { phoneTelemetry: { raw, rawSamples: 0, sequence: 0, peak: 0, queue: [] } }) };
  let nextTimer = 0;
  const timers = new Map();
  const env = { setTimeout: (cb) => { timers.set(++nextTimer, cb); return nextTimer; }, clearTimeout: (id) => timers.delete(id), session: s, ws: socket, lastSubmittedId: null, ArrayBuffer, Int16Array, DataView, Math, performance: { now: () => 30 }, L: { flushFailed: 'flush failed', networkError: 'network error', acceptTimeout: 'not accepted', interrupted: 'cancelled', sent: 'pending desktop' }, cancelCapture: (message) => errors.push(message), closeResources: () => {}, status: () => {}, render: () => {} };
  vm.createContext(env);
  vm.runInContext(['observePhoneBuffer', 'disableRawTap', 'onRawTap', 'sendRawTap', 'captureDiagnostic', 'beginDesktopCapture', 'sendQueued', 'onFrame', 'maybeFinish'].map(fn).join('\n'), env);
  return { s, env, sent, errors };
}
const controls = (sent) => sent.filter((packet) => typeof packet === 'string').map((packet) => JSON.parse(packet));
const frames = (sent) => sent.filter((packet) => packet instanceof ArrayBuffer).map((packet) => new DataView(packet));
check('QSP2 uses LE header and PCM; waits for acceptance; stop follows flushed tail', () => {
  const { s, env, sent, errors } = packetFixture();
  env.onFrame(s, { sequence: 1, pcm: Int16Array.of(-32768, -1, 0, 1, 32767).buffer });
  env.onFrame(s, { sequence: 2, pcm: Int16Array.of(123).buffer });
  assert.equal(frames(sent).length, 0);
  assert.deepEqual(controls(sent).map((m) => m.type), ['capture-diagnostic', 'start']);
  s.accepted = true; env.sendQueued(s);
  assert.equal(frames(sent).length, 2);
  const [header, tail] = frames(sent);
  assert.equal(header.getUint32(0, true), 0x32505351);
  assert.equal(header.getUint32(4, true), 0xffffffff);
  assert.equal(header.getUint32(8, true), 1);
  assert.equal(header.getUint32(12, true), 5);
  assert.equal(header.getInt16(16, true), -32768);
  assert.equal(header.getInt16(24, true), 32767);
  assert.equal(tail.getUint32(8, true), 2);
  assert.equal(tail.getUint32(12, true), 1);
  assert.equal(tail.getInt16(16, true), 123);
  env.maybeFinish(s); assert(!controls(sent).some((m) => m.type === 'stop'));
  s.flushed = true; env.maybeFinish(s);
  const stop = JSON.parse(sent.at(-1));
  assert.equal(stop.type, 'stop'); assert.equal(stop.id, s.id);
  assert.equal(stop.frames, 2); assert.equal(stop.samples, 6); assert.equal(stop.firstFrameMs, 30);
  assert.equal(stop.phoneDrainMs, 8); assert.equal(stop.phoneDeliveryMs, 3);
  assert.equal(env.lastSubmittedId, s.id); assert.equal(errors.length, 0);
});
check('QSP1 is opt-in, and diagnostic backpressure does not drop production frames', () => {
  for (const raw of [false, true]) {
    const { s, env, sent, errors } = packetFixture(raw);
    env.onRawTap(s, Int16Array.of(-12).buffer);
    env.onFrame(s, { sequence: 1, pcm: Int16Array.of(-12).buffer });
    const start = controls(sent).find((m) => m.type === 'start');
    assert.equal(start.diagnosisStage1Source, raw ? 'pre-worklet' : undefined);
    s.accepted = true; env.sendQueued(s);
    s.socket.bufferedAmount = 35 * 1024;
    env.onFrame(s, { sequence: 2, pcm: Int16Array.of(34).buffer });
    env.onRawTap(s, Int16Array.of(34).buffer);
    s.socket.bufferedAmount = 0;
    env.onFrame(s, { sequence: 3, pcm: Int16Array.of(56).buffer });
    s.flushed = true; env.maybeFinish(s);
    const wire = frames(sent);
    const regular = wire.filter((p) => p.getUint32(0, true) === 0x32505351);
    const diagnostic = wire.filter((p) => p.getUint32(0, true) === 0x31505351);
    assert.deepEqual(regular.map((p) => p.getUint32(8, true)), [1, 2, 3]);
    assert.equal(diagnostic.length, raw ? 1 : 0);
    if (raw) {
      assert.equal(diagnostic[0].getUint32(8, true), 0);
      assert.equal(diagnostic[0].getInt16(16, true), -12);
    }
    const stop = JSON.parse(sent.at(-1));
    assert.equal(stop.frames, 3); assert.equal(stop.diagnosisRawSamples, raw ? 1 : 0);
    assert.equal(stop.bufferedAmountPeak, 35 * 1024); assert.equal(errors.length, 0);
  }
});
check('invalid frame order, oversized frames, and network backpressure cancel instead of commit', () => {
  for (const m of [{ sequence: 2, pcm: Int16Array.of(1).buffer }, { sequence: 1, pcm: new ArrayBuffer(1) }, { sequence: 1, pcm: new ArrayBuffer(642) }]) {
    const f = packetFixture(); f.env.onFrame(f.s, m); assert.equal(f.errors.length, 1); assert.equal(f.sent.length, 0);
  }
  const f = packetFixture(); f.s.accepted = true; f.s.socket.bufferedAmount = 1024 * 1024 + 1;
  f.env.onFrame(f.s, { sequence: 1, pcm: Int16Array.of(1).buffer });
  assert.equal(f.errors[0], 'network error'); assert.equal(frames(f.sent).length, 0);
  assert(!controls(f.sent).some((m) => m.type === 'stop'));
});
check('click lifecycle and strict capture configuration remain present', () => {
  assert(!source.includes('createScriptProcessor')); assert(!source.includes('Math.floor(i * ratio)'));
  assert(script.includes('pendingPress === press')); assert(script.includes('if (!valid()) return;'));
  assert(script.includes('ctx.sampleRate < 16000 || ctx.sampleRate > 384000'));
  assert(!script.includes('ctx.sampleRate !== 16000'));
  assert(script.includes("m.capturePolicy !== 'raw-pcm'"));
  assert(script.includes('const requested = { echoCancellation: false, noiseSuppression: false, autoGainControl: false }'));
  assert(script.includes('channelCount: { ideal: 1 }, ...requested'));
  assert(script.includes("capturePolicy: 'raw-pcm', requested, sampleRate: 16000, contextSampleRate: ctx.sampleRate"));
  assert(script.includes('trackSettings[name] !== undefined && trackSettings[name] !== false'));
  assert(!/quietMode|comparisonPreset|fixedGainDb|sampleRate: \{ ideal: 16000/.test(script));
  assert(script.includes("s.flushTimer = setTimeout")); assert(script.includes('}, 2000)'));
  assert(script.includes("{ type: 'cancel', id: s.id }"));
  assert(script.includes("talk.addEventListener('click', toggleRecording)"));
  assert(fn('toggleRecording').includes('else finishRecording()'));
  assert(!script.includes("talk.addEventListener('pointerdown'"));
  assert(!script.includes("talk.addEventListener('pointerup'"));
  assert(script.includes("window.addEventListener('qingshuo-pause'"));
});
console.log('Verified ' + checks + ' function/static checks; no device or browser recording was used.');
