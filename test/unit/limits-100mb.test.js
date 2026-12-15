import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../../src/core/features.js';
import { FREE_MAX_BYTES, chooseMode } from '../../src/core/limits.js';

const MiB = 1024 * 1024;
const cap = 100 * MiB;

test('the free cap is 100 MiB', () => {
  assert.equal(FREE_MAX_BYTES, cap);
});

for (const size of [60 * MiB, cap]) {
  test(`${size / MiB} MiB uses tree mode`, () => {
    assert.equal(chooseMode(size, createRegistry()), 'tree');
  });
}

test('one byte over 100 MiB requires hugeFile for Pro mode', () => {
  const registry = createRegistry();
  assert.equal(chooseMode(cap + 1, registry), 'raw-too-large');
  registry.register('hugeFile', {});
  assert.equal(chooseMode(cap + 1, registry), 'pro-huge');
});
