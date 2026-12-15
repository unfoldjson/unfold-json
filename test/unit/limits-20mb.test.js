import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../../src/core/features.js';
import { FREE_MAX_BYTES, chooseMode } from '../../src/core/limits.js';

const MiB = 1024 * 1024;
const cap = 20 * MiB;

test('the free cap is exactly 20 MiB, inclusive', () => {
  const registry = createRegistry();
  assert.equal(FREE_MAX_BYTES, cap);
  assert.equal(chooseMode(cap, registry), 'tree');
});

test('one byte over 20 MiB and a 25 MiB file use the over-cap screen in free mode', () => {
  const registry = createRegistry();
  assert.equal(chooseMode(cap + 1, registry), 'raw-too-large');
  assert.equal(chooseMode(25 * MiB, registry), 'raw-too-large');
});

test('hugeFile enables Pro mode one byte above the free cap', () => {
  const registry = createRegistry();
  registry.register('hugeFile', () => {});
  assert.equal(chooseMode(cap + 1, registry), 'pro-huge');
});
