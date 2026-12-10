'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('./core.cjs');
const token = crypto.randomBytes(24).toString('hex');
let origin, job;
const captureWorklet = fs.readFileSync(path.join(core.desktop, 'src/preload/recorder.ts'), 'utf8').match(/export const WORKLET = `([\s\S]*?)`;/)?.[1];
if (!captureWorklet) throw Error('无法载入产品实际 AudioWorklet');
function json(res, code, body) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); }
async function body(req) {
  const buffers = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 6 * 1024 * 1024) throw Error('单次录音超过120秒上限'); buffers.push(chunk); }
  return JSON.parse(Buffer.concat(buffers).toString('utf8'));
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== new URL(origin).host) return json(res, 403, { error: '仅允许本机访问' });
    const u = new URL(req.url, origin);
    if (u.pathname === '/' && u.searchParams.get('token') === token) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': `qingshuo_lab=${token}; HttpOnly; SameSite=Strict; Path=/`, 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; worker-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'", 'permissions-policy': 'microphone=(self), camera=()' });
      return res.end(fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8').replaceAll('__TOKEN__', token));
    }
    if (!(req.headers.cookie || '').split(';').some(c => c.trim() === 'qingshuo_lab=' + token)) return json(res, 403, { error: '请使用启动时给出的本机评测链接' });
    if (req.method === 'GET' && ['/client.js', '/worklet.js', '/logo.svg'].includes(u.pathname)) {
      const content = u.pathname === '/worklet.js' ? captureWorklet : fs.readFileSync(u.pathname === '/logo.svg' ? path.join(core.desktop, 'src/renderer/src/assets/logo.svg') : path.join(__dirname, 'client.js'));
      res.writeHead(200, { 'content-type': u.pathname.endsWith('.svg') ? 'image/svg+xml' : 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }); return res.end(content);
    }
    if (req.headers['x-qingshuo-lab'] !== token || (req.headers.origin && req.headers.origin !== origin) || (req.method !== 'GET' && req.headers.origin !== origin)) return json(res, 403, { error: '评测会话校验失败' });
    if (req.method === 'GET' && u.pathname === '/api/job') return json(res, 200, job ? { id: job.id, state: job.state, report: job.report } : { state: 'idle' });
    if (req.method === 'GET' && u.pathname === '/api/session') { const m = core.loadSession(u.searchParams.get('id')); return json(res, 200, { manifest: m, plan: core.plan(m, u.searchParams.get('holdout') === 'true') }); }
    if (req.method !== 'POST') return json(res, 404, { error: '页面不存在' });
    const value = await body(req);
    if (u.pathname === '/api/cancel') { job?.controller.abort(new DOMException('用户取消', 'AbortError')); return json(res, 200, { ok: true }); }
    if (job?.state === 'running') return json(res, 409, { error: '请先取消或等待当前评测结束' });
    if (u.pathname === '/api/new') return json(res, 200, core.createSession());
    if (u.pathname === '/api/capture') {
      if (typeof value.pcm !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.pcm)) throw Error('无效PCM编码');
      return json(res, 200, core.saveCapture(value.id, value.meta, Buffer.from(value.pcm, 'base64')));
    }
    if (u.pathname === '/api/run') {
      core.loadSession(value.id); const controller = new AbortController();
      job = { id: value.id, state: 'running', controller };
      void core.evaluate(value.id, value, controller.signal).then(report => { job.report = report; job.state = report.state; }).catch(() => { job.state = 'failed'; job.report = { error: '评测未启动：请检查调用上限、录音和桌面StepFun配置。密钥不会返回页面。' }; });
      return json(res, 202, { state: 'running' });
    }
    return json(res, 404, { error: '页面不存在' });
  } catch (e) { return json(res, 400, { error: /^ENOENT/.test(e.message) ? '找不到评测，请新建或检查编号' : e.message }); }
});
server.listen(Number(process.env.QINGSHUO_LAB_PORT || 0), '127.0.0.1', () => {
  origin = 'http://127.0.0.1:' + server.address().port;
  console.log('轻说气声对照评测：' + origin + '/?token=' + token);
  console.log('仅按住时采集；关闭本工具不会清除你主动保存的本地评测。结果：' + core.dataRoot);
  console.log('录音保存不上传。云识别需在页面单独确认；参考答案仅用于本地评分。Ctrl+C 退出。');
});
function close() { job?.controller.abort(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000).unref(); }
process.on('SIGINT', close); process.on('SIGTERM', close);
