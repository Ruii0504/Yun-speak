const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const desktop = path.resolve(__dirname, '..');
const voice = path.dirname(desktop);
const brand = path.join(desktop, 'build/brand');
const appPath = path.join(voice, 'app');
const runtimePattern = /^runtime-\d{17}$/;
function runtimeDirectories(directory = brand) {
  return fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isDirectory() && runtimePattern.test(entry.name)).map(entry => entry.name).sort().reverse();
}
function pointerTarget() {
  const relative = fs.readFileSync(path.join(brand, 'current-exe.txt'), 'utf8').trim();
  const target = path.resolve(brand, relative);
  const name = path.relative(brand, target).split(path.sep)[0];
  if (!runtimePattern.test(name) || target !== path.join(brand, name, 'win-unpacked/Qingshuo.exe')) throw new Error('Unsafe current-exe.txt target');
  return target;
}
function junctionTarget() {
  let stat;
  try { stat = fs.lstatSync(appPath); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (!stat.isSymbolicLink()) throw new Error('app exists and is NOT a junction; refusing to remove a real directory: ' + appPath);
  return fs.realpathSync(appPath);
}
function switchRuntime(name) {
  if (process.platform !== 'win32') throw new Error('Runtime switching requires Windows junctions');
  if (name !== undefined && !runtimePattern.test(name)) throw new Error('Expected --to runtime-<17 digit timestamp>');
  const exe = name ? path.join(brand, name, 'win-unpacked/Qingshuo.exe') : pointerTarget();
  if (!fs.statSync(exe).isFile()) throw new Error('Runtime executable is missing: ' + exe);
  const target = path.dirname(exe);
  // Validate BOTH absolute paths before deleting only the reparse-point entry.
  if (path.dirname(appPath) !== voice || path.dirname(path.dirname(target)) !== brand) throw new Error('Unexpected runtime path');
  const previous = junctionTarget();
  const create = destination => {
    const result = spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', appPath, destination], { encoding: 'utf8', windowsHide: true });
    if (result.status !== 0) throw new Error('mklink /J failed: ' + (result.stderr || result.stdout || result.error));
  };
  if (previous !== target) {
    if (previous) fs.rmdirSync(appPath); // Not recursive; never traverse the junction.
    try { create(target); }
    catch (error) { if (previous) create(previous); throw error; }
  }
  if (fs.realpathSync(appPath) !== fs.realpathSync(target)) throw new Error('Junction verification failed');
  fs.writeFileSync(path.join(brand, 'current-exe.txt'), path.relative(brand, exe) + '\n');
  console.log('Current entry: ' + path.join(appPath, 'Qingshuo.exe') + ' -> ' + exe);
  return exe;
}
module.exports = { switchRuntime, runtimeDirectories, pointerTarget, junctionTarget, brand, appPath, runtimePattern };
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--to')) throw new Error('Usage: node switch-runtime.cjs [--to runtime-<timestamp>]');
    switchRuntime(args[1]);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
