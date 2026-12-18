// Offline Windows directory build using only the installed Electron distribution.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
async function main() {
  const runtime = path.join(root, 'node_modules/electron/dist');
  for (const required of ['electron.exe', 'LICENSE', 'LICENSES.chromium.html']) {
    if (!fs.existsSync(path.join(runtime, required))) throw new Error('Local Electron runtime is incomplete: ' + required);
  }
  for (const name of ['icon.png', 'icon.ico', 'icon.icns', 'tray-icon.png', 'tray-icon@2x.png']) {
    if (!fs.existsSync(path.join(root, 'build', name))) throw new Error('Generate product icons first: ' + name);
  }
  process.chdir(root);
  if (process.argv.includes('--from-out')) {
    const sourceOut = path.join(root, 'out');
    const brandOut = path.resolve(root, 'build/brand-out');
    if (path.dirname(brandOut) !== path.resolve(root, 'build')) throw new Error('Unexpected branding output path');
    for (const name of ['main/index.js', 'renderer/index.html']) {
      if (!fs.existsSync(path.join(sourceOut, name))) throw new Error('Validated build output is missing: out/' + name);
    }
    fs.rmSync(brandOut, {recursive: true, force: true});
    fs.cpSync(sourceOut, brandOut, {recursive: true});
    console.log('Packaging the existing out/ build without recompiling source.');
  } else {
    const compile = spawnSync(process.execPath, [path.join(root, 'node_modules/electron-vite/bin/electron-vite.js'), 'build', '--outDir', 'build/brand-out'], { stdio: 'inherit', env: process.env });
    if (compile.status !== 0) throw new Error('Desktop compilation failed (' + compile.status + ')');
  }
  const config = require('js-yaml').load(fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf8'));
  const buildName = 'runtime-' + new Date().toISOString().replace(/[-:.TZ]/g, '');
  config.directories.output = 'build/brand/' + buildName;
  config.electronDist = runtime;
  config.win.signExecutable = false; // Resource editing stays enabled; no signing tools or certificates are downloaded.
  config.files = config.files.filter(entry => entry !== 'out/**');
  config.files.push({ from: 'build/brand-out', to: 'out', filter: ['**/*'] });
  process.env.ELECTRON_BUILDER_CACHE = path.join(root, 'build/brand-cache');
  const { build, Platform, Arch } = require('electron-builder');
  // Pass a config file so electron-builder does not merge the full config with its auto-discovered YAML a second time.
  const effectiveFile = path.join(root, config.directories.output, 'electron-builder-effective.json');
  fs.mkdirSync(path.dirname(effectiveFile), {recursive: true});
  fs.writeFileSync(effectiveFile, JSON.stringify(config, null, 2) + '\n');
  await build({ projectDir: root, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), publish: 'never', config: effectiveFile });
  const relativeExe = path.join(buildName, 'win-unpacked', 'Qingshuo.exe');
  const shortcutEnv = { ...process.env };
  delete shortcutEnv.ELECTRON_RUN_AS_NODE;
  const { switchRuntime, appPath, brand } = require('./switch-runtime.cjs');
  require('./publish-runtime.cjs').publishRuntime({
    brand, appPath, relativeExe, switchRuntime,
    writeShortcuts: () => {
      const result = spawnSync(path.join(runtime, 'electron.exe'), [path.join(root, 'scripts/write-brand-shortcuts.cjs'), '--exe', path.join(appPath, 'Qingshuo.exe')], { stdio: 'inherit', env: shortcutEnv, windowsHide: true });
      if (result.status !== 0 || result.error) throw new Error('Version shortcuts failed (' + result.status + '): ' + (result.error || 'see helper output'));
    }
  });
  console.log('Brand executable: ' + path.join(brand, relativeExe));
  // One version only: keep the runtime that was just published and really delete the rest.
  // A prune problem (locked files, odd state) must never fail a finished build.
  try {
    await require('./prune-runtimes.cjs').pruneRuntimes({ keep: 1 });
  } catch (error) {
    console.warn('WARN: runtime pruning skipped: ' + error.message);
  }

}
main().catch(error => { console.error(error); process.exitCode = 1; });
