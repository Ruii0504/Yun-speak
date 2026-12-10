import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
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
    if (fs.existsSync(app) && fs.lstatSync(app).isSymbolicLink()) fs.rmdirSync(app);
    fs.rmSync(temp, { recursive: true, force: true });
  });
}
function fixturePruner(brand: string, junction?: string) {
  const script = require.resolve('../../scripts/prune-runtimes.cjs');
  const module = { exports: {} as { pruneRuntimes: (options: { yes: boolean }) => Promise<void> } };
  runInNewContext(fs.readFileSync(script, 'utf8'), {
    module, console, process,
    require: (id: string) => id === './switch-runtime.cjs' ? {
      brand,
      runtimeDirectories: () => fs.readdirSync(brand).filter(name => runtimePattern.test(name)),
      pointerTarget: () => path.resolve(brand, fs.readFileSync(path.join(brand, 'current-exe.txt'), 'utf8').trim()),
      junctionTarget: () => junction
    } : require(id)
  }, { filename: script });
  return module.exports.pruneRuntimes;
}
describe('real deletion in temporary fixtures', () => {
  it('deletes the fourth directory and preserves newest three', () => withFixture(async (_temp, brand, names) => {
    await fixturePruner(brand)({ yes: true });
    expect(fs.existsSync(path.join(brand, names[3]))).toBe(false);
    expect(fs.readdirSync(brand).filter(name => runtimePattern.test(name)).sort()).toEqual(names.slice(0, 3).sort());
  }));
  it.each(['pointer', 'junction'])('refuses all deletion for protected old %s', protection => withFixture(async (_temp, brand, names) => {
    if (protection === 'pointer') fs.writeFileSync(path.join(brand, 'current-exe.txt'), path.join(names[3], 'win-unpacked/Qingshuo.exe'));
    await expect(fixturePruner(brand, protection === 'junction' ? path.join(brand, names[3], 'win-unpacked') : undefined)({ yes: true })).rejects.toThrow('Refusing to prune');
    expect(fs.readdirSync(brand).filter(name => runtimePattern.test(name)).sort()).toEqual(names.slice().sort());
  }));
});
const { publishRuntime } = require('../../scripts/publish-runtime.cjs');
describe('publication rollback with real temporary junctions', () => {
  it.each(['switch', 'shortcuts'])('restores exact pointer and shortcut bytes on %s failure', step => withFixture((temp, brand, names) => {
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
        fs.rmdirSync(appPath); fs.symlinkSync(path.join(brand, names[0], 'win-unpacked'), appPath, 'junction');
        if (step === 'switch') throw new Error('injected switch failure');
      },
      writeShortcuts: () => {
        order.push('shortcuts'); fs.writeFileSync(link, 'partial-new-shortcut');
        fs.writeFileSync(path.join(temp, '轻说-上一版.lnk'), 'new-file');
        fs.writeFileSync(path.join(brand, 'shortcuts.json'), 'partial-metadata');
        throw new Error('injected shortcuts failure');
      }
    })).toThrow('injected ' + step + ' failure');
    expect(fs.readFileSync(pointer, 'utf8')).toBe(originalPointer);
    expect(fs.realpathSync(appPath)).toBe(fs.realpathSync(originalTarget));
    expect(fs.readFileSync(link, 'utf8')).toBe('original-shortcut-bytes');
    expect(fs.existsSync(path.join(temp, '轻说-上一版.lnk'))).toBe(false);
    expect(fs.existsSync(path.join(brand, 'shortcuts.json'))).toBe(false);
    expect(order).toEqual(step === 'switch' ? ['switch'] : ['switch', 'shortcuts']);
  }));
});
