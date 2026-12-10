const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'build/icon-manifest.json'), 'utf8'));
assert.equal(digest(fs.readFileSync(path.join(root, manifest.source))), manifest.sourceSha256, 'Authoritative SVG changed since icon generation');
for (const [name, entry] of Object.entries(manifest.files)) assert.equal(digest(fs.readFileSync(path.join(root, 'build', name))), entry.sha256, name);
const ico = fs.readFileSync(path.join(root, 'build/icon.ico'));
assert.equal(ico.readUInt16LE(2), 1); assert.equal(ico.readUInt16LE(4), manifest.icoSizes.length);
const pngs = manifest.icoSizes.map((size, i) => {
  const at = 6 + i * 16; assert.equal(ico[at] || 256, size);
  const png = ico.subarray(ico.readUInt32LE(at + 12), ico.readUInt32LE(at + 12) + ico.readUInt32LE(at + 8));
  assert.equal(png.readUInt32BE(16), size); assert.equal(png.readUInt32BE(20), size);
  return png;
});
const relativeExe = fs.readFileSync(path.join(root, 'build/brand/current-exe.txt'), 'utf8').trim();
const exeArg = process.argv.indexOf('--exe');
const exe = exeArg >= 0 ? path.resolve(process.argv[exeArg + 1]) : path.resolve(root, 'build/brand', relativeExe);
const { NtExecutable, NtExecutableResource, Resource } = require('resedit');
const resources = NtExecutableResource.from(NtExecutable.from(fs.readFileSync(exe)));
const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
assert.equal(groups.length, 1, 'Unexpected executable icon groups');
const embedded = groups[0].getIconItemsFromEntries(resources.entries);
assert.equal(embedded.length, pngs.length);
embedded.forEach((item, i) => assert.deepEqual(Buffer.from(item.bin), pngs[i], 'EXE icon must equal generated source icon at ' + manifest.icoSizes[i]));
const version = Resource.VersionInfo.fromEntries(resources.entries)[0];
const strings = version.getStringValues(version.getAllLanguagesForStringValues()[0]);
assert.equal(strings.ProductName, '轻说');
const asar = require('@electron/asar');
const archive = path.join(path.dirname(exe), 'resources/app.asar');
const extract = name => asar.extractFile(archive, path.normalize(name));
const appPackage = JSON.parse(extract('package.json').toString());
assert.equal(appPackage.main, 'scripts/launch-qingshuo.cjs');
for (const name of ['scripts/app-icon.cjs', 'scripts/launch-qingshuo.cjs', 'scripts/verify-running-brand.cjs', 'build/icon.png', 'build/icon.ico', 'build/tray-icon.png', 'build/tray-icon@2x.png']) {
  assert.equal(digest(extract(name)), digest(fs.readFileSync(path.join(root, name))), name + ' must match current source');
}
assert.equal(digest(fs.readFileSync(path.join(path.dirname(exe), 'resources/LICENSE.THIRD-PARTY.txt'))), digest(fs.readFileSync(path.join(root, '../LICENSE'))), 'Upstream product license must be preserved');
const runtimeFiles = fs.readdirSync(path.dirname(exe));
assert(runtimeFiles.some(name => /^LICENSE/i.test(name)), 'Electron licenses missing');
assert(runtimeFiles.includes('LICENSES.chromium.html'), 'Chromium licenses missing');
const inputPath = path.join(root, 'build/brand-verification/final-build.json');
let inputOutVerified = false;
if (fs.existsSync(inputPath)) {
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  for (const [name, hash] of Object.entries(input.outFileHashes)) assert.equal(digest(extract('out/' + name)), hash, 'Validated out must be packaged unchanged: ' + name);
  inputOutVerified = true;
}
const report = {ok: true, inputOutVerified, exeSha256: digest(fs.readFileSync(exe)), source: manifest.source, sourceSha256: manifest.sourceSha256, icoSizes: manifest.icoSizes, exe, exeIconFramesMatchSource: true, version: strings, packagedEntry: appPackage.main, upstreamLicensePreserved: true, electronAndChromiumLicensesPreserved: true};
const output = path.join(root, 'build/brand-verification'); fs.mkdirSync(output, {recursive: true});
report.exeResourceFrameFiles = embedded.map((item, i) => {
  const file = path.join(output, 'exe-resource-icon-' + manifest.icoSizes[i] + '.png');
  fs.writeFileSync(file, Buffer.from(item.bin)); return file;
});
fs.writeFileSync(path.join(output, 'asset-checks.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
