'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const { desktop, fromDesktop, testRoot, readWav, wav } = require('./core.cjs');

const DEFAULT_ROOT = path.join(testRoot, '轻说新录音-2026-12-08');
const VARIANTS = [
  { id: 'fixed16', mode: 'highpass-fixed', streaming: false, fixedGainDb: 16, reference: 'stream-replica.wav' },
  { id: 'adaptive-offline', mode: 'highpass-gain', streaming: false, reference: 'highpass-gain.wav' },
  { id: 'adaptive-streaming', mode: 'highpass-gain', streaming: true, reference: 'highpass-gain-streaming.wav' },
  { id: 'candidate-v1', mode: 'adaptive', streaming: false },
];

// The adaptive evaluation set is opt-in so the existing four-variant command
// keeps its previous output and reference-validation behavior.
const VARIANT_SETS = {
  default: VARIANTS,
  'adaptive-eval': [
    { id: 'base-fixed16', source: 'fixed16.wav' },
    { id: 'adapt26-null', mode: 'adaptive', streaming: false, adaptiveOptions: { targetDbfs: -26, noiseCeilingDbfs: null } },
    { id: 'adapt24-null', mode: 'adaptive', streaming: false, adaptiveOptions: { targetDbfs: -24, noiseCeilingDbfs: null } },
    { id: 'adapt26-stream', mode: 'adaptive', streaming: true, adaptiveOptions: { targetDbfs: -26, noiseCeilingDbfs: null } },
  ],
};

// Load only the local DSP source and its relative imports, in memory. No Electron,
// native bundler, temporary executable files, settings access or recognition calls.
function loadQuietAudio() {
  const ts = fromDesktop('typescript');
  function load(filename) {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    compileFunction(outputText, ['exports', 'require'], { filename })(exports, specifier => {
      if (!specifier.startsWith('.')) throw Error(`预期为本地音频模块，收到 ${specifier}`);
      return load(path.resolve(path.dirname(filename), specifier + '.ts'));
    });
    return exports;
  }
  return load(path.join(desktop, 'src/main/quiet-audio.ts'));
}

function comparePcm(actual, expected) {
  const common = Math.min(actual.length, expected.length);
  let differingSamples = Math.abs(actual.length - expected.length);
  let firstDifference = null;
  for (let i = 0; i < common; i++) {
    if (actual[i] !== expected[i]) {
      differingSamples++;
      firstDifference ??= i;
    }
  }
  if (actual.length !== expected.length) firstDifference ??= common;
  return { equal: differingSamples === 0, differingSamples, firstDifference };
}

function listRecordings(root) {
  if (fs.existsSync(path.join(root, 'raw.wav'))) return [root];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'raw.wav')))
    .map(entry => path.join(root, entry.name)).sort();
}

function parseDbfs(value, label) {
  if (value === undefined || value === '' || !Number.isFinite(Number(value))) throw Error(`${label} \u5fc5\u987b\u662f\u6709\u9650\u6570\u5b57`);
  return Number(value);
}

