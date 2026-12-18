// Offline: node scripts/phone-resampler.test.cjs (from the relay directory).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const sourcePath = path.join(__dirname, '../src/phone-resampler.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const exportsObject = {};
vm.runInNewContext(outputText, { exports: exportsObject }, { filename: sourcePath });
// Execute the actual concatenated script in a fresh realm, with no worklet,
// DOM, Node globals, or dependency injection inside the DSP source.
const PhoneResampler = vm.runInNewContext(
  exportsObject.PHONE_RESAMPLER_SOURCE + '\nPhoneResampler;', {}, { filename: 'phone-resampler.worklet.js' },
);

const OUTPUT_RATE = 16000;
const outputLength = (length, rate) => Math.round(length * OUTPUT_RATE / rate);

function resample(rate, input, pattern = [128], reuse = false) {
  const resampler = new PhoneResampler(rate);
  const samples = [];
  const emit = sample => samples.push(sample);
  const scratch = reuse ? new Float32Array(Math.max(...pattern)) : null;
  for (let start = 0, block = 0; start < input.length; block++) {
    const data = input.subarray(start, start + pattern[block % pattern.length]);
    if (scratch) {
      scratch.set(data);
      resampler.push(scratch.subarray(0, data.length), emit);
      scratch.fill(NaN); // A worklet's input buffers may be reused immediately.
    } else {
      resampler.push(data, emit);
    }
    start += data.length;
    assert.ok(samples.length <= outputLength(start, rate), 'push emitted beyond the rounded duration');
  }
  const streamed = samples.length;
  resampler.finish(emit);
  resampler.finish(() => assert.fail('repeated finish emitted a sample'));
  assert.equal(samples.length, outputLength(input.length, rate), `${rate} Hz, ${input.length} inputs`);
  return { samples, streamed };
}

test('raw capture retains the exact final partial packet across native rates', () => {
  for (const [rate, tail] of [[16000, 43], [44100, 16], [48000, 14]]) {
    const input = sine(rate, 1000, rate / 25 + 43);
    const { samples } = resample(rate, input, [33, 128, 71, 3], true);
    assert.equal(samples.length, 2 * 320 + tail);
    assert.deepEqual(samples, resample(rate, input, [input.length]).samples);
  }
});

function sine(rate, hz, length) {
  const omega = 2 * Math.PI * hz / rate;
  return Float32Array.from({ length }, (_, i) => 0.8 * Math.sin(omega * i + 0.37));
}

function rms(values, start = 0, end = values.length) {
  let energy = 0;
  for (let i = start; i < end; i++) energy += values[i] ** 2;
  return Math.sqrt(energy / (end - start));
}

const gainDb = (output, input) => 20 * Math.log10(output / input);

test('16 kHz bypass is immediate and bit-exact; finish seals the instance', () => {
  const resampler = new PhoneResampler(16000);
  const input = Float32Array.of(-0, 0, -1, 1, 1.125, -0.005, 1e-42);
  const samples = [];
  const emit = sample => samples.push(sample);
  resampler.push(input.subarray(0, 2), emit);
  assert.deepEqual(samples, Array.from(input.subarray(0, 2)));
  resampler.push(new Float32Array(0), emit);
  resampler.push(input.subarray(2), emit);
  resampler.finish(emit);
  resampler.finish(emit);
  assert.deepEqual(samples, Array.from(input));
  assert.throws(() => resampler.push(input, emit), /already finished/);
});

test('empty and short recordings round exactly, without silence or a filter drain', () => {
  for (const rate of [16000, 16000.125, 22050, 32000, 44100, 47999, 48000, 48000.5, 88200, 96000, 192000, 384000]) {
    const lookahead = rate === 16000 ? 0 : Math.ceil(rate * 0.003);
    for (const length of new Set([0, 1, 2, 3, 4, 7, 11, 12, 13, 19, 127, 128, lookahead, lookahead + 1, lookahead + 2])) {
      const input = new Float32Array(length).fill(-0.625);
      const { samples, streamed } = resample(rate, input, [1, 3, 2, 128]);
      if (length <= lookahead) assert.equal(streamed, 0, 'produced before real lookahead was available');
      for (const sample of samples) {
        assert.ok(Math.abs(sample - input[0]) <= 1e-7, `${rate} Hz: DC changed at an edge`);
      }
    }
  }
  for (const invalid of [0, 8000, 15999, 384001, NaN, Infinity]) {
    assert.throws(() => new PhoneResampler(invalid), { name: 'RangeError' });
  }
  const sealed = new PhoneResampler(48000);
  sealed.finish(() => assert.fail('empty recording emitted a sample'));
  assert.throws(() => sealed.push(Float32Array.of(0.5), () => {}), /already finished/);
});

