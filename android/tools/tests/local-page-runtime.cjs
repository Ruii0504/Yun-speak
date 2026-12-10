const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const work = path.join(root, 'build/local-page-checks');
const desktop = path.join(root, '../desktop/node_modules');
fs.mkdirSync(work, {recursive:true});
if (process.argv[2] === 'generate') {
  const {phonePage} = require('./shared-phone-fixture.cjs');
  const html = phonePage(null, '', 'zh-CN', {lanToken:'a'.repeat(32),lanEndpoint:'https://192.168.20.42:9443'});
  fs.writeFileSync(path.join(work, 'phone.html'), html);
  console.log('Generated fixture from current shared phonePage; desktop/relay read only.');
  process.exit(0);
}
(async () => {
  const WS = require(path.join(desktop, 'ws'));
  const evidence = path.resolve(process.argv[2]);
  const fixture = JSON.parse(fs.readFileSync(path.join(work, 'response.json'), 'utf8'));
  const profile = fs.mkdtempSync(path.join(work, 'edge-profile-'));
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const browserLog = fs.openSync(path.join(profile, 'browser.log'), 'a');
  const child = spawn(edge, ['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'], {
    windowsHide:true, stdio:['ignore',browserLog,browserLog],env:{...process.env,TEMP:path.join(root,'.toolchain/tmp'),TMP:path.join(root,'.toolchain/tmp')}
  });
  let spawnError; child.on('error', e=>spawnError=e);
  let ws; const results = {engine:'Headless Microsoft Edge Chromium, NOT Android WebView',requests:[],nativeMessages:[],exceptions:[]};
  const wait = ms=>new Promise(r=>setTimeout(r,ms));
  const until = async (predicate, name, timeout=15000) => { const end=Date.now()+timeout; while(Date.now()<end){if(spawnError)throw spawnError;const v=predicate();if(v)return v;await wait(100);}throw Error('Timeout: '+name); };
  let next=0; const pending=new Map();
  const send=(method, params={}, sessionId) => new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
  let session;
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    await until(()=>fs.existsSync(portFile),'Edge DevTools startup');
    const [port,endpoint]=fs.readFileSync(portFile,'utf8').trim().split(/\r?\n/);
    ws=new WS('ws://127.0.0.1:'+port+endpoint);
    await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject)});
    ws.on('message', async raw=>{
      const m=JSON.parse(raw);
      if(m.id){const p=pending.get(m.id);if(!p)return;pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);return;}
      if(m.method==='Runtime.bindingCalled')results.nativeMessages.push(JSON.parse(m.params.payload));
      if(m.method==='Runtime.exceptionThrown')results.exceptions.push(m.params.exceptionDetails.text);
      if(m.method==='Fetch.requestPaused'){
        const {requestId,request,resourceType}=m.params;
        const allowed=request.url==='https://appassets.androidplatform.net/' && request.method==='GET' && resourceType==='Document';
        results.requests.push({url:request.url,method:request.method,resourceType,allowed});
        try {await send('Fetch.fulfillRequest',{requestId,responseCode:allowed?fixture.status:403,responseHeaders:allowed?Object.entries(fixture.headers).map(([name,value])=>({name,value})):[],body:allowed?fixture.bodyBase64:''},session)} catch(e){results.exceptions.push(e.message)}
      }
    });
    const target=await send('Target.createTarget',{url:'about:blank'});
    session=(await send('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
    await send('Page.enable',{},session); await send('Runtime.enable',{},session);
    await send('Runtime.addBinding',{name:'__nativeProbe'},session);
    await send('Page.addScriptToEvaluateOnNewDocument',{source:"window.QingshuoNative={onmessage:null,postMessage:raw=>window.__nativeProbe(raw)};"},session);
    await send('Fetch.enable',{patterns:[{urlPattern:'*'}]},session);
    const nav=await send('Page.navigate',{url:'https://appassets.androidplatform.net/'},session);
    assert(!nav.errorText,nav.errorText);
    await until(()=>results.nativeMessages.some(m=>m.op==='open'),'shared page native socket open');
    const evaluate=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true},session)).result.value;
    results.document=await evaluate('({href:location.href,origin:location.origin,secure:isSecureContext,title:document.title,ready:document.readyState,bridge:typeof window.QingshuoLanTransport.createWebSocket,microphoneApi:typeof navigator.mediaDevices?.getUserMedia,body:document.body.innerText.slice(0,500)})');
    assert.equal(results.document.href,'https://appassets.androidplatform.net/');
    assert.equal(results.document.origin,'https://appassets.androidplatform.net');
    assert.equal(results.document.secure,true);
    assert.equal(results.document.bridge,'function');
    assert.equal(results.document.microphoneApi,'function');
    assert(results.document.body.includes('轻说'));
    const open=results.nativeMessages.find(m=>m.op==='open');
    assert.equal(open.url,'wss://192.168.20.42:9443/ws?t='+'a'.repeat(32));
    results.externalFetchBlocked=await evaluate("fetch('https://example.invalid/blocked').then(()=>false,()=>true)");
    assert.equal(results.externalFetchBlocked,true);
    assert.equal(results.exceptions.length,0,JSON.stringify(results.exceptions));
    const shot=await send('Page.captureScreenshot',{format:'png'},session);
    fs.writeFileSync(path.join(evidence,'edge-local-page-NOT-ANDROID.png'),Buffer.from(shot.data,'base64'));
    console.log('PASS actual Edge Chromium render of production local HTTPS response: secure origin, UTF8 phone UI, injected bridge, shared connect emits native WSS open with exact token; CSP blocks external fetch. NOT an Android/WebView/microphone/LAN test.');
    results.passed=true;
  } finally {
    fs.writeFileSync(path.join(evidence,'edge-local-page-NOT-ANDROID.json'),JSON.stringify(results,null,2));
    if(ws?.readyState===WS.OPEN){try{await send('Browser.close')}catch{}}
    ws?.close();
    if(child.exitCode===null) await Promise.race([new Promise(r=>child.once('exit',r)),wait(3000)]);
    if(child.exitCode===null)child.kill();
    fs.closeSync(browserLog);
  }
})().catch(e=>{console.error(e);process.exitCode=1});
