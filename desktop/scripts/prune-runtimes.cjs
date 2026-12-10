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
async function pruneRuntimes({ keep = 3, yes = false, dryRun = false } = {}) {
  const protectedNames = [path.relative(brand, pointerTarget()).split(path.sep)[0]];
  const junction = junctionTarget();
  if (junction) protectedNames.push(path.relative(brand, junction).split(path.sep)[0]);
  const candidates = prunePlan(runtimeDirectories(), keep, protectedNames);
  console.log('Keep latest ' + keep + '; would remove: ' + (candidates.join(', ') || '(none)'));
  console.log('Protected current runtime(s): ' + [...new Set(protectedNames)].join(', '));
  if (!candidates.length || dryRun) {
    if (dryRun) console.log('No deletion performed. To confirm cleanup: node desktop/scripts/prune-runtimes.cjs --yes');
    return;
  }
  if (!yes) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try { answer = await rl.question('Delete listed runtime directories? Type yes: '); } finally { rl.close(); }
    if (answer.trim().toLowerCase() !== 'yes') { console.log('Cancelled; nothing deleted.'); return; }
  }
  for (const name of candidates) {
    // Refresh protections at deletion time (another switch must not be pruned).
    const latestProtected = [path.relative(brand, pointerTarget()).split(path.sep)[0]];
    const current = junctionTarget();
    if (current) latestProtected.push(path.relative(brand, current).split(path.sep)[0]);
    if (latestProtected.includes(name)) throw new Error('Runtime became current; refusing deletion: ' + name);
    const target = path.resolve(brand, name);
    if (path.dirname(target) !== path.resolve(brand) || !/^runtime-\d{17}$/.test(name) || fs.lstatSync(target).isSymbolicLink()) throw new Error('Unsafe prune path: ' + target);
    fs.rmSync(target, { recursive: true });
    console.log('Deleted: ' + target);
  }
}
module.exports = { prunePlan, pruneRuntimes };
if (require.main === module) {
  const args = process.argv.slice(2);
  let keep = 3;
  try {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--keep') keep = Number(args[++i]);
      else if (!['--yes', '--dry-run'].includes(args[i])) throw new Error('Unknown argument: ' + args[i]);
    }
    pruneRuntimes({ keep, yes: args.includes('--yes'), dryRun: args.includes('--dry-run') }).catch(error => { console.error(error.message); process.exitCode = 1; });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
