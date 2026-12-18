const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function readShortcutTarget(shortcut) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); $s = New-Object -ComObject WScript.Shell; $s.CreateShortcut($env:QINGSHUO_SNAPSHOT_LINK).TargetPath'], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, QINGSHUO_SNAPSHOT_LINK: shortcut }
  });
  if (result.status !== 0 || result.error) throw new Error('Cannot snapshot shortcut target: ' + shortcut + ': ' + (result.stderr || result.error));
  return result.stdout.trim();
}

/** Snapshot before publishing; restore bytes as well as targets after partial shortcut writes. */
function publishRuntime({ brand, appPath, relativeExe, switchRuntime, writeShortcuts, readTarget = readShortcutTarget }) {
  const pointer = path.join(brand, 'current-exe.txt');
  const snapshotFile = file => ({ file, bytes: fs.existsSync(file) ? fs.readFileSync(file) : null });
  const oldPointer = snapshotFile(pointer);
  let oldJunction = null;
  try {
    if (!fs.lstatSync(appPath).isSymbolicLink()) throw new Error('app is a real directory; refusing publication: ' + appPath);
    oldJunction = fs.realpathSync(appPath);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const voice = path.dirname(appPath);
  const links = [path.join(voice, '轻说.lnk'), path.join(brand, '轻说.lnk')];
  const shortcuts = links.map(file => ({ ...snapshotFile(file), target: fs.existsSync(file) ? readTarget(file) : null }));
  const metadata = snapshotFile(path.join(brand, 'shortcuts.json'));
  const previous = oldJunction || (oldPointer.bytes ? oldPointer.bytes.toString('utf8').trim() : '(无上一版本)');
  const restoreFile = ({ file, bytes }) => { if (bytes === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, bytes); };
  try {
    fs.writeFileSync(pointer, relativeExe + '\n');
    switchRuntime(relativeExe.split(/[\\/]/)[0]);
    writeShortcuts();
    // Read back the actual shell links inside the rollback boundary, before pruning.
    const expected = fs.realpathSync.native(path.resolve(brand, relativeExe));
    const stable = path.join(appPath, 'Qingshuo.exe');
    const verify = (label, file) => {
      if (!fs.statSync(file).isFile() || fs.realpathSync.native(file) !== expected) {
        throw new Error('Published entry mismatch: ' + label);
      }
    };
    verify(pointer, path.resolve(brand, fs.readFileSync(pointer, 'utf8').trim()));
    verify('app', stable);
    const entries = JSON.parse(fs.readFileSync(metadata.file, 'utf8'));
    for (const link of links) {
      const target = readTarget(link);
      const rows = entries.filter(row => row.shortcut === link);
      if (target !== stable || rows.length !== 1 || rows[0].target !== stable) {
        throw new Error('Published shortcut mismatch: ' + link);
      }
      verify(link, target);
    }
    console.log('Verified published entries: ' + expected);
  } catch (error) {
    const failures = [];
    const attempt = action => { try { action(); } catch (failure) { failures.push(failure.message); } };
    attempt(() => {
      let current = null;
      try {
        if (!fs.lstatSync(appPath).isSymbolicLink()) throw new Error('Refusing to remove real app directory: ' + appPath);
        current = fs.realpathSync(appPath);
      } catch (failure) { if (failure.code !== 'ENOENT') throw failure; }
      if (current !== oldJunction) {
        if (current) fs.unlinkSync(appPath); // Remove only the validated junction or POSIX symlink, never its target.
        if (oldJunction) fs.symlinkSync(oldJunction, appPath, 'junction');
      }
    });
    attempt(() => restoreFile(oldPointer));
    for (const shortcut of shortcuts) attempt(() => restoreFile(shortcut));
    attempt(() => restoreFile(metadata));
    if (!failures.length) console.error('已回滚到 ' + previous);
    else {
      console.error('回滚失败: ' + failures.join('; '));
      console.error('人工恢复: 将 ' + pointer + (oldPointer.bytes === null ? ' 删除（原先不存在）' : ' 原文恢复为 ' + JSON.stringify(oldPointer.bytes.toString('utf8'))) + '; 将 junction ' + appPath + ' 恢复为 ' + (oldJunction || '不存在（只删除 junction 本身，禁止递归删除）'));
      for (const shortcut of shortcuts) console.error('人工恢复快捷方式: ' + shortcut.file + ' -> ' + (shortcut.target || '(原先不存在，应删除)'));
      console.error('快捷方式清单: ' + metadata.file + ' 恢复为 ' + (metadata.bytes === null ? '(原先不存在，应删除)' : metadata.bytes.toString('utf8')));
    }
    throw error;
  }
}
module.exports = { publishRuntime };
