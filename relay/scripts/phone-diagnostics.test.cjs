const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const phoneSource = fs.readFileSync(path.join(__dirname, '../src/phone.ts'), 'utf8');
const { outputText } = ts.transpileModule(phoneSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const phoneModule = { exports: {} };
const resampler = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/phone-resampler.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports: resampler.exports });
vm.runInNewContext(outputText, { exports: phoneModule.exports, require(id) {
  assert.equal(id, './phone-resampler'); return resampler.exports;
} });
const { phonePage } = phoneModule.exports;
const PRODUCTION = 0x32505351, RAW = 0x31505351;
const ORIGIN = 'https://192.168.1.5:8443', TOKEN = 'a'.repeat(32), EPOCH = 's1-test';
const UA = 'Mozilla/5.0 (Linux; Android 15; REA-AN00 Build/HONOR; wv) AppleWebKit/537.36 Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36';
const TRACK = { sampleRate: 48000, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false, deviceId: 'legacy-id', groupId: 'legacy-group' };
const WAVE = [-1.2, -0.5, 0, 0.5, 1.2];
const QUANTIZED = [-32768, -16384, 0, 16384, 32767];

const requested = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
function fixture({ lan = true, native = false, ua = UA, permission, deviceRate = 16000, metadata, actual = TRACK } = {}) {
  let stopped = false, closed = false;
  const wire = [], contexts = [], constraints = [], elements = new Map();
  const tasks = [], blobs = new Map(), fromNative = [];
  let processor, worklet, socket, rawAttempts = 0, buffered = 0, rejectRaw = false;
  let now = 0, phase = 0;
  const element = () => ({ listeners: {}, classList: { toggle() {} }, dataset: {}, textContent: '', setAttribute() {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
  });
  const document = { documentElement: {}, hidden: false, querySelectorAll: () => [], querySelector: () => null,
    addEventListener() {}, getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
  };
  const processMessage = (data) => typeof data === 'string' ? JSON.parse(data) : Buffer.from(new Uint8Array(data));
  class Socket {
    constructor() { socket = this; this.readyState = 0; }
    get bufferedAmount() { return buffered; }
    close() { this.readyState = 3; }
    send(data) {
      const value = processMessage(data);
      if (Buffer.isBuffer(value) && value.readUInt32LE(0) === RAW) {
        rawAttempts++;
        if (rejectRaw) throw Error('injected diagnostic send failure (socket remains open)');
      }
      wire.push(value);
    }
  }
  class WorkletNode {
    constructor() {
      const p = new processor();
      this.port = { postMessage: data => tasks.push(() => p.port.onmessage?.({ data })) };
      p.port.postMessage = data => tasks.push(() => this.port.onmessage?.({ data }));
      worklet = p;
    }
    connect() {}
    disconnect() {}
  }
  class Url extends URL {
    static createObjectURL(blob) {
      const url = 'blob:mock-' + (blobs.size + 1); blobs.set(url, blob.parts.join('')); return url;
    }
    static revokeObjectURL(url) { blobs.delete(url); }
  }
  class AudioContext {
    constructor(options) {
      contexts.push(options); this.sampleRate = options.sampleRate ?? deviceRate; this.state = 'suspended'; this.destination = {};
      this.audioWorklet = { addModule: async url => { context.sampleRate = this.sampleRate; return vm.runInContext('(() => {\n' + blobs.get(url) + '\n})();', context, { filename: 'capture-worklet.js' }); } };
    }
    async resume() { this.state = 'running'; }
    async close() { closed = true; this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
  }
  const window = { __qingshuoAndroidDiagnosis: metadata, AudioContext, AudioWorkletNode: WorkletNode, isSecureContext: true, addEventListener() {} };
  const navigator = { userAgent: ua, language: 'en', mediaDevices: { async getUserMedia(options) {
    constraints.push(options); await permission;
    const track = { muted: false, getSettings: () => actual, stop() { stopped = true; } };
    return { getAudioTracks: () => [track], getTracks: () => [track] };
  } } };
  const context = vm.createContext({ window, document, navigator, URL: Url, URLSearchParams,
    location: new URL(native ? 'https://appassets.androidplatform.net/' : ORIGIN), WebSocket: Socket,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    crypto: { getRandomValues: values => values.fill(41) }, performance: { now: () => ++now },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    Blob: class { constructor(parts) { this.parts = parts; } },
    AudioWorkletNode: WorkletNode, AudioWorkletProcessor: class { constructor() { this.port = {}; } },
    registerProcessor(name, klass) { assert.equal(name, 'qingshuo-capture-v2'); processor = klass; },
    TextEncoder, DOMException, queueMicrotask, console,
    btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
  });
  const nativeEvent = (type, fields = {}) => window.QingshuoNative.onmessage({
    data: JSON.stringify({ epoch: EPOCH, id: 1, type, ...fields }),
  });
  if (native) {
    window.QingshuoNative = { postMessage(data) {
      const m = JSON.parse(data); fromNative.push(m);
      if (m.op === 'send') wire.push(m.binary ? Buffer.from(m.data, 'base64') : JSON.parse(m.data));
    } };
    const transport = fs.readFileSync(path.join(__dirname, '../../android/app/src/main/assets/lan/transport.js'), 'utf8');
    vm.runInContext(transport.replace('__EPOCH_JSON__', JSON.stringify(EPOCH)).replace('__ORIGIN_JSON__', JSON.stringify(ORIGIN)), context);
  }
  const html = phonePage(lan ? null : 'ab'.repeat(6), '', 'en', lan ? { lanToken: TOKEN, lanEndpoint: ORIGIN } : undefined);
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context, { filename: 'phone-page.js' });
  if (native) {
    assert.equal(socket, undefined, 'no Chromium socket fallback');
    assert.equal(fromNative[0].url, ORIGIN.replace('https:', 'wss:') + '/ws?t=' + TOKEN);
    nativeEvent('open');
  } else { socket.readyState = 1; socket.onopen(); }
  const pump = () => { while (tasks.length) tasks.shift()(); };
  const receive = m => native ? nativeEvent('message', { data: JSON.stringify(m), binary: false }) : socket.onmessage({ data: JSON.stringify(m) });
  const latest = type => wire.findLast(m => m.type === type);
  const click = () => elements.get('talk').listeners.click({ preventDefault() {} });
  return { wire, contexts, constraints, fromNative, latest, receive, html, elements, released: () => stopped && closed,
    config: options => receive({ type: 'config', protocol: 2, capturePolicy: 'raw-pcm', ...requested, ...options }),
    click,
    ready: async () => { await new Promise(setImmediate); pump(); },
    accept: id => receive({ type: 'accepted', id: id ?? latest('start').id }),
    finish: () => { click(); pump(); return latest('stop'); },
    feed(n) {
      assert(worklet, 'expected initialized worklet');
      while (n > 0) {
        const block = Float32Array.from({ length: Math.min(n, 128) }, () => WAVE[phase++ % WAVE.length]);
        worklet.process([[block]], []); pump(); n -= block.length;
      }
    },
    setBuffered: n => { buffered = n; },
    failRaw: () => { rejectRaw = true; },
    rawAttempts: () => rawAttempts,
  };
}
const plain = value => JSON.parse(JSON.stringify(value));
const packets = (f, magic) => f.wire.filter(m => Buffer.isBuffer(m) && (magic === undefined || m.readUInt32LE(0) === magic));
const kinds = f => f.wire.map(m => Buffer.isBuffer(m) ? m.readUInt32LE(0) : m.type).filter(x => x !== 'capture-diagnostic');
async function record(f, settings) { f.config(settings); f.click(); await f.ready(); }
function checkPacket(packet, magic, id, sequence, samples) {
  assert.equal(packet.length, 16 + samples * 2);
  assert.deepEqual([0, 4, 8, 12].map(n => packet.readUInt32LE(n)), [magic, id, sequence, samples]);
}

test('raw is LAN-only and defaults off; only literal true opts in', async () => {
  for (const [lan, setting] of [[true, {}], [true, { diagnosisAudio: false }], [true, { diagnosisAudio: 'true' }], [true, { diagnosisAudio: 1 }], [false, { diagnosisAudio: true }]]) {
    const f = fixture({ lan });
    await record(f, setting);
    f.feed(320); f.accept();
    const stop = f.finish(), start = f.latest('start');
    assert.equal(f.rawAttempts(), 0);
    assert.deepEqual(kinds(f), ['start', PRODUCTION, 'stop-request', 'stop']);
    assert.equal(start.diagnosisStage1Source, undefined);
    assert.equal(stop.diagnosisRawSamples, lan ? 0 : undefined);
    assert.equal(stop.bufferedAmountPeak, lan ? 0 : undefined);
    assert.equal(Boolean(start.diagnosisDevice), lan);
  }
});

test('accepted matches the capture; exact little-endian input PCM and short tail precede stop', async () => {
  const f = fixture();
  await record(f, { diagnosisAudio: true });
  f.feed(337);
  const { id } = f.latest('start');
  f.accept(id + 1); assert.equal(packets(f).length, 0);
  assert.equal(f.finish(), undefined, 'stop waits for desktop acceptance after local drain');
  f.accept(); f.accept();
  assert.deepEqual(kinds(f), ['start', 'stop-request', PRODUCTION, PRODUCTION, RAW, RAW, 'stop']);
  const [p0, p1] = packets(f, PRODUCTION), [r0, r1] = packets(f, RAW);
  for (const [chunk, p, r, count] of [[0, p0, r0, 320], [1, p1, r1, 17]]) {
    checkPacket(p, PRODUCTION, id, chunk + 1, count);
    checkPacket(r, RAW, id, chunk, count);
    assert.deepEqual(r.subarray(16), p.subarray(16));
    for (let i = 0; i < count; i++) assert.equal(r.readInt16LE(16 + i * 2), QUANTIZED[(chunk * 320 + i) % WAVE.length]);
  }
  const stop = f.latest('stop');
  assert.equal(stop.id, id);
  assert.equal(stop.frames, 2);
  assert.equal(stop.samples, 337);
  assert.equal(stop.diagnosisRawSamples, 337);
});

test('start distinguishes requested constraints, track settings, and actual 16 kHz context', async () => {
  const f = fixture();
  await record(f, { diagnosisAudio: true });
  f.feed(320);
  const start = f.latest('start');
  assert.deepEqual(start.diagnosisDevice, { userAgent: UA, model: 'REA-AN00', androidVersion: '15', webViewVersion: '131.0.6778.135' });
  assert.deepEqual(start.trackSettings, TRACK);
  assert.equal(start.diagnosisStage1Source, 'pre-worklet');
  assert.equal(start.sampleRate, 16000);
  assert.equal(start.contextSampleRate, 16000);
  assert.deepEqual(plain(f.contexts), [{ latencyHint: 'interactive' }]);
  assert.deepEqual(start.requested, requested);
  assert.deepEqual(plain(f.constraints), [{ audio: { channelCount: { ideal: 1 }, ...requested }, video: false }]);
});

test('reduced UA does not fabricate Android/model/WebView; UA is printable and bounded', async () => {
  const f = fixture({ ua: '\x01Mozilla/5.0 (Linux; Android 10; K) Chrome/131.0.0.0 ' + 'x'.repeat(300) + '\u263a' });
  await record(f); f.feed(320);
  const { diagnosisDevice: device } = f.latest('start');
  assert.deepEqual(Object.keys(device), ['userAgent']);
  assert.equal(device.userAgent.length, 256);
  assert.match(device.userAgent, /^[\x20-\x7e]+$/);
});

test('60 seconds caps the diagnostic prefix only, not production audio', async () => {
  const f = fixture();
  await record(f, { diagnosisAudio: true });
  f.feed(320); f.accept(); f.feed(960000 + 17 - 320);
  const stop = f.finish(), raw = packets(f, RAW), production = packets(f, PRODUCTION);
  assert.equal(raw.length, 3000);
  assert.equal(production.length, 3001);
  checkPacket(raw.at(-1), RAW, stop.id, 2999, 320);
  checkPacket(production.at(-1), PRODUCTION, stop.id, 3001, 17);
  assert.equal(stop.diagnosisRawSamples, 960000);
  assert.equal(stop.samples, 960017);
  assert.equal(stop.frames, 3001);
});

test('diagnostic budget counts next packet, records a peak, and drops just the diagnostic suffix', async () => {
  const f = fixture();
  await record(f, { diagnosisAudio: true });
  f.feed(320);
  f.setBuffered(32768 - 656); f.accept();
  f.setBuffered(32768 - 655); f.feed(320);
  f.setBuffered(0); f.feed(320 + 7);
  const stop = f.finish();
  assert.equal(f.rawAttempts(), 1);
  assert.equal(packets(f, PRODUCTION).length, 4);
  assert.equal(stop.diagnosisRawSamples, 320);
  assert.equal(stop.samples, 967);
  assert.equal(stop.bufferedAmountPeak, 32768 - 655);
  assert.equal(f.latest('cancel'), undefined);
});

test('diagnostic send exception with an open socket cannot cancel production or resume the tap', async () => {
  const f = fixture();
  await record(f, { diagnosisAudio: true });
  f.feed(320); f.accept();
  f.failRaw(); f.feed(640);
  const stop = f.finish();
  assert.equal(f.rawAttempts(), 2);
  assert.equal(packets(f, RAW).length, 1);
  assert.equal(packets(f, PRODUCTION).length, 3);
  assert.equal(stop.diagnosisRawSamples, 320);
  assert.equal(stop.samples, 960);
  assert.equal(f.latest('cancel'), undefined);
});

test('revocation during permission and late opt-in do not enable raw mid-capture', async () => {
  let grant;
  const f = fixture({ permission: new Promise(resolve => { grant = resolve; }) });
  f.config({ diagnosisAudio: true }); f.click();
  f.config(); f.config({ diagnosisAudio: true });
  grant(); await f.ready();
  f.feed(320); f.accept(); f.feed(320);
  assert.equal(f.latest('start').diagnosisStage1Source, undefined);
  assert.equal(f.finish().diagnosisRawSamples, 0);
});

test('revocation before acceptance drops queued raw; a new capture resets the diagnostic sequence', async () => {
  const f = fixture();
  await record(f, { diagnosisAudio: true });
  f.feed(320);
  f.config({ diagnosisAudio: false }); f.config({ diagnosisAudio: true });
  f.accept(); f.feed(320);
  const first = f.finish();
  assert.equal(first.diagnosisRawSamples, 0);
  f.receive({ type: 'status', state: 'idle', id: first.id });
  f.click(); await f.ready();
  f.feed(320); f.accept();
  f.config({ diagnosisAudio: false }); f.config({ diagnosisAudio: true });
  f.feed(320);
  const second = f.finish();
  assert.notEqual(first.id, second.id);
  assert.equal(second.diagnosisRawSamples, 320);
  const raw = packets(f, RAW);
  assert.equal(raw.length, 1);
  checkPacket(raw[0], RAW, second.id, 0, 320);
});

test('late opt-in on an already accepted normal capture never sends raw', async () => {
  const f = fixture();
  await record(f);
  f.feed(320); f.accept();
  f.config({ diagnosisAudio: true }); f.feed(320 + 7);
  const stop = f.finish();
  assert.equal(f.rawAttempts(), 0);
  assert.equal(stop.diagnosisRawSamples, 0);
  assert.equal(stop.samples, 647);
  assert.equal(stop.frames, 3);
});

test('Android JS bridge drains pre-accept backlog and sheds raw at the diagnostic byte budget', async () => {
  const f = fixture({ native: true });
  await record(f, { diagnosisAudio: true });
  f.feed(40 * 320);
  assert.equal(packets(f).length, 0);
  f.accept(); f.feed(57);
  const stop = f.finish(), production = packets(f, PRODUCTION), raw = packets(f, RAW);
  assert.equal(production.length, 41);
  assert.equal(stop.samples, 40 * 320 + 57);
  assert(raw.length > 0 && raw.length < 40);
  assert.equal(stop.diagnosisRawSamples, raw.length * 320);
  for (const [i, packet] of raw.entries()) {
    checkPacket(packet, RAW, stop.id, i, 320);
    assert.deepEqual(packet.subarray(16), production[i].subarray(16));
  }
  assert(stop.bufferedAmountPeak > 32 * 1024);
  assert.equal(f.latest('cancel'), undefined);
  assert.equal(f.fromNative.some(m => m.op === 'close'), false);
});

test('Android JS bridge forwards both magics unchanged within its limits, on one connection', async () => {
  const f = fixture({ native: true });
  await record(f, { diagnosisAudio: true });
  f.feed(320); f.accept(); f.feed(13);
  const stop = f.finish();
  assert.deepEqual(kinds(f), ['start', PRODUCTION, RAW, 'stop-request', PRODUCTION, RAW, 'stop']);
  const binary = f.fromNative.filter(m => m.op === 'send' && m.binary);
  const all = f.fromNative.filter(m => m.op === 'send');
  assert(all.every((m, i) => m.id === 1 && m.seq === i + 1));
  assert.deepEqual(binary.map(m => Buffer.from(m.data, 'base64').length), [656, 656, 42, 42]);
  const [p0, p1] = packets(f, PRODUCTION), [r0, r1] = packets(f, RAW);
  assert.deepEqual(r0.subarray(16), p0.subarray(16));
  assert.deepEqual(r1.subarray(16), p1.subarray(16));
  assert.equal(stop.diagnosisRawSamples, 333);
  assert.equal(stop.bufferedAmountPeak, f.fromNative.filter(m => m.op === 'send').slice(0, -1)
    .reduce((n, m) => n + (m.binary ? Buffer.from(m.data, 'base64').length : Buffer.byteLength(m.data)), 0));
});

test('LAN and relay use raw constraints at the default context rate and ignore legacy controls', async () => {
  for (const lan of [true, false]) {
    const f = fixture({ lan, deviceRate: 48000, actual: { channelCount: 1 } });
    await record(f, { quietMode: false, comparisonPreset: 'legacy', processing: 'highpass-fixed', fixedGainDb: 30, diagnosisAudio: true });
    f.feed(1920); f.accept();
    assert.deepEqual(plain(f.constraints[0].audio), { channelCount: { ideal: 1 }, ...requested });
    assert.deepEqual(plain(f.contexts[0]), { latencyHint: 'interactive' });
    const start = f.latest('start');
    assert.equal(start.capturePolicy, 'raw-pcm');
    assert.deepEqual(start.requested, requested);
    assert.deepEqual(start.trackSettings, { channelCount: 1 });
    assert.equal(start.contextSampleRate, 48000); assert.equal(start.sampleRate, 16000);
    for (const field of ['quietMode', 'comparisonPreset', 'processing', 'fixedGainDb']) assert(!(field in start));
    assert.doesNotMatch(f.html, /quietMode|comparisonPreset|fixedGainDb|aecOn|aecOff|modeWaiting/);
    assert.match(f.html, /Your phone captures sound/);
    f.finish(); if (!lan) assert.equal(f.rawAttempts(), 0);
  }
});

test('old desktops and inconsistent policies cannot start or silently select a preset', async () => {
  for (const bad of [{ capturePolicy: undefined, quietMode: true }, { noiseSuppression: true }, { autoGainControl: undefined }, { echoCancellation: true }]) {
    const f = fixture(); f.config(bad); await f.ready();
    assert.match(f.elements.get('state').textContent, /Update your desktop app/);
    assert.equal(f.elements.get('talk').disabled, true);
    assert.equal(f.constraints.length, 0);
  }
});

test('reported effects cancel before transmission and release microphone and context', async () => {
  for (const [effect, value] of [...Object.keys(requested).map(name => [name, true]), ['echoCancellation', 'remote-only'], ['autoGainControl', 'all']]) {
    const f = fixture({ actual: { [effect]: value, deviceId: 'private-id' } }); await record(f);
    const error = f.elements.get('state').textContent;
    assert.ok(error.includes(effect + '=' + JSON.stringify(value)));
    assert.ok(!error.includes('private-id'));
    assert.equal(f.latest('start'), undefined); assert.equal(f.released(), true);
  }
});

test('unsupported AudioContext rates fail before microphone permission', async () => {
  for (const deviceRate of [15999, 48000.5, 384001]) {
    const f = fixture({ deviceRate }); await record(f);
    assert.equal(f.constraints.length, 0); assert.match(f.elements.get('state').textContent, /384 kHz/);
  }
});

test('native-rate tap and 16 kHz production preserve independent sample counts and tails', async t => {
  for (const rate of [16000, 44100, 48000]) {
    const f = fixture({ deviceRate: rate }); await record(f, { diagnosisAudio: true });
    const n = rate / 25 + 43;
    f.feed(rate / 25); f.accept(); f.feed(43);
    const stop = f.finish();
    const expected = Math.round(n * 16000 / rate), rawChunk = rate / 50;
    assert.equal(stop.samples, expected); assert.equal(stop.diagnosisRawSamples, n);
    assert.equal(f.latest('start').contextSampleRate, rate);
    for (const [i, packet] of packets(f, PRODUCTION).entries()) checkPacket(packet, PRODUCTION, stop.id, i + 1, i < 2 ? 320 : expected - 640);
    for (const [i, packet] of packets(f, RAW).entries()) checkPacket(packet, RAW, stop.id, i, i < 2 ? rawChunk : 43);
    assert.equal(kinds(f).at(-1), 'stop');
    assert.equal(stop.frames, 3); assert.equal(packets(f, PRODUCTION).length, 3); assert.equal(packets(f, RAW).length, 3);
    t.diagnostic(`${rate} Hz: input=${n}, raw tail=43, PCM16=${expected}, packets=2x320+${expected - 640}, complete`);
  }
});

test('Android host device metadata wins field by field with UA fallback for invalid values', async () => {
  const f = fixture({ native: true, metadata: { deviceModel: ' 荣耀 90 Pro ', androidVersion: 99, webViewVersion: '141.1234.5678.90' } });
  await record(f); f.feed(1200);
  assert.deepEqual(f.latest('start').diagnosisDevice, { userAgent: UA, model: '荣耀 90 Pro', androidVersion: '15', webViewVersion: '141.1234.5678.90' });
});
