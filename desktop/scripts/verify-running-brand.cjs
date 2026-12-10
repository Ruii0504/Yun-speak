// Explicit, offline branding smoke. It imports the real app with isolated userData and hidden windows.
const { app, BrowserWindow, Tray, session, net, dialog, shell, globalShortcut } = require('electron');
const { writeFileSync, mkdirSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { EventEmitter } = require('node:events');
const { syncBuiltinESMExports } = require('node:module');
const { getAppIcon, getTrayIcon, APP_ID } = require('./app-icon.cjs');
const report = process.env.QINGSHUO_BRAND_REPORT;
if (!report) throw new Error('QINGSHUO_BRAND_REPORT is required for --verify-branding');
mkdirSync(dirname(report), { recursive: true });
const blockedNetworkRequests = [];
const suppressedOperations = [];
// Observe the native menu sent by production startup; keep the real Tray calls intact.
const trayStates = new Map();
for (const method of ['setToolTip', 'setContextMenu']) {
  const original = Tray.prototype[method];
  Tray.prototype[method] = function(value, ...args) {
    const result = original.call(this, value, ...args);
    const state = trayStates.get(this) || {};
    if (method === 'setToolTip') state.tooltip = value;
    else state.menuItems = value?.items.map(item => ({ label: item.label, type: item.type, enabled: item.enabled })) || [];
    trayStates.set(this, state);
    return result;
  };
}
let finished = false;
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.setLoginItemSettings = settings => { suppressedOperations.push({ operation: 'login-item', openAtLogin: settings.openAtLogin }); };
const cp = require('node:child_process');
const realExecFile = cp.execFile;
cp.execFile = function(file, ...args) {
  if (/^(reg|reg\.exe)$/i.test(String(file))) {
    suppressedOperations.push({ operation: 'registry-command', executable: String(file) });
    const child = new EventEmitter(); process.nextTick(() => child.emit('close', 0)); return child;
  }
  return realExecFile.call(this, file, ...args);
};
const uiohook = require('uiohook-napi').uIOhook;
uiohook.start = () => { suppressedOperations.push({ operation: 'global-keyboard-hook' }); };
uiohook.stop = () => {};
globalShortcut.register = () => false;
shell.openExternal = async url => { suppressedOperations.push({ operation: 'open-external', url: String(url) }); };
function external(input) {
  try {
    const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url || ('https://' + (input.hostname || input.host || 'localhost')));
    return !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch { return true; }
}
function denied(input) {
  blockedNetworkRequests.push(String(typeof input === 'string' ? input : input && (input.url || input.hostname || input.host) || 'unknown'));
  return new Error('External networking is disabled during branding smoke');
}
for (const moduleName of ['node:http', 'node:https']) {
  const transport = require(moduleName);
  for (const method of ['request', 'get']) {
    const original = transport[method];
    transport[method] = function(input, ...args) {
      if (external(input)) throw denied(input);
      return original.call(this, input, ...args);
    };
  }
}
for (const target of [globalThis, net]) {
  const original = target.fetch;
  if (original) target.fetch = function(input, ...args) {
    if (external(input)) return Promise.reject(denied(input));
    return original.call(this, input, ...args);
  };
}
syncBuiltinESMExports();
void app.whenReady().then(() => session.defaultSession.webRequest.onBeforeRequest(
  { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
  (details, callback) => {
    const cancel = external(details.url);
    if (cancel) denied(details.url);
    callback({ cancel });
  },
));
dialog.showErrorBox = (title, content) => finish(String(title) + ': ' + String(content));
dialog.showMessageBox = async options => {
  suppressedOperations.push({ operation: 'dialog', title: options.title || '' });
  return { response: 0, checkboxChecked: false };
};
function finish(error, window) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  const icon = getAppIcon(); const tray = getTrayIcon();
  const windows = BrowserWindow.getAllWindows().map(win => ({
    title: win.getTitle(), url: win.webContents.getURL(), visible: win.isVisible(), focused: win.isFocused(), destroyed: win.isDestroyed(),
  }));
  const hidden = windows.every(win => !win.visible && !win.focused);
  const result = {
    ok: !error && hidden && blockedNetworkRequests.length === 0,
    error: error || (!hidden ? 'A smoke window became visible or focused' : null),
    packaged: app.isPackaged, appName: app.getName(), appId: APP_ID,
    exe: process.execPath, processId: process.pid, appPath: app.getAppPath(), userData: app.getPath('userData'),
    offline: true, blockedNetworkRequests, suppressedOperations, noVisibleOrFocusedWindows: hidden,
    trayMenus: [...trayStates.values()],
    iconSize: icon.getSize(), traySize: tray.getSize(), trayScales: [...new Set(tray.getScaleFactors())], windows,
  };
  writeFileSync(report, JSON.stringify(result, null, 2) + '\n');
  if (window && result.ok) window.webContents.capturePage().then(image => {
    writeFileSync(join(dirname(report), 'branding-window.png'), image.toPNG()); app.exit(0);
  }).catch(() => app.exit(1));
  else app.exit(1);
}
const timeout = setTimeout(() => finish('Main renderer did not load within 45 seconds'), 45000);
app.on('browser-window-created', (_event, win) => {
  // Only the explicit verifier uses these instance overrides; ordinary product startup is unaffected.
  for (const method of ['show', 'showInactive', 'focus']) win[method] = () => {
    suppressedOperations.push({ operation: 'window-' + method, id: win.id });
  };
  win.webContents.once('did-finish-load', () => {
    if (win.webContents.getURL().includes('/index.html')) {
      writeFileSync(join(dirname(report), 'window-ready.json'), JSON.stringify({
        processId: process.pid, handle: win.getNativeWindowHandle().readBigUInt64LE().toString(),
      }) + '\n');
      setTimeout(() => finish(null, win), Number(process.env.QINGSHUO_BRAND_HOLD_MS) || 1500);
    }
  });
  win.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (isMainFrame && url.includes('/index.html')) finish(String(code) + ': ' + description);
  });
});
