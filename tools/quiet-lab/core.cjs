'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const desktop = path.resolve(__dirname, '../../desktop');
const fromDesktop = createRequire(path.join(desktop, 'package.json'));
const testRoot = path.resolve(__dirname, '../../../test');
const dataRoot = path.join(testRoot, 'quiet-lab');
const MAX_SAMPLES = 16000 * 120;
function wav(pcm) {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40);
  pcm.forEach((v, i) => b.writeInt16LE(v, 44 + i * 2)); return b;
}
function readWav(b) {
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE' || b.readUInt32LE(4) + 8 !== b.length || b.toString('ascii', 12, 16) !== 'fmt ' || b.readUInt32LE(16) !== 16 || b.readUInt16LE(20) !== 1 || b.readUInt16LE(22) !== 1 || b.readUInt32LE(24) !== 16000 || b.readUInt32LE(28) !== 32000 || b.readUInt16LE(32) !== 2 || b.readUInt16LE(34) !== 16 || b.toString('ascii', 36, 40) !== 'data' || b.readUInt32LE(40) !== b.length - 44 || (b.length - 44) % 2) throw Error('录音 WAV 格式或完整性不符');
  return Int16Array.from({ length: (b.length - 44) / 2 }, (_, i) => b.readInt16LE(44 + i * 2));
}
function normalize(s) { return Array.from(s.normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, '')); }
function score(reference, text) {
  const a = normalize(reference), b = normalize(text);
  if (!a.length) return null;
  const rows = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = 0; i <= a.length; i++) rows[i][0] = i;
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  let i = a.length, j = b.length, substitutions = 0, deletions = 0, insertions = 0; const deleted = [];
  while (i || j) {
    if (i && j && a[i - 1] === b[j - 1] && rows[i][j] === rows[i - 1][j - 1]) { i--; j--; }
    else if (i && j && rows[i][j] === rows[i - 1][j - 1] + 1) { substitutions++; i--; j--; }
    else if (i && rows[i][j] === rows[i - 1][j] + 1) { deleted.push(--i); deletions++; }
    else { j--; insertions++; }
  }
  deleted.reverse(); const spans = [];
  for (const p of deleted) { const last = spans.at(-1); if (last && last.end === p) last.end++; else spans.push({ start: p, end: p + 1 }); }
  return { referenceChars: a.length, edits: rows[a.length][b.length], cer: rows[a.length][b.length] / a.length, substitutions, deletions, insertions, deletionRate: deletions / a.length, deletionSpans: spans, prefixDeleted: spans[0]?.start === 0 ? spans[0].end : 0, suffixDeleted: spans.at(-1)?.end === a.length ? a.length - spans.at(-1).start : 0, manualReview: '请回听核对数字、否定、整句遗漏及首尾，编辑对齐不能单独证明声学丢帧' };
}
function sessionDir(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw Error('无效评测编号');
  return path.join(dataRoot, id);
}
function loadSession(id) { return JSON.parse(fs.readFileSync(path.join(sessionDir(id), 'manifest.json'), 'utf8')); }
function atomicJson(file, value) {
  const temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(value, null, 2)); fs.renameSync(temp, file);
}
function createSession() {
  const id = crypto.randomBytes(16).toString('hex'); fs.mkdirSync(sessionDir(id), { recursive: true });
  const m = { id, createdAt: new Date().toISOString(), samples: [], policy: '参考答案只用于本地评分；每段原始 PCM 独立生成 raw/gain；不裁剪、不分段、不润色。holdout 在明确确认前不参与评测。' };
  atomicJson(path.join(sessionDir(id), 'manifest.json'), m); return m;
}
function validateCapture(meta, pcm) {
  if (!meta || meta.contextSampleRate !== 16000 || meta.samples !== pcm.length || !Number.isInteger(meta.frames) || meta.frames < 1 || !meta.tailFlushed || !meta.ordered || pcm.length < 1 || pcm.length > MAX_SAMPLES) throw Error('样本数、实际采样率、帧序或排尾检查未通过');
  if (!['headphones', 'speaker'].includes(meta.environment) || !['normal', 'low', 'whisper', 'noise', 'silence'].includes(meta.phonation) || !['development', 'holdout'].includes(meta.split) || ![1, 2, 3].includes(meta.repeat)) throw Error('请填写环境、发声、用途及重新发声序号');
  if (typeof meta.requested?.echoCancellation !== 'boolean' || meta.requested.noiseSuppression !== false || meta.requested.autoGainControl !== false || !meta.actual || typeof meta.firstFrameMs !== 'number' || typeof meta.streamReadyMs !== 'number' || typeof meta.holdMs !== 'number' || typeof meta.releaseToFlushMs !== 'number') throw Error('采集诊断信息不完整');
  if (typeof meta.reference !== 'string' || meta.reference.length > 4000 || typeof meta.notes !== 'string' || meta.notes.length > 1000) throw Error('本地原文或备注过长');
}
function saveCapture(id, meta, buffer) {
  const m = loadSession(id); if (m.samples.length >= 100) throw Error('单组评测最多100段');
  if (!Buffer.isBuffer(buffer) || buffer.length % 2) throw Error('PCM16 数据不完整');
  const pcm = Int16Array.from({ length: buffer.length / 2 }, (_, i) => buffer.readInt16LE(i * 2)); validateCapture(meta, pcm);
  const sampleId = crypto.randomBytes(12).toString('hex'); const audio = wav(pcm);
  const saved = { ...meta, id: sampleId, capturedAt: new Date().toISOString(), sampleRate: 16000, audioMs: pcm.length / 16, source: 'browser-live-microphone', syntheticDevice: /fake|synthetic/i.test(meta.microphoneLabel || ''), sha256: crypto.createHash('sha256').update(audio).digest('hex'), integrityReview: Math.abs(meta.holdMs - pcm.length / 16 - meta.streamReadyMs) > 750 ? '采集耗时与PCM时长存在差异，请人工核查首尾；不能据此推断音频一定丢失' : '计数及排尾一致；真实首尾仍需回听', manualReview: 'pending' };
  fs.writeFileSync(path.join(sessionDir(id), sampleId + '.wav'), audio, { flag: 'wx' });
  m.samples.push(saved); atomicJson(path.join(sessionDir(id), 'manifest.json'), m); return saved;
}
function plan(m, includeHoldout = false) {
  const samples = m.samples.filter(s => includeHoldout || s.split !== 'holdout');
  return { samples: samples.length, calls: samples.length * 2, audioMinutes: samples.reduce((n, s) => n + s.audioMs * 2, 0) / 60000, holdoutExcluded: !includeHoldout, skippedHoldout: includeHoldout ? 0 : m.samples.length - samples.length, modes: ['raw', 'gain'], cost: '记录实际 usage 与音频时长；未填写服务单价及核对账单前不估算人民币', source: '每格需要重新发声；重复推理不等于独立样本' };
}
let production;
async function productionApi() {
  if (!production) production = (async () => {
    const result = await fromDesktop('esbuild').build({ stdin: { contents: 'export { enhanceQuietAudio, AudioLevelMeter } from "./src/main/quiet-audio"; export { requestStepFunAsr } from "./src/main/stepfun-asr";', resolveDir: desktop, sourcefile: 'quiet-lab.ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
    return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
  })();
  return production;
}
function settings() {
  const s = JSON.parse(fs.readFileSync(path.resolve(desktop, '../.qingshuo-data/qingshuo.json'), 'utf8')).settings;
  const u = new URL(s.asrBaseUrl);
  if (u.protocol !== 'https:' || u.hostname !== 'api.stepfun.com' || u.pathname.replace(/\/$/, '') !== '/v1/audio/asr/sse' || u.search || u.hash || u.username || u.password || !s.asrApiKey || !s.asrModel) throw Error('请先在轻说配置正式 StepFun HTTPS SSE 服务与模型');
  return { url: u.href, apiKey: s.asrApiKey, model: s.asrModel, language: s.language };
}
function summary(report) {
  return ['raw', 'gain'].flatMap(mode => ['development', 'holdout'].map(split => {
    const all = report.results.filter(r => r.mode === mode && r.split === split);
    const rows = all.filter(r => r.ok), speech = rows.filter(r => !r.control), scored = speech.filter(r => r.score), n = scored.reduce((n, r) => n + r.score.referenceChars, 0);
    return { mode, split, requests: all.length, failures: all.length - rows.length, speechResults: speech.length, emptyResults: speech.filter(r => r.empty).length, emptyRate: speech.length ? speech.filter(r => r.empty).length / speech.length : null, scoredResults: scored.length, cer: n ? scored.reduce((n, r) => n + r.score.edits, 0) / n : null, deletionRate: n ? scored.reduce((n, r) => n + r.score.deletions, 0) / n : null, noiseFalsePositives: rows.filter(r => r.control && !r.empty).length, noiseResults: rows.filter(r => r.control).length };
  }));
}
function groupedSummary(report) {
  const groups = new Map();
  for (const row of report.results) {
    const key = [row.split,row.environment,row.phonation,row.requestedAec,row.actualAec ?? 'unknown',row.mode].join('/');
    const g=groups.get(key)||{ key, split:row.split, environment:row.environment, phonation:row.phonation, requestedAec:row.requestedAec, actualAec:row.actualAec ?? 'unknown', mode:row.mode, requests:0, failures:0, speechResults:0, emptyResults:0, noiseResults:0, noiseFalsePositives:0, referenceChars:0, edits:0, substitutions:0, deletions:0, insertions:0, elapsedMs:[] };
    g.requests++; if(!row.ok)g.failures++;else{g.elapsedMs.push(row.elapsedMs);if(row.control){g.noiseResults++;if(!row.empty)g.noiseFalsePositives++;}else{g.speechResults++;if(row.empty)g.emptyResults++;if(row.score){g.referenceChars+=row.score.referenceChars;for(const k of ['edits','substitutions','deletions','insertions'])g[k]+=row.score[k];}}}groups.set(key,g);
  }
  return [...groups.values()].map(g=>{const times=g.elapsedMs.sort((a,b)=>a-b);return {...g,cer:g.referenceChars?g.edits/g.referenceChars:null,deletionRate:g.referenceChars?g.deletions/g.referenceChars:null,latencyMedianMs:times.length?times[Math.floor((times.length-1)*.5)]:null,latencyP95Ms:times.length?times[Math.ceil(times.length*.95)-1]:null}});
}
function readableReport(report, manifest) {
  const pct = n => n == null ? '未评分' : (n * 100).toFixed(2) + '%';
  const lines = ['# 轻说气声对照结果', '', '时间：' + (report.finishedAt || report.startedAt), '', (report.testTransport ? '本报告使用合成音频与ASR测试桩，不能作为真实气声准确率。' : '本报告为逐段云端ASR结果；不包含产品润色或落字验收。'), '', '状态：' + report.state + '；模型：' + report.model + '；调用：' + report.calls + '；提交音频：' + report.submittedAudioMinutes.toFixed(3) + ' 分钟。', '', 'ASR 原始文本独立评分，无润色；参考答案与备注仅本地使用。硬件实际 AEC 未回报时记为未知。', '', '|版本|用途|空结果 / 语音结果|严格 CER|删除率|噪声误识别 / 噪声结果|请求失败|', '|---|---|---|---|---|---|---|'];
  for (const s of report.summary || []) lines.push('|' + [s.mode,s.split,s.emptyResults+'/'+s.speechResults,pct(s.cer),pct(s.deletionRate),s.noiseFalsePositives+'/'+s.noiseResults,s.failures].join('|') + '|');
  lines.push('', '开发集与保留集分别统计，整体均值不能代替按发声与环境逐项核查。数字格式差异仍计入严格CER；语义对错需人工回听。字符对齐的删除片段不能单独证明声学丢帧或整句遗漏。', '');
  lines.push('## 按环境、发声和实际 AEC 分组', '', '|用途/环境/发声|AEC请求/实际|版本|CER|删除率|空/语音|噪声误识别/噪声|失败|ASR等待中位/P95(ms)|', '|---|---|---|---|---|---|---|---|---|');
  for(const g of report.groupedSummary || [])lines.push('|'+[g.split+'/'+g.environment+'/'+g.phonation,g.requestedAec+'/'+g.actualAec,g.mode,pct(g.cer),pct(g.deletionRate),g.emptyResults+'/'+g.speechResults,g.noiseFalsePositives+'/'+g.noiseResults,g.failures,g.latencyMedianMs+'/'+g.latencyP95Ms].join('|')+'|');
  lines.push('', '使用小样本P95时应同时查看每条耗时；不是总体服务延迟结论。', '');
  for (const r of report.results) {
    const sample=manifest.samples.find(s=>s.id===r.sampleId);
    lines.push('## '+r.sampleId+' / '+r.mode, '', r.environment+' / '+r.phonation+' / AEC请求 '+r.requestedAec+' / 实际 '+(r.actualAec ?? '未知')+' / '+(r.audioMs/1000).toFixed(2)+'秒 / '+r.elapsedMs+'ms', '', '人工听校原文：', '', '> '+(sample.reference || '（未填写，或噪声控制）').replace(/\n/g,'\n> '), '', 'ASR原始结果：', '', '> '+(r.ok ? r.text || '（空结果）' : r.error).replace(/\n/g,'\n> '), '', r.score ? 'CER '+pct(r.score.cer)+'；替换 '+r.score.substitutions+'；删除 '+r.score.deletions+'；插入 '+r.score.insertions : '未计CER。', '', '人工复核：数字 / 否定 / 整句遗漏 / 首尾完整性：待确认。', '');
  }
  lines.push('实际费用需对照服务账单；取消和失败的已发送调用可能计费。逐段评测不包含产品润色或落字等待时间。本次没有自动修改产品参数。', '');
  return lines.join('\n');
}
async function evaluate(id, options, signal, requestOverride) {
  const m = loadSession(id), p = plan(m, options.includeHoldout === true);
  if (options.audioUpload !== true || !Number.isInteger(options.maxCalls) || options.maxCalls < p.calls || options.maxCalls > 200 || !Number.isFinite(options.maxAudioMinutes) || options.maxAudioMinutes < p.audioMinutes || !p.calls) throw Error('调用前需明确授权音频上传并确认次数/时长上限');
  const api = await productionApi(), s = requestOverride ? { model: 'offline-stub', language: 'auto' } : settings();
  const report = { id, runId: crypto.randomBytes(8).toString('hex'), startedAt: new Date().toISOString(), model: s.model, language: s.language, plan: p, testTransport: !!requestOverride, referencePolicy: '仅本地评分，不向服务发送reference、notes、文字润色或热词。', results: [], calls: 0, submittedAudioMinutes: 0, state: 'running', settings: { enableItn: true, perCallTimeoutMs: 30000, maxCalls: options.maxCalls, maxAudioMinutes: options.maxAudioMinutes, automaticRetry: false }, acceptance: '本工具仅验收逐段ASR，不测产品润色/粘贴时延。不存在自动选最长文本或自动参数胜者。' };
  const dest = path.join(sessionDir(id), 'run-' + report.runId + '.json'); const save = () => { report.summary = summary(report); report.groupedSummary = groupedSummary(report); report.usageTotals = report.results.reduce((n,r)=>({inputTokens:n.inputTokens+(r.usage?.inputTokens||0),outputTokens:n.outputTokens+(r.usage?.outputTokens||0),totalTokens:n.totalTokens+(r.usage?.totalTokens||0)}),{inputTokens:0,outputTokens:0,totalTokens:0}); atomicJson(dest, report); fs.writeFileSync(dest.replace(/\.json$/, '.md'), readableReport(report, m)); };
  save();
  try {
    for (const sample of m.samples.filter(s => options.includeHoldout === true || s.split !== 'holdout')) {
      if (!/^[a-f0-9]{24}$/.test(sample.id)) throw Error('无效样本编号');
      const audio = fs.readFileSync(path.join(sessionDir(id), sample.id + '.wav'));
      if (crypto.createHash('sha256').update(audio).digest('hex') !== sample.sha256) throw Error('原始录音校验不符');
      const original = readWav(audio); if (original.length !== sample.samples) throw Error('原始样本数不符');
      for (const mode of ['raw', 'gain']) {
        signal.throwIfAborted();
        const processed = api.enhanceQuietAudio([original], mode), payload = wav(processed.frames[0]);
        if (processed.frames[0].length !== original.length || report.calls >= options.maxCalls || report.submittedAudioMinutes + sample.audioMs / 60000 > options.maxAudioMinutes + 1e-8) throw Error('调用预算或样本完整性检查失败');
        const row = { sampleId: sample.id, mode, split: sample.split, environment: sample.environment, phonation: sample.phonation, requestedAec: sample.requested.echoCancellation, actualAec: sample.actual.echoCancellation, samples: original.length, audioMs: sample.audioMs, control: ['noise', 'silence'].includes(sample.phonation), gainDb: processed.gainDb };
        const started = Date.now(); report.calls++; report.submittedAudioMinutes += sample.audioMs / 60000;
        const combined = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
        try {
          // Deliberate allow-list: never spread sample/manifest, which contain the local answer.
          const text = await (requestOverride || api.requestStepFunAsr)({ url: s.url, apiKey: s.apiKey, model: s.model, language: s.language, wav: payload, signal: combined, onDiagnostic: usage => { row.usage = usage; } });
          Object.assign(row, { ok: true, text, empty: !/[\p{L}\p{N}]/u.test(text), score: row.control ? null : score(sample.reference, text) });
        } catch (e) { Object.assign(row, { ok: false, cancelled: signal.aborted, error: signal.aborted ? '用户取消；已发出的请求可能计费' : e.name === 'TimeoutError' ? '请求超时' : '识别请求失败，请检查服务；原始录音保留' }); }
        row.elapsedMs = Date.now() - started; report.results.push(row); save();
        if (signal.aborted) signal.throwIfAborted();
      }
    }
    report.state = 'complete';
  } catch (e) { report.state = signal.aborted ? 'cancelled' : 'failed'; report.error = signal.aborted ? '用户取消' : e.message; }
  report.finishedAt = new Date().toISOString(); save(); return report;
}
module.exports = { desktop, fromDesktop, dataRoot, testRoot, MAX_SAMPLES, wav, readWav, score, sessionDir, loadSession, createSession, saveCapture, validateCapture, plan, evaluate, productionApi };
