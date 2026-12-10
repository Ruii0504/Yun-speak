// Local desktop launcher and packaged branding entry. Keep all upstream attribution.
const { app } = require('electron');
const { mkdirSync, existsSync, readdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { PRODUCT_NAME, initializeAppIcon } = require('./app-icon.cjs');
app.setName(PRODUCT_NAME);
initializeAppIcon();
// The project launcher passes its existing data folder. Installed apps use Electron's normal userData.
const profileArg = process.argv.find(arg => arg.startsWith('--qingshuo-user-data-dir='));
const data = (profileArg && profileArg.slice('--qingshuo-user-data-dir='.length)) || process.env.QINGSHUO_USER_DATA_DIR || (!app.isPackaged ? resolve(__dirname, '../../.qingshuo-data') : null);
if (data) {
  mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
  app.setAppLogsPath(join(data, 'logs'));
  // 只在数据目录里一个配置文件都没有时才播种默认值。不能只看 qingshuo.json：
  // 品牌改名后旧配置文件可能还没被应用迁移过来，那时写桩会盖掉用户真实设置并让迁移失效。
  if (!existsSync(join(data, 'qingshuo.json')) && !existsSync(join(data, 'qingshuo-config-migrated.json')) && !readdirSync(data).some(name => name.endsWith('.json'))) {
    writeFileSync(join(data, 'qingshuo.json'), JSON.stringify({ settings: { asrProvider: 'openai', language: 'auto', uiLanguage: 'zh-CN', autoPaste: true, autoUpdateCheck: false, autoLearn: false } }));
  }
}
if (process.argv.includes('--verify-branding')) require('./verify-running-brand.cjs');
import(pathToFileURL(join(__dirname, '../out/main/index.js')).href).catch(error => { console.error(error); app.exit(1); });
