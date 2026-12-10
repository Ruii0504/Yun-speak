const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const imageDir = path.resolve(process.argv[2] || __dirname);

(async () => {
  const files = (await fs.readdir(imageDir)).filter(n => /^0[1-6]-.*\.png$/.test(n)).sort();
  if (files.length !== 6) throw new Error('Expected six numbered logo PNGs in ' + imageDir);
  const thumbs = await Promise.all(files.map(async (n, i) => ({
    input: await sharp(path.join(imageDir, n)).resize(32, 32).png().toBuffer(),
    left: i * 64 + 16,
    top: 16
  })));
  const strip = await sharp({ create: { width: 384, height: 64, channels: 4, background: '#2545FF' } })
    .composite(thumbs).png().toBuffer();
  await sharp(strip).resize(1536, 256, { kernel: 'nearest' }).png().toFile(path.join(imageDir, 'small-size-check.png'));
  console.log('Checked six 32 px thumbnails.');
})().catch(e => { console.error(e); process.exitCode = 1; });
