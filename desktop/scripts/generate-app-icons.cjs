// Rasterize the authoritative SVG; never redraw or recolor the product mark.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'src/renderer/src/assets/logo.svg');
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
async function main() {
  const arg = process.argv.indexOf('--sharp');
  const modulePath = arg >= 0 ? process.argv[arg + 1] : process.env.QINGSHUO_SHARP_MODULE;
  let sharp;
  try { sharp = require(modulePath ? path.resolve(modulePath) : 'sharp'); }
  catch { throw new Error('Use an already installed sharp module: node scripts/generate-app-icons.cjs --sharp <absolute module directory>. No dependencies are downloaded.'); }
  const svg = await fs.readFile(source);
  const render = size => sharp(svg, { density: 600 }).resize(size, size).png().toBuffer();
  const icons = await Promise.all(sizes.map(render));
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const at = 6 + i * 16;
    header[at] = size === 256 ? 0 : size; header[at + 1] = header[at];
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(icons[i].length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += icons[i].length;
  });
  const icnsTypes = [[16, 'icp4'], [32, 'icp5'], [64, 'icp6'], [128, 'ic07'], [256, 'ic08'], [512, 'ic09'], [1024, 'ic10']];
  const chunks = await Promise.all(icnsTypes.map(async ([size, type]) => {
    const png = await render(size); const entry = Buffer.alloc(8);
    entry.write(type); entry.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([entry, png]);
  }));
  const icnsHeader = Buffer.alloc(8); icnsHeader.write('icns');
  icnsHeader.writeUInt32BE(8 + chunks.reduce((n, b) => n + b.length, 0), 4);
  await fs.mkdir(path.join(root, 'build'), { recursive: true });
  const output = new Map([
    ['icon.png', await render(1024)], ['icon.ico', Buffer.concat([header, ...icons])],
    ['icon.icns', Buffer.concat([icnsHeader, ...chunks])],
    ['tray-icon.png', icons[0]], ['tray-icon@2x.png', icons[3]],
  ]);
  for (const [name, data] of output) await fs.writeFile(path.join(root, 'build', name), data);
  await fs.writeFile(path.join(root, 'build/icon-manifest.json'), JSON.stringify({
    source: 'src/renderer/src/assets/logo.svg', sourceSha256: crypto.createHash('sha256').update(svg).digest('hex'),
    renderer: 'sharp ' + sharp.versions.sharp, icoSizes: sizes,
    files: Object.fromEntries([...output].map(([name, data]) => [name, { bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') }]))
  }, null, 2) + '\n');
  console.log('Generated product PNG / multi-size ICO / ICNS / 1x and 2x tray icons from ' + source);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
