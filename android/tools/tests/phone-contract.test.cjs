// Exercise the shared page's connection lifecycle with Android's fixed local origin.
const assert = require('node:assert/strict'), vm = require('node:vm');
const test = require('node:test');
const {ts, phonePage} = require('./shared-phone-fixture.cjs');
const token = '0123456789abcdef0123456789abcdef';
const lan = 'https://192.168.1.5:8443', usb = 'https://127.0.0.1:43117';

function fixture(origin, online, native = true) {
  const transport = origin && {lanToken:token, lanEndpoint:origin};
  const html = phonePage(token, '', 'zh-CN', transport);
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const ast = ts.createSourceFile('phone-client.js', script, ts.ScriptTarget.ES2022, true);
  const lifecycle = ast.statements.filter(node =>
    ts.isFunctionDeclaration(node) && ['connect', 'disconnect', 'scheduleReconnect'].includes(node.name.text) ||
    ts.isVariableStatement(node) && ['TRANSPORT', 'USB'].includes(node.declarationList.declarations[0].name.getText(ast)) ||
    ts.isExpressionStatement(node) && /^window\.addEventListener\('(online|offline)'/.test(node.getText(ast))
  ).map(node => node.getText(ast)).join('\n');

  const calls = [], events = {}, timers = new Set();
  const window = {addEventListener(name, callback) { events[name] = callback; }};
  if (native) window.QingshuoLanTransport = {createWebSocket(url) {
    calls.push(url);
    return {readyState:0, close() { this.readyState = 3; }};
  }};
  const context = {
    URL, window, location:{href:'https://appassets.androidplatform.net/',protocol:'https:'},
    WebSocket() { throw Error('Chromium fallback must not be used'); },
    navigator:{onLine:online}, blocked:false, fails:0, ws:null, session:null,
    reconnectTimer:null, pingTimer:null, connectTimer:null,
    status(text) { context.state = text; }, L:{connecting:'connecting', offline:'offline', reconnecting:'reconnecting'},
    cancelCapture() { context.session = null; }, render() {},
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    setInterval() { return 1; }, clearInterval() {}
  };
  vm.runInNewContext(lifecycle + '\nconnect();', context);
  return {calls, events, timers, context};
}

test('LAN uses the native bridge, exact endpoint and token, and binary frames', () => {
  const {calls, context} = fixture(lan, true);
  assert.deepEqual(calls, ['wss://192.168.1.5:8443/ws?t=' + token]);
  assert.equal(context.ws.binaryType, 'arraybuffer');
  assert.equal(typeof context.ws.onmessage, 'function');
});

test('offline USB connects and reconnects, then keeps recording across network changes', () => {
  const {calls, events, timers, context} = fixture(usb, false);
  const url = 'wss://127.0.0.1:43117/ws?t=' + token;
  assert.deepEqual(calls, [url]);
  context.ws.onclose({reason:''});
  assert.equal(context.state, 'reconnecting');
  assert.ok(timers.has(context.reconnectTimer));
  context.reconnectTimer();
  assert.deepEqual(calls, [url, url]);
  const socket = context.ws;
  socket.readyState = 1;
  socket.onopen();
  const recording = context.session = {phase:'recording', socket};
  for (const event of ['online', 'offline']) {
    context.navigator.onLine = event === 'online';
    events[event]();
    assert.equal(context.session, recording);
    assert.equal(context.ws, socket);
    assert.equal(socket.readyState, 1);
  }
  assert.equal(calls.length, 2);
});

test('LAN still blocks offline connections, cancels recording and resumes online', () => {
  const {calls, events, timers, context} = fixture(lan, false);
  assert.equal(context.state, 'offline');
  assert.equal(calls.length, 0);
  context.navigator.onLine = true;
  events.online();
  assert.equal(calls.length, 1);
  context.session = {phase:'recording', socket:context.ws};
  context.navigator.onLine = false;
  events.offline();
  assert.equal(context.session, null);
  assert.equal(context.ws, null);
  assert.equal(context.state, 'offline');
  context.navigator.onLine = true;
  events.online();
  context.navigator.onLine = false;
  context.ws.onclose({reason:''});
  assert.equal(context.state, 'offline');
  assert.equal(timers.size, 0);
});

test('offline exception requires both the native bridge and exact loopback host', () => {
  for (const [origin, native] of [[usb, false], [null, true], ['https://127.0.0.2:43117', true], ['https://localhost:43117', true]]) {
    const {calls, context} = fixture(origin, false, native);
    assert.equal(context.state, 'offline');
    assert.equal(calls.length, 0);
  }
});
