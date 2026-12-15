import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../../src/core/features.js';
import { FREE_MAX_BYTES, chooseMode } from '../../src/core/limits.js';
import { installPro } from '../../src/pro-stub/index.js';

test('registry exposes registrations by name and keeps instances independent', () => {
  const registry = createRegistry();
  const implementation = () => {};
  assert.equal(registry.has('hugeFile'), false);
  assert.equal(registry.get('hugeFile'), undefined);
  assert.deepEqual(registry.list(), []);
  registry.register('hugeFile', implementation);
  registry.register('diff', {});
  assert.equal(registry.has('hugeFile'), true);
  assert.equal(registry.get('hugeFile'), implementation);
  assert.deepEqual([...registry.list()].sort(), ['diff', 'hugeFile']);
  assert.deepEqual(createRegistry().list(), []);
});

test('chooses tree through 20 MiB and opts into huge-file support above the limit', () => {
  const registry = createRegistry();
  assert.equal(FREE_MAX_BYTES, 20 * 1024 * 1024);
  assert.equal(chooseMode(0, registry), 'tree');
  assert.equal(chooseMode(FREE_MAX_BYTES, registry), 'tree');
  registry.register('diff', {});
  assert.equal(chooseMode(FREE_MAX_BYTES + 1, registry), 'raw-too-large');
  assert.equal(chooseMode(25 * 1024 * 1024, registry), 'raw-too-large');
  registry.register('hugeFile', () => {});
  assert.equal(chooseMode(FREE_MAX_BYTES + 1, registry), 'pro-huge');
  assert.equal(chooseMode(FREE_MAX_BYTES, registry), 'tree');
});

test('free build Pro installer is a no-op', () => {
  assert.equal(typeof installPro, 'function');
  const registry = createRegistry();
  installPro(registry);
  assert.deepEqual(registry.list(), []);
  const implementation = {};
  registry.register('diff', implementation);
  installPro(registry);
  assert.deepEqual(registry.list(), ['diff']);
  assert.equal(registry.get('diff'), implementation);
});
