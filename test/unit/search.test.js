import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../src/core/model.js';
import { search } from '../../src/core/search.js';

const model = buildModel({
  NeedleGroup: { label: 'needle', Needle: 'NEEDLE' },
  values: [27.5, true, false, null, 'Needle', 'word'],
});

test('matches object keys and primitive values once each in document order', () => {
  assert.deepEqual(search(model, 'nEeDlE'), [1, 2, 3, 9]);
  assert.deepEqual(search(model, '27.5'), [5]);
  assert.deepEqual(search(model, 'TRUE'), [6]);
  assert.deepEqual(search(model, 'false'), [7]);
  assert.deepEqual(search(model, 'null'), [8]);
  assert.deepEqual(search(model, '5'), [5]);
  assert.deepEqual(search(model, '0'), []);
});

test('supports case-sensitive matches and returns no results for empty or absent queries', () => {
  assert.deepEqual(search(model, 'needle', { caseSensitive: true }), [2]);
  assert.deepEqual(search(model, 'Needle', { caseSensitive: true }), [1, 3, 9]);
  assert.deepEqual(search(model, ''), []);
  assert.deepEqual(search(model, 'missing'), []);
});