function parseAdaptiveOptions(args) {
  const options = {};
  const positional = [];
  const names = new Map([
    ['--adaptive-target-dbfs', 'targetDbfs'],
    ['--adaptive-noise-ceiling-dbfs', 'noiseCeilingDbfs'],
    ['--adaptive-max-gain-db', 'maxGainDb'],
  ]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--validate-references') continue;
    const equals = arg.indexOf('=');
    const name = equals >= 0 ? arg.slice(0, equals) : arg;
    const key = names.get(name);
    if (!key) {
      if (arg.startsWith('--')) throw Error(`\u672a\u77e5\u53c2\u6570 ${arg},\u4f7f\u7528 --help \u67e5\u770b\u7528\u6cd5`);
      positional.push(arg);
      continue;
    }
    const value = equals >= 0 ? arg.slice(equals + 1) : args[++i];
    if (value === undefined) throw Error(`${name} \u7f3a\u5c11\u503c`);
    if (key === 'noiseCeilingDbfs' && value.toLowerCase() === 'null') options[key] = null;
    else options[key] = parseDbfs(value, name);
  }
  return { positional, options };
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('node tools/quiet-lab/render-variants.cjs [\u5f55\u97f3\u76ee\u5f55] [\u8f93\u51fa\u76ee\u5f55] [--validate-references] [--variant-set=adaptive-eval] [\u5b9e\u9a8c\u53c2\u6570]');
    console.log(`\u9ed8\u8ba4\u8bfb\u53d6 ${DEFAULT_ROOT},\u5728\u6bcf\u4efd raw.wav \u65c1\u751f\u6210\u6216\u66f4\u65b0\u56db\u4e2a\u53d8\u4f53\u3002`);
    console.log('  --variant-set=adaptive-eval \u751f\u6210 base-fixed16\u3001adapt26-null\u3001adapt24-null\u3001adapt26-stream\uff1b\u9ed8\u8ba4\u96c6\u5408\u4e0d\u53d8\u3002');
    console.log('\u5b9e\u9a8c\u53c2\u6570\u53ea\u4f5c\u7528\u4e8e adaptive \u53d8\u4f53\uff0c\u7f3a\u7701\u503c\u4fdd\u6301\u751f\u4ea7\u5019\u9009\u503c\u3002');
    console.log('  --adaptive-target-dbfs=<dBFS>');
    console.log('  --adaptive-noise-ceiling-dbfs=<dBFS|null>');
    console.log('  --adaptive-max-gain-db=<dB>');
    return;
  }
  const validate = args.includes('--validate-references');
  let variantSetName = 'default';
  const filteredArgs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--variant-set') {
      variantSetName = args[++i];
      if (!variantSetName) throw Error('--variant-set requires a value');
    } else if (arg.startsWith('--variant-set=')) {
      variantSetName = arg.slice('--variant-set='.length);
    } else {
      filteredArgs.push(arg);
    }
  }
  const variants = VARIANT_SETS[variantSetName];
  if (!variants) throw Error(`Unknown variant set ${variantSetName}`);
  const { positional, options } = parseAdaptiveOptions(filteredArgs);
  if (positional.length > 2) throw Error('\u53c2\u6570\u9519\u8bef\uff0c\u4f7f\u7528 --help \u67e5\u770b\u7528\u6cd5');
  const inputRoot = path.resolve(positional[0] || DEFAULT_ROOT);
  const outputRoot = path.resolve(positional[1] || inputRoot);
  const recordings = listRecordings(inputRoot);
  if (!recordings.length) throw Error(`\u672a\u627e\u5230 raw.wav,\u76ee\u5f55\u4e3a ${inputRoot}`);
  const { renderQuietAudio } = loadQuietAudio();
  const adaptiveOptions = Object.keys(options).length ? options : undefined;
  let comparisons = 0, differences = 0;
  const adaptiveEvalLayout = variantSetName === 'adaptive-eval';
  for (const dir of recordings) {
    const raw = readWav(fs.readFileSync(path.join(dir, 'raw.wav')));
    const target = adaptiveEvalLayout ? outputRoot : path.join(outputRoot, path.relative(inputRoot, dir));
    fs.mkdirSync(target, { recursive: true });
    const recordingId = path.basename(dir).slice(0, 8);
    for (const variant of variants) {
      const { id, mode, streaming, fixedGainDb, reference, source, adaptiveOptions: variantAdaptiveOptions } = variant;
      const output = adaptiveEvalLayout
        ? path.join(outputRoot, id, recordingId + '.wav')
        : path.join(target, id + '.wav');
      fs.mkdirSync(path.dirname(output), { recursive: true });
      let row;
      if (source) {
        const sourcePath = path.join(dir, source);
        if (!fs.existsSync(sourcePath)) throw Error(`${dir} is missing ${source}`);
        fs.copyFileSync(sourcePath, output);
        const pcm = readWav(fs.readFileSync(output));
        row = { recording: path.basename(dir), variant: id, source: sourcePath, samples: pcm.length, output };
      } else {
        const renderArgument = mode === 'adaptive' ? (variantAdaptiveOptions ?? adaptiveOptions) : fixedGainDb;
        const { frames, ...stats } = renderQuietAudio([raw], mode, streaming, renderArgument);
        const pcm = new Int16Array(raw.length);
        let offset = 0;
        for (const frame of frames) { pcm.set(frame, offset); offset += frame.length; }
        if (offset !== raw.length) throw Error(`${dir}/${id} sample count mismatch: actual ${offset}, expected ${raw.length}`);
        fs.writeFileSync(output, wav(pcm));
        row = { recording: path.basename(dir), variant: id, samples: offset, ...stats, output };
      }
      if (validate && reference) {
        row.reference = path.join(dir, reference);
        row.comparison = comparePcm(readWav(fs.readFileSync(output)), readWav(fs.readFileSync(row.reference)));
        comparisons++;
        differences += row.comparison.differingSamples;
      }
      console.log(JSON.stringify(row));
    }
  }
  console.error(`recordings=${recordings.length} wav=${recordings.length * variants.length} comparisons=${comparisons} differingSamples=${differences} variantSet=${variantSetName}`);
  if (differences) process.exitCode = 2;
}

module.exports = { DEFAULT_ROOT, VARIANTS, VARIANT_SETS, loadQuietAudio, comparePcm, listRecordings, main };

if (require.main === module) main(process.argv.slice(2));
