import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../src/core/model.js';

test('assigns pre-order IDs and exposes node metadata', () => {
  const model = buildModel({ items: ['text', { count: 3 }, true, null], empty: {} });
  const expected = [
    ['object', null, -1, 0, [1, 7], undefined],
    ['array', 'items', 0, 1, [2, 3, 5, 6], undefined],
    ['string', 0, 1, 2, [], 'text'],
    ['object', 1, 1, 2, [4], undefined],
    ['number', 'count', 3, 3, [], 3],
    ['boolean', 2, 1, 2, [], true],
    ['null', 3, 1, 2, [], null],
    ['object', 'empty', 0, 1, [], undefined],
  ];
  assert.equal(model.size, expected.length);
  for (const [id, metadata] of expected.entries()) {
    assert.deepEqual([
      model.type(id), model.key(id), model.parent(id), model.depth(id),
      model.children(id), model.value(id),
    ], metadata, `node ${id}`);
    assert.equal(model.childCount(id), metadata[4].length);
  }
});

test('a primitive can be the root node', () => {
  const model = buildModel(false);
  assert.equal(model.size, 1);
  assert.equal(model.type(0), 'boolean');
  assert.equal(model.key(0), null);
  assert.equal(model.parent(0), -1);
  assert.equal(model.depth(0), 0);
  assert.equal(model.value(0), false);
});
