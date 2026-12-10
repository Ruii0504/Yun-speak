'use strict';
const $ = id => document.getElementById(id);
const token = document.querySelector('meta[name="qingshuo-token"]').content;
let manifest, active, pendingPress, pending, busy = false, previewUrl, pollTimer;
async function api(route, value) {
  const response = await fetch(route, { method: value === undefined ? 'GET' : 'POST', headers: { 'x-qingshuo-lab': token, ...(value === undefined ? {} : { 'content-type': 'application/json' }) }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) });
  const body = await response.json(); if (!response.ok) throw Error(body.error || '本地评测请求失败'); return body;
}
function state(message) { $('state').textContent = message; }
function refresh() {
  const recording = !!(active || pendingPress);
  $('talk').disabled = !manifest || busy || !!pending;
  $('talk').classList.toggle('active', recording);
  $('talk').textContent = recording ? '松手结束本段' : '按住说话，松手结束';
  $('cancelCapture').disabled = !recording;
  $('save').disabled = !pending || busy; $('discard').disabled = !pending || busy;
  for (const id of ['device', 'environment', 'phonation', 'aec', 'repeat', 'split', 'new', 'load', 'session', 'holdout']) $(id).disabled = recording || busy || !!pending;
  $('run').disabled = !manifest || !manifest.samples.length || recording || !!pending || busy || !$('upload').checked;
  $('cancelRun').disabled = !busy;
}
function element(tag, text) { const e = document.createElement(tag); e.textContent = text; return e; }
function showSamples() {
  $('captures').replaceChildren();
  const table = document.createElement('table'), head = document.createElement('tr');
  for (const t of ['样本', '环境 / 发声 / 遍数', 'AEC 请求 → 实际', '时长 / 样本数', '用途 / 原文']) head.append(element('th', t));
  table.append(head);
  for (const s of manifest.samples) {
    const tr = document.createElement('tr');
    for (const t of [s.id.slice(0, 8), s.environment + ' / ' + s.phonation + ' / ' + s.repeat, String(s.requested.echoCancellation) + ' → ' + (s.actual.echoCancellation ?? '未知'), (s.audioMs / 1000).toFixed(2) + 's / ' + s.samples, s.split + ' / ' + (s.reference || '无原文，不计CER')]) tr.append(element('td', t));
    table.append(tr);
  }
  $('captures').append(table);
}
async function reload(id = manifest?.id) {
  const value = await api('/api/session?id=' + id + '&holdout=' + $('holdout').checked); manifest = value.manifest;
  $('session').value = manifest.id; $('group').textContent = '本组：' + manifest.id + ' · 本地目录 test/quiet-lab/' + manifest.id;
  $('plan').textContent = '本次 ' + value.plan.samples + ' 段 × raw/gain = 最多 ' + value.plan.calls + ' 次调用，提交音频 ' + value.plan.audioMinutes.toFixed(2) + ' 分钟；排除保留集 ' + value.plan.skippedHoldout + ' 段。原文与备注仅本地评分。';
  showSamples(); refresh();
}
function clearPreview() { if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl = null; $('preview').pause(); $('preview').removeAttribute('src'); $('preview').hidden = true; }
function captureMeta() {
  return { environment: $('environment').value, phonation: $('phonation').value, repeat: Number($('repeat').value), split: $('split').value, requested: { echoCancellation: $('aec').value === 'true', noiseSuppression: false, autoGainControl: false }, notes: $('notes').value, reference: $('reference').value };
}
function actualSettings(track) {
  const raw = track.getSettings(), result = {};
  for (const key of ['sampleRate', 'channelCount', 'echoCancellation', 'noiseSuppression', 'autoGainControl', 'latency']) if (raw[key] !== undefined) result[key] = raw[key];
  return result;
}
function releaseResources(s) {
  clearTimeout(s.flushTimer); clearTimeout(s.maxTimer);
  s.stream?.getTracks().forEach(track => track.stop());
  try { s.node?.disconnect(); s.source?.disconnect(); s.sink?.disconnect(); } catch {}
  if (s.ctx) void s.ctx.close().catch(() => {});
}
function cancelCapture(message = '本段已取消，未保存、未上传。') {
  if (pendingPress) { pendingPress.cancelled = true; pendingPress = null; }
  const s = active; active = null; if (s) releaseResources(s);
  state(message); refresh();
}
async function begin() {
  if (!manifest || active || pendingPress || pending || busy) return;
  const press = { cancelled: false, at: performance.now() }; pendingPress = press; const meta = captureMeta(); refresh(); state('等待麦克风与首帧，请持续按住…');
  let s;
  try {
    if (!navigator.mediaDevices || !window.AudioWorkletNode) throw Error('请使用支持 AudioWorklet 的新版 Chrome / Edge。');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, ...meta.requested, ...($('device').value ? { deviceId: { exact: $('device').value } } : {}) } });
    if (press.cancelled || pendingPress !== press) { stream.getTracks().forEach(t => t.stop()); return; }
    s = { stream, meta, press, frames: [], samples: 0, sequence: 0, firstFrameMs: null, stopped: false };
    active = s; meta.actual = actualSettings(stream.getAudioTracks()[0]);
    s.ctx = new AudioContext({ sampleRate: 16000 });
    if (s.ctx.sampleRate !== 16000) throw Error('浏览器实际采样率不是16kHz，本段不保存。');
    meta.contextSampleRate = s.ctx.sampleRate; meta.streamReadyMs = performance.now() - press.at;
    await s.ctx.audioWorklet.addModule('/worklet.js');
    if (active !== s || press.cancelled) return;
    s.source = s.ctx.createMediaStreamSource(stream); s.node = new AudioWorkletNode(s.ctx, 'pcm-collector'); s.sink = s.ctx.createGain(); s.sink.gain.value = 0;
    s.source.connect(s.node); s.node.connect(s.sink); s.sink.connect(s.ctx.destination);
    s.node.onprocessorerror = () => cancelCapture('音频处理器异常，本段已取消。');
    s.node.port.onmessage = ({ data }) => {
      if (active !== s) return;
      if (data.pcm) {
        if (data.sequence !== s.sequence + 1 || !(data.pcm instanceof Int16Array) || !data.pcm.length) return cancelCapture('音频帧序或PCM格式异常，本段已取消。');
        s.sequence++; s.samples += data.pcm.length;
        if (s.samples > 16000 * 120) return cancelCapture('单段超过120秒上限，已取消；请缩短单段后重新录制。');
        s.frames.push(data.pcm); s.firstFrameMs ??= performance.now() - press.at;
        if (!s.stopped) state('正在录音 · ' + (s.samples / 16000).toFixed(1) + '秒 · 松手保留完整尾帧');
      }
      if (data.flushed) {
        if (!s.stopped || data.flushed !== 1 || data.samples !== s.samples || !s.samples) return cancelCapture('尾帧排空计数不符或没有音频，本段未保存。');
        const pcm = new Int16Array(s.samples); let offset = 0; for (const frame of s.frames) { pcm.set(frame, offset); offset += frame.length; }
        Object.assign(meta, { samples: s.samples, frames: s.sequence, firstFrameMs: s.firstFrameMs, holdMs: s.releasedAt - press.at, releaseToFlushMs: performance.now() - s.releasedAt, ordered: true, tailFlushed: true, microphoneLabel: stream.getAudioTracks()[0]?.label || 'unknown' });
        pending = { pcm, meta }; active = null; releaseResources(s); pendingPress = null;
        const wav = makeWav(pcm); clearPreview(); previewUrl = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })); $('preview').src = previewUrl; $('preview').hidden = false;
        $('diagnostics').textContent = JSON.stringify(meta, null, 2); $('pending').textContent = '本段尚未保存。先回听并听校原文，再点击保存。'; state('完整录音已在内存，尚未上传。'); refresh();
      }
    };
    await s.ctx.resume();
    if (active !== s || press.cancelled) return;
    pendingPress = null;
    s.maxTimer = setTimeout(() => cancelCapture('单段录音超过120秒，已取消；没有自动提交。'), 120000);
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => { if (active === s && !s.stopped) cancelCapture('麦克风被系统中断，本段已取消。'); });
    void listDevices(); state('录音已启动，请说话。'); refresh();
  } catch (e) {
    if ((s && active === s) || pendingPress === press) cancelCapture(e.name === 'NotAllowedError' ? '麦克风权限未授予，请检查浏览器权限后重新按住。' : e.message);
    else if (s) releaseResources(s);
  }
}
function stop() {
  if (pendingPress) { cancelCapture('已在麦克风就绪前松手，本段未开始。请重新按住，等录音启动后再说。'); return; }
  const s = active; if (!s || s.stopped) return;
  s.stopped = true; s.releasedAt = performance.now(); clearTimeout(s.maxTimer); s.stream.getTracks().forEach(t => t.stop());
  s.flushTimer = setTimeout(() => cancelCapture('尾帧排空超时，本段已取消。'), 2000);
  s.node.port.postMessage({ flush: 1 }); state('正在排空尾帧…');
}
function makeWav(pcm) {
  const b = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(b); const ascii = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  ascii(0, 'RIFF'); v.setUint32(4, b.byteLength - 8, true); ascii(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ascii(36, 'data'); v.setUint32(40, pcm.length * 2, true); pcm.forEach((n, i) => v.setInt16(44 + i * 2, n, true)); return b;
}
function base64(pcm) {
  const bytes = new Uint8Array(pcm.length * 2), view = new DataView(bytes.buffer); pcm.forEach((v, i) => view.setInt16(i * 2, v, true));
  let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(binary);
}
async function listDevices() {
  try { const selected = $('device').value; const devices = await navigator.mediaDevices.enumerateDevices(); $('device').replaceChildren(new Option('系统默认', '')); for (const d of devices.filter(d => d.kind === 'audioinput')) $('device').add(new Option(d.label || '麦克风（授权后显示设备名）', d.deviceId)); $('device').value = selected; } catch {}
}
function reportView(report) {
  $('result').replaceChildren(); if (!report) return;
  if (report.error) $('result').append(element('p', report.error));
  if (report.summary) {
    const table = document.createElement('table'), tr = document.createElement('tr'); for (const t of ['版本 / 用途', '空结果', '严格CER / 删除率', '噪声误识别 / 请求失败']) tr.append(element('th', t)); table.append(tr);
    const pct = n => n === null ? '无原文' : (n * 100).toFixed(2) + '%';
    for (const s of report.summary) { const row = document.createElement('tr'); for (const t of [s.mode + ' / ' + s.split, s.emptyResults + '/' + s.speechResults, pct(s.cer) + ' / ' + pct(s.deletionRate), s.noiseFalsePositives + '/' + s.noiseResults + ' / ' + s.failures]) row.append(element('td', t)); table.append(row); }
    $('result').append(table);
  }
  for (const r of report.results || []) {
    const detail = document.createElement('details'); detail.append(element('summary', r.sampleId.slice(0, 8) + ' · ' + r.mode + ' · AEC ' + r.requestedAec + ' · ' + r.phonation + ' · ' + (r.elapsedMs / 1000).toFixed(2) + 's'));
    detail.append(element('p', r.ok ? r.text || '（空结果）' : r.error)); if (r.score) detail.append(element('pre', JSON.stringify(r.score, null, 2))); $('result').append(detail);
  }
}
async function poll() {
  try { const job = await api('/api/job'); busy = job.state === 'running'; $('job').textContent = busy ? '正在顺序识别；取消后不再发下一次调用。' : job.state === 'idle' ? '暂无识别任务。' : '状态：' + job.state + ' · 已发 ' + (job.report?.calls || 0) + ' 次 · 提交 ' + (job.report?.submittedAudioMinutes || 0).toFixed(2) + ' 分钟 · JSON报告保存在本组目录。'; reportView(job.report); refresh(); if (busy) pollTimer = setTimeout(poll, 800); } catch (e) { $('job').textContent = e.message; busy = false; refresh(); }
}
function action(id, fn) { $(id).addEventListener('click', () => void Promise.resolve().then(fn).catch(e => state(e.message))); }
action('new', async () => { manifest = await api('/api/new', {}); await reload(); state('已新建评测组。按住录音，松手后回听。'); });
action('load', async () => { await reload($('session').value.trim()); state('已载入本地评测组。'); });
action('save', async () => { if (!pending) return; const snapshot = pending; snapshot.meta.reference = $('reference').value; snapshot.meta.notes = $('notes').value; $('save').disabled = true; try { await api('/api/capture', { id: manifest.id, meta: snapshot.meta, pcm: base64(snapshot.pcm) }); pending = null; clearPreview(); $('pending').textContent = ''; await reload(); state('本段已保存到本地，尚未上传。'); } finally { refresh(); } });
action('discard', () => { pending = null; clearPreview(); $('pending').textContent = ''; refresh(); state('已丢弃未保存本段。'); });
action('cancelCapture', () => cancelCapture());
action('run', async () => { busy = true; refresh(); try { await api('/api/run', { id: manifest.id, includeHoldout: $('holdout').checked, audioUpload: $('upload').checked, maxCalls: Number($('maxCalls').value), maxAudioMinutes: Number($('maxMinutes').value) }); $('upload').checked = false; clearTimeout(pollTimer); await poll(); } catch (e) { busy = false; refresh(); throw e; } });
action('cancelRun', async () => { await api('/api/cancel', {}); await poll(); });
$('holdout').addEventListener('change', () => { if (manifest) void reload(); }); $('upload').addEventListener('change', refresh);
$('talk').addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); $('talk').setPointerCapture(e.pointerId); void begin(); });
window.addEventListener('pointerup', stop); $('talk').addEventListener('pointercancel', () => cancelCapture('触摸取消，本段未保存。'));
window.addEventListener('blur', () => { if (active || pendingPress) cancelCapture('窗口失焦，本段已取消。'); });
document.addEventListener('visibilitychange', () => { if (document.hidden && (active || pendingPress)) cancelCapture('页面进入后台，本段已取消。'); });
window.addEventListener('beforeunload', () => cancelCapture());
void poll();
