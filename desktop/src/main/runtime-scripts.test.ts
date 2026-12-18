import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
const require = createRequire(import.meta.url);
const { prunePlan } = require('../../scripts/prune-runtimes.cjs');
const { runtimePattern } = require('../../scripts/switch-runtime.cjs');
describe('runtime script safe planning', () => {
  const names: [string, string, string, string] = ['runtime-20261208000000000', 'runtime-20261207000000000', 'runtime-20261206000000000', 'runtime-20261205000000000'];
  it('keeps the newest N and never includes metadata or an unversioned directory', () => {
    expect(prunePlan(names.reverse(), 3, [])).toEqual(['runtime-20261205000000000']);
    expect(runtimePattern.test('win-unpacked')).toBe(false);
    expect(runtimePattern.test('current-exe.txt')).toBe(false);
    expect(runtimePattern.test('../runtime-20261208000000000')).toBe(false);
  });
  it('refuses deletion if either protected pointer is old', () => {
    expect(() => prunePlan(names, 3, ['runtime-20261205000000000'])).toThrow('Refusing to prune');
    expect(() => prunePlan(names, 0, [])).toThrow('positive integer');
  });
});
function withFixture(run: (temp: string, brand: string, names: [string, string, string, string]) => Promise<void> | void) {
  const temp = fs.mkdtempSync(path.join(tmpdir(), 'runtime-script-test-'));
  const brand = path.join(temp, 'brand'); fs.mkdirSync(brand);
  const names: [string, string, string, string] = ['runtime-20261208000000000', 'runtime-20261207000000000', 'runtime-20261206000000000', 'runtime-20261205000000000'];
  for (const name of names) fs.mkdirSync(path.join(brand, name, 'win-unpacked'), { recursive: true });
  fs.writeFileSync(path.join(brand, 'current-exe.txt'), path.join(names[0], 'win-unpacked/Qingshuo.exe'));
  return Promise.resolve().then(() => run(temp, brand, names)).finally(() => {
    if (path.dirname(temp) !== path.resolve(tmpdir()) || !path.basename(temp).startsWith('runtime-script-test-')) throw new Error('Unsafe cleanup');
    const app = path.join(temp, 'app');
    if (fs.existsSync(app) && fs.lstatSync(app).isSymbolicLink()) fs.unlinkSync(app);
    fs.rmSync(temp, { recursive: true, force: true });
  });
}
function fixturePruner(brand: string, junction?: string, fileSystem = fs) {
  const script = require.resolve('../../scripts/prune-runtimes.cjs');
  const module = { exports: {} as { pruneRuntimes: (options: { yes?: boolean; keep?: number }) => Promise<{ deleted: string[]; failed: string[] }> } };
  runInNewContext(fs.readFileSync(script, 'utf8'), {
    module, console, process,
    require: (id: string) => id === 'node:fs' ? fileSystem : id === './switch-runtime.cjs' ? {
      brand,
      runtimeDirectories: () => fs.readdirSync(brand).filter(name => runtimePattern.test(name)),
      pointerTarget: () => path.resolve(brand, fs.readFileSync(path.join(brand, 'current-exe.txt'), 'utf8').trim()),
      junctionTarget: () => junction
    } : require(id)
  }, { filename: script });
  return module.exports.pruneRuntimes;
}
describe('real deletion in temporary fixtures', () => {
  // One version only: the default keep is 1, so a packaging run leaves a single runtime.
  it('deletes every older runtime by default and keeps only the newest', () => withFixture(async (_temp, brand, names) => {
    const summary = await fixturePruner(brand)({ yes: true });
    expect(summary.deleted).toEqual([names[1], names[2], names[3]]);
    expect(summary.failed).toEqual([]);
    expect(fs.readdirSync(brand).filter(name => runtimePattern.test(name))).toEqual([names[0]]);
  }));
  it('closes a successful read/write probe before removing an old build', () => withFixture(async (_temp, brand, names) => {
    const target = path.join(brand, names[3]);
    const exe = path.join(target, 'win-unpacked', 'Qingshuo.exe');
    fs.writeFileSync(exe, 'unchanged');
    const openSync = vi.fn(fs.openSync);
    const closeSync = vi.fn(fs.closeSync);
    const rmSync = vi.fn(fs.rmSync);
    const summary = await fixturePruner(brand, undefined, { ...fs, openSync, closeSync, rmSync })({ yes: true, keep: 3 });
    expect(openSync).toHaveBeenCalledExactlyOnceWith(exe, 'r+');
    expect(closeSync).toHaveBeenCalledExactlyOnceWith(openSync.mock.results[0]!.value);
    expect(closeSync).toHaveBeenCalledBefore(rmSync);
    expect(rmSync).toHaveBeenCalledExactlyOnceWith(target, { recursive: true });
    expect(summary.deleted).toEqual([names[3]]);
    expect(summary.failed).toEqual([]);
  }));
  it.each(['EBUSY', 'EPERM', 'EACCES'])('skips the entire build on %s and reports the failure', code => withFixture(async (_temp, brand, names) => {
    const dir = path.join(brand, names[3], 'win-unpacked');
    const exe = path.join(dir, 'Qingshuo.exe');
    fs.writeFileSync(exe, 'mapped');
    fs.writeFileSync(path.join(dir, 'resource.pak'), 'keep');
    const openSync = vi.fn(() => { throw Object.assign(new Error('mapped'), { code }); });
    const rmSync = vi.fn();
    const summary = await fixturePruner(brand, undefined, { ...fs, openSync, rmSync })({ yes: true, keep: 3 });
    expect(openSync).toHaveBeenCalledExactlyOnceWith(exe, 'r+');
    expect(rmSync).not.toHaveBeenCalled();
    expect(summary.failed).toEqual([names[3]]);
    expect(summary.deleted).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'resource.pak'), 'utf8')).toBe('keep');
  }));
  it('continues pruning other old builds after a failed probe', () => withFixture(async (_temp, brand, names) => {
    const dir = path.join(brand, names[1], 'win-unpacked');
    fs.writeFileSync(path.join(dir, 'Qingshuo.exe'), 'mapped');
    fs.writeFileSync(path.join(dir, 'resource.pak'), 'keep');
    const locked = { ...fs, openSync: () => { throw Object.assign(new Error('mapped'), { code: 'EBUSY' }); } };
    const summary = await fixturePruner(brand, undefined, locked)({ yes: true });
    expect(summary.failed).toEqual([names[1]]);
    expect(summary.deleted).toEqual(names.slice(2));
    expect(fs.readFileSync(path.join(dir, 'resource.pak'), 'utf8')).toBe('keep');
  }));
  it('still honours an explicit keep option', () => withFixture(async (_temp, brand, names) => {
    await fixturePruner(brand)({ yes: true, keep: 3 });
    expect(fs.existsSync(path.join(brand, names[3]))).toBe(false);
    expect(fs.readdirSync(brand).filter(name => runtimePattern.test(name)).sort()).toEqual(names.slice(0, 3).sort());
  }));
  it('never touches a non runtime-* sibling directory', () => withFixture(async (_temp, brand, names) => {
    fs.mkdirSync(path.join(brand, 'win-unpacked-backup'));
    fs.writeFileSync(path.join(brand, 'win-unpacked-backup/note.txt'), 'keep me');
    await fixturePruner(brand)({ yes: true });
    expect(names.filter(name => fs.existsSync(path.join(brand, name)))).toEqual([names[0]]);
    expect(fs.readFileSync(path.join(brand, 'win-unpacked-backup/note.txt'), 'utf8')).toBe('keep me');
  }));
  it.each(['pointer', 'junction'])('refuses all deletion for protected old %s', protection => withFixture(async (_temp, brand, names) => {
    if (protection === 'pointer') fs.writeFileSync(path.join(brand, 'current-exe.txt'), path.join(names[3], 'win-unpacked/Qingshuo.exe'));
    await expect(fixturePruner(brand, protection === 'junction' ? path.join(brand, names[3], 'win-unpacked') : undefined)({ yes: true })).rejects.toThrow('Refusing to prune');
    expect(fs.readdirSync(brand).filter(name => runtimePattern.test(name)).sort()).toEqual(names.slice().sort());
  }));
});
const { publishRuntime } = require('../../scripts/publish-runtime.cjs');
describe('publication rollback with real temporary junctions', () => {
  it.each(['switch', 'shortcuts', 'verification'])('restores exact pointer and shortcut bytes on %s failure', step => withFixture((temp, brand, names) => {
    const appPath = path.join(temp, 'app');
    const originalTarget = path.join(brand, names[1], 'win-unpacked');
    fs.symlinkSync(originalTarget, appPath, 'junction');
    const pointer = path.join(brand, 'current-exe.txt');
    const originalPointer = path.join(names[1], 'win-unpacked/Qingshuo.exe') + '\r\n  ';
    fs.writeFileSync(pointer, originalPointer);
    const link = path.join(temp, '轻说.lnk'); fs.writeFileSync(link, 'original-shortcut-bytes');
    const order: string[] = [];
    expect(() => publishRuntime({
      brand, appPath, relativeExe: path.join(names[0], 'win-unpacked/Qingshuo.exe'), readTarget: () => 'original-target',
      switchRuntime: () => {
        order.push('switch');
        expect(fs.readFileSync(pointer, 'utf8')).toBe(path.join(names[0], 'win-unpacked/Qingshuo.exe') + '\n');
        fs.unlinkSync(appPath); fs.symlinkSync(path.join(brand, names[0], 'win-unpacked'), appPath, 'junction');
        if (step === 'switch') throw new Error('injected switch failure');
      },
      writeShortcuts: () => {
        order.push('shortcuts'); fs.writeFileSync(link, 'partial-new-shortcut');
        fs.writeFileSync(path.join(brand, '轻说.lnk'), 'new-file');
        fs.writeFileSync(path.join(brand, 'shortcuts.json'), 'partial-metadata');
        if (step === 'verification') {
          fs.writeFileSync(path.join(appPath, 'Qingshuo.exe'), 'new');
          fs.writeFileSync(path.join(brand, 'shortcuts.json'), '[]');
          return; // Helper reported success but left a stale target.
        }
        throw new Error('injected shortcuts failure');
      }
    })).toThrow(step === 'verification' ? 'Published shortcut mismatch' : 'injected ' + step + ' failure');
    expect(fs.readFileSync(pointer, 'utf8')).toBe(originalPointer);
    expect(fs.realpathSync(appPath)).toBe(fs.realpathSync(originalTarget));
    expect(fs.readFileSync(link, 'utf8')).toBe('original-shortcut-bytes');
    expect(fs.existsSync(path.join(brand, '轻说.lnk'))).toBe(false);
    expect(fs.existsSync(path.join(brand, 'shortcuts.json'))).toBe(false);
    expect(order).toEqual(step === 'switch' ? ['switch'] : ['switch', 'shortcuts']);
  }));
});
