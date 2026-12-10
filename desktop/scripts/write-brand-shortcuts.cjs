// Run with the installed Electron runtime; this creates only project-owned shortcuts.
const { app, shell } = require('electron');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve, dirname } = require('node:path');
const root = resolve(__dirname, '..');
const voice = resolve(root, '..');
app.setPath('userData', join(root, 'build/shortcut-helper-profile'));
const exeArg = process.argv.indexOf('--exe');
const allVersions = process.argv.includes("--all-versions");
const exe = exeArg >= 0 ? resolve(process.argv[exeArg + 1]) : null;
app.whenReady().then(() => {
  if (!exe || !existsSync(exe)) throw new Error('Brand executable is required');
  const icon = join(dirname(exe), 'resources/qingshuo.ico');
  if (!existsSync(icon)) throw new Error('Standalone Shell icon is missing');
  const options = { target: exe, cwd: root, args: "",
    description: '轻说：按住说话，松手输入', icon, iconIndex: 0, appUserModelId: 'com.qingshuo.desktop' };
  const jobs = [{ shortcut: join(voice, '轻说.lnk'), target: exe }, { shortcut: join(root, 'build/brand/轻说.lnk'), target: exe }];
  if (allVersions) {
    const { runtimeDirectories } = require('./switch-runtime.cjs');
    const names = runtimeDirectories();
    for (const [index, label] of [[1, '轻说-上一版.lnk'], [2, '轻说-上上版.lnk']]) {
      if (!names[index]) { console.log('Not generated (no runtime): ' + label); continue; }
      jobs.push({ shortcut: join(voice, label), target: join(root, 'build/brand', names[index], 'win-unpacked/Qingshuo.exe') });
    }
  }
  const records = [];
  for (const { shortcut, target } of jobs) {
    const properties = { ...options, target, icon: join(dirname(target), 'resources/qingshuo.ico') };
    if (!existsSync(target) || !existsSync(properties.icon)) throw new Error('Shortcut target/icon missing: ' + target);
    if (!shell.writeShortcutLink(shortcut, 'create', properties)) throw new Error('Cannot update shortcut: ' + shortcut);
    const actual = shell.readShortcutLink(shortcut);
    if (actual.appUserModelId !== properties.appUserModelId || actual.target !== target || actual.icon !== properties.icon || actual.args !== '') throw new Error('Shortcut properties mismatch');
    records.push({ shortcut, ...actual });
    console.log('Shortcut: ' + shortcut + ' -> ' + actual.target + '; args=' + JSON.stringify(actual.args));
  }
  writeFileSync(join(root, 'build/brand/shortcuts.json'), JSON.stringify(records, null, 2) + '\n');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