test('worklet-sized, irregular/reused, and oversized chunks give identical float32 output', () => {
  let seed = 0x1234abcd;
  const input = Float32Array.from({ length: 18133 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x80000000 - 1;
  });
  for (const rate of [16000, 22050, 44100, 48000, 47999, 48000.5, 88200, 96000]) {
    const one = resample(rate, input, [input.length]);
    const normal = resample(rate, input);
    const irregular = resample(rate, input, [1, 0, 127, 3, 1025, 5, 256, 2], true);
    assert.deepEqual(normal, one, `${rate} Hz: worklet block boundaries changed output`);
    assert.deepEqual(irregular, one, `${rate} Hz: irregular/reused blocks changed output`);
    assert.ok(one.streamed >= one.samples.length - 49, 'unexpectedly large buffered tail');
    if (rate > OUTPUT_RATE) assert.ok(one.streamed < one.samples.length, 'test did not exercise the tail');
    for (const value of one.samples) {
      assert.ok(Number.isFinite(value));
      assert.equal(Math.fround(value), value);
    }
  }
});

test('long-running non-integer conversion ratio has no count drift or history growth', () => {
  const rate = 44100;
  const length = 47 * rate + 37;
  const resampler = new PhoneResampler(rate);
  const history = resampler.history;
  const kernel = resampler.kernel;
  const block = new Float32Array(128).fill(0.3125);
  let count = 0;
  let maxError = 0;
  const emit = value => {
    count++;
    maxError = Math.max(maxError, Math.abs(value - block[0]));
  };
  for (let start = 0; start < length; start += block.length) {
    const used = Math.min(block.length, length - start);
    resampler.push(used === block.length ? block : block.subarray(0, used), emit);
    const target = outputLength(start + used, rate);
    assert.ok(count <= target && count >= target - 49, 'streaming count drifted outside the lookahead');
  }
  resampler.finish(emit);
  assert.equal(count, outputLength(length, rate));
  assert.ok(maxError <= 1e-7, 'DC changed during sustained streaming');
  assert.equal(resampler.history, history);
  assert.equal(resampler.kernel, kernel);
});

test('1 kHz waveform alignment, 6 kHz gain, and >=40 dB stopband 7.5 kHz to input Nyquist', t => {
  const edge = 64; // 4 ms at 16 kHz: excludes FIR startup/tail extension.
  for (const rate of [16000.125, 22050, 44100, 48000, 47999, 48000.5, 88200, 96000]) {
    const length = Math.round(rate * 0.12);
    const measurePassband = hz => {
      const { samples } = resample(rate, sine(rate, hz, length));
      const expected = sine(OUTPUT_RATE, hz, samples.length);
      const end = samples.length - edge;
      const db = gainDb(rms(samples, edge, end), rms(expected, edge, end));
      const error = rms(samples.map((value, i) => value - expected[i]), edge, end);
      assert.ok(Math.abs(db) <= 0.02, `${rate} Hz at ${hz} Hz: ${db} dB`);
      if (hz === 1000) assert.ok(error <= 1e-4, `${rate} Hz: 1 kHz waveform RMS error ${error}`);
      return db;
    };
    const gain1k = measurePassband(1000);
    const gain6k = measurePassband(6000);
    const nyquist = rate / 2;
    const stopFrequencies = new Set([7500, nyquist - 17, nyquist]);
    for (let hz = 7525; hz <= Math.min(8500, nyquist); hz += 25) stopFrequencies.add(hz);
    for (let hz = 9000; hz < nyquist; hz += 1000) stopFrequencies.add(hz);
    let worst = -Infinity;
    let worstHz;
    for (const hz of stopFrequencies) {
      const input = sine(rate, hz, length);
      const { samples } = resample(rate, input);
      const db = gainDb(rms(samples, edge, samples.length - edge), rms(input));
      if (db > worst) { worst = db; worstHz = hz; }
    }
    assert.ok(worst <= -40, `${rate} Hz: worst stopband ${worst} dB at ${worstHz} Hz`);
    t.diagnostic(`${rate} Hz: 1 kHz ${gain1k.toFixed(4)} dB, 6 kHz ${gain6k.toFixed(4)} dB, `
      + `worst stopband ${worst.toFixed(1)} dB at ${worstHz} Hz (${stopFrequencies.size} tones)`);
  }
});
