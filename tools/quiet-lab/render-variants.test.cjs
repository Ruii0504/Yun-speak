'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { VARIANT_SETS, loadQuietAudio } = require('./render-variants.cjs');

test('adaptive-eval includes the fixed baseline and the new adaptive streaming executor', () => {
  assert.deepEqual(VARIANT_SETS['adaptive-eval'].map(({ id }) => id), [
    'base-fixed16', 'adapt26-null', 'adapt24-null', 'adapt26-stream',
  ]);
  assert.deepEqual(VARIANT_SETS['adaptive-eval'][3], {
    id: 'adapt26-stream', mode: 'adaptive', streaming: true,
    adaptiveOptions: { targetDbfs: -26, noiseCeilingDbfs: null },
  });
  assert.deepEqual(VARIANT_SETS.default.map(({ id }) => id), [
    'fixed16', 'adaptive-offline', 'adaptive-streaming', 'candidate-v1',
  ]);

  const { renderQuietAudio } = loadQuietAudio();
  const input = Int16Array.from({ length: 16000 }, (_, i) => i % 13 - 6);
  const options = { targetDbfs: -26, noiseCeilingDbfs: null };
  const offline = renderQuietAudio([input], 'adaptive', false, options).frames;
  const streaming = renderQuietAudio([input], 'adaptive', true, options).frames;
  assert.deepEqual(
    Array.from(streaming.flatMap(frame => Array.from(frame))),
    Array.from(offline.flatMap(frame => Array.from(frame))),
  );
});
