const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { runtimeDirectories, pointerTarget, junctionTarget, brand } = require('./switch-runtime.cjs');
function prunePlan(names, keep, protectedNames) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error('--keep must be a positive integer');
  const candidates = [...names].sort().reverse().slice(keep);
  const protectedCandidates = candidates.filter(name => protectedNames.includes(name));
  if (protectedCandidates.length) throw new Error('Refusing to prune current runtime(s): ' + protectedCandidates.join(', ') + '. Switch current runtime first or increase --keep.');
  return candidates;
}
/**
 * Keeps only the newest `keep` runtimes (default 1) and really deletes the rest.
 * Refusals that mean "the state is unsafe" still throw; a runtime that simply cannot be
 * removed (files locked by a running app) is reported as a warning and skipped so a
 * packaging run never fails on it.
 */
async function pruneRuntimes({ keep = 1, yes = false, dryRun = false } = {}) {
  const protectedNames = [path.relative(brand, pointerTarget()).split(path.sep)[0]];
  const junction = junctionTarget();
  if (junction) protectedNames.push(path.relative(brand, junction).split(path.sep)[0]);
  const candidates = prunePlan(runtimeDirectories(), keep, protectedNames);
  const keepers = runtimeDirectories().sort().reverse().slice(0, keep);
  console.log('Keep latest ' + keep + ' runtime(s): ' + (keepers.join(', ') || '(none)'));
  console.log('Protected current runtime(s): ' + [...new Set(protectedNames)].join(', '));
  console.log((dryRun ? 'Would remove: ' : 'Remove: ') + (candidates.join(', ') || '(none)'));
  const summary = { kept: keepers, deleted: [], failed: [] };
  if (!candidates.length || dryRun) {
    if (dryRun) console.log('No deletion performed. To confirm cleanup: node desktop/scripts/prune-runtimes.cjs --yes');
    console.log('Summary: kept ' + keepers.length + ', deleted 0, failed 0' + (dryRun ? ' (dry run)' : ''));
    return summary;
  }
  if (!yes) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try { answer = await rl.question('Delete listed runtime directories? Type yes: '); } finally { rl.close(); }
    if (answer.trim().toLowerCase() !== 'yes') { console.log('Cancelled; nothing deleted.'); return summary; }
  }
  for (const name of candidates) {
    // Refresh protections at deletion time (another switch must not be pruned).
    const latestProtected = [path.relative(brand, pointerTarget()).split(path.sep)[0]];
    const current = junctionTarget();
    if (current) latestProtected.push(path.relative(brand, current).split(path.sep)[0]);
    if (latestProtected.includes(name)) throw new Error('Runtime became current; refusing deletion: ' + name);
    const target = path.resolve(brand, name);
    if (path.dirname(target) !== path.resolve(brand) || !/^runtime-\d{17}$/.test(name) || fs.lstatSync(target).isSymbolicLink()) throw new Error('Unsafe prune path: ' + target);
    try {
      // r+ 以读写方式试开（不写入、不截断）。Windows 通常禁止以此方式打开正在运行的 exe。
      // 试开失败视为占用或不可写：不进入递归删除，整版跳过，记入 failed，仅警告不中断打包。
      const exe = path.join(target, 'win-unpacked', 'Qingshuo.exe');
      let resolvedExe;
      try { resolvedExe = fs.realpathSync.native(exe); }
      catch (error) { if (error.code !== 'ENOENT') throw error; } // 允许清理确实缺少 exe 的残缺构建。
      if (resolvedExe) {
        if (resolvedExe !== exe) throw new Error('Unexpected executable redirect: ' + exe);
        fs.closeSync(fs.openSync(exe, 'r+'));
      }
      fs.rmSync(target, { recursive: true });
      summary.deleted.push(name);
      console.log('Deleted: ' + target);
    } catch (error) {
      summary.failed.push(name);
      console.warn('WARN: could not delete ' + target + ' (' + (error.code || error.message) + '); keeping it. Close any running Qingshuo.exe and prune again.');
    }
  }
  console.log('Summary: kept ' + keepers.length + ' (' + (keepers.join(', ') || 'none') + '), deleted ' + summary.deleted.length + ', failed ' + summary.failed.length);
  if (summary.failed.length) console.warn('WARN: ' + summary.failed.join(', ') + ' still present; packaging continues.');
  return summary;
}
module.exports = { prunePlan, pruneRuntimes };
if (require.main === module) {
  const args = process.argv.slice(2);
  let keep = 1;
  try {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--keep') keep = Number(args[++i]);
      else if (!['--yes', '--dry-run'].includes(args[i])) throw new Error('Unknown argument: ' + args[i]);
    }
    pruneRuntimes({ keep, yes: args.includes('--yes'), dryRun: args.includes('--dry-run') }).catch(error => { console.error(error.message); process.exitCode = 1; });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
