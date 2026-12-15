import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel } from '../../src/core/model.js';
import { copyText, formatPath, pathOf } from '../../src/core/path.js';

test('pathOf preserves string keys and numeric indices from root to leaf', () => {
  const model = buildModel([{ 'a b': { '0': null } }]);
  assert.deepEqual(pathOf(model, 0), []);
  assert.deepEqual(pathOf(model, 1), [0]);
  assert.deepEqual(pathOf(model, 3), [0, 'a b', '0']);
});

test('formats identifier keys, bracket-quoted keys and leading array indices', () => {
  for (const [path, expected] of [
    [[], ''],
    [['data', 'items', 2, 'name'], 'data.items[2].name'],
    [['data', 'a b', 'x-y'], 'data["a b"]["x-y"]'],
    [[0, 'id'], '[0].id'],
    [['0', '', '_id', '$data'], '["0"][""]._id.$data'],
    [['a"b', 'c\nd'], '["a\\"b"]["c\\nd"]'],
  ]) {
    assert.equal(formatPath(path), expected);
  }
});

test('copyText returns plain primitives and two-space JSON for containers', () => {
  const value = { items: ['a"b\n', -1.5, true, false, null, {}, []] };
  const model = buildModel(value);
  const expected = [
    JSON.stringify(value, null, 2), JSON.stringify(value.items, null, 2),
    'a"b\n', '-1.5', 'true', 'false', 'null', '{}', '[]',
  ];
  for (const [id, text] of expected.entries()) assert.equal(copyText(model, id), text);
});
