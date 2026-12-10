// Exercise the current shared page's real connect() with Android's fixed local origin.
const assert = require('node:assert/strict'), vm = require('node:vm');
const {ts, phonePage} = require('./shared-phone-fixture.cjs');
const token = '0123456789abcdef0123456789abcdef', origin = 'https://192.168.1.5:8443';
const html = phonePage(null, '', 'zh-CN', {lanToken:token, lanEndpoint:origin});
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
new vm.Script(script);
const ast = ts.createSourceFile('phone-client.js', script, ts.ScriptTarget.ES2022, true);
const connect = ast.statements.find(x => ts.isFunctionDeclaration(x) && x.name.text === 'connect').getText(ast);
const calls = [], socket = {readyState:0, close(){}};
const context = { URL, LAN:true, TRANSPORT:{lanToken:token,lanEndpoint:origin}, location:{href:'https://appassets.androidplatform.net/',protocol:'https:'},
  window:{QingshuoLanTransport:{createWebSocket(url){calls.push(url);return socket;}}}, WebSocket(){throw Error('Chromium fallback must not be used');},
  navigator:{onLine:true}, blocked:false, disconnect(){}, status(){}, L:{connecting:'connecting'}, setTimeout(){return 1;},clearTimeout(){},setInterval(){return 2;},clearInterval(){} };
vm.runInNewContext(connect + '\nconnect();', context);
assert.equal(calls[0], origin.replace('https:', 'wss:') + '/ws?t=' + token);
assert.equal(socket.binaryType, 'arraybuffer'); assert.equal(typeof socket.onmessage, 'function');
console.log('PASS current shared phonePage connect() chooses native bridge, actual LAN endpoint, exact token and binaryType.');
