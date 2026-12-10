// Independent native branding helper. Shared main/renderer sources need no edits.
const { app, nativeImage } = require('electron');
const { join } = require('node:path');
// A distinct identity prevents Windows grouping the rebranded app under the old icon.
const APP_ID = 'com.qingshuo.desktop';
const PRODUCT_NAME = '轻说';
const asset = name => join(__dirname, '../build', name);
let initialized = false;
function getAppIcon() {
  const image = nativeImage.createFromPath(asset('icon.png'));
  if (image.isEmpty()) throw new Error('Missing product icon: ' + asset('icon.png'));
  return image;
}
function getTrayIcon() {
  const image = nativeImage.createFromPath(asset('tray-icon.png'));
  if (image.isEmpty()) throw new Error('Missing product tray icon');
  image.addRepresentation({ scaleFactor: 2, buffer: require('node:fs').readFileSync(asset('tray-icon@2x.png')) });
  return image;
}
function getWindowsAppDetails() {
  // Windows Shell cannot resolve icon files inside app.asar. Package a real resource.
  const icon = app.isPackaged ? join(process.resourcesPath, 'qingshuo.ico') : asset('icon.ico');
  const profile = '--qingshuo-user-data-dir=' + app.getPath('userData');
  const entry = app.isPackaged ? '' : ' "' + app.getAppPath() + '"';
  return {
    appId: APP_ID, appIconPath: icon, appIconIndex: 0,
    relaunchCommand: '"' + process.execPath + '"' + entry + ' "' + profile + '"',
    relaunchDisplayName: PRODUCT_NAME,
  };
}
function initializeAppIcon() {
  if (initialized) return;
  initialized = true;
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  app.on('browser-window-created', (_event, win) => {
    if (process.platform !== 'darwin') win.setIcon(getAppIcon());
    if (process.platform === 'win32') win.setAppDetails(getWindowsAppDetails());
  });
}
module.exports = { APP_ID, PRODUCT_NAME, getAppIcon, getTrayIcon, getWindowsAppDetails, initializeAppIcon };
