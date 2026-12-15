import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { buildModel, createView } from '../../src/core/model.js';

const makeModel = () => buildModel({ items: [{ n: 1 }, {}], empty: [] });

function checkRows(view, expected) {
  assert.equal(view.rowCount(), expected.length);
  for (const [index, [nodeId, depth, closing = false]] of expected.entries()) {
    assert.deepEqual(view.rowAt(index), { nodeId, depth, closing });
    if (!closing) assert.equal(view.indexOfNode(nodeId), index);
  }
}

test('expanded rows have matching closing rows except for empty containers', () => {
  checkRows(createView(makeModel()), [
    [0, 0], [1, 1], [2, 2], [3, 3], [2, 2, true], [4, 2],
    [1, 1, true], [5, 1], [0, 0, true],
  ]);
  for (const value of [{}, [], null]) {
    checkRows(createView(buildModel(value)), [[0, 0]]);
  }
});

test('expandDepth controls initial expansion and row operations update visibility', () => {
  const model = makeModel();
  const view = createView(model, { expandDepth: 1 });
  assert.equal(view.isExpanded(0), true);
  assert.equal(view.isExpanded(1), false);
  checkRows(view, [[0, 0], [1, 1], [5, 1], [0, 0, true]]);
  assert.equal(view.indexOfNode(2), -1);

  view.toggle(1);
  assert.equal(view.isExpanded(1), true);
  checkRows(view, [[0, 0], [1, 1], [2, 2], [4, 2], [1, 1, true], [5, 1], [0, 0, true]]);
  view.expand(2);
  assert.equal(view.indexOfNode(3), 3);
  view.collapse(2);
  assert.equal(view.isExpanded(2), false);
  assert.equal(view.indexOfNode(3), -1);
  view.toggle(1);
  assert.equal(view.isExpanded(1), false);
  assert.equal(view.indexOfNode(4), -1);
  checkRows(createView(model, { expandDepth: 0 }), [[0, 0]]);
});

test('collapseAll includes the root and expandTo opens only the necessary ancestors', () => {
  const view = createView(makeModel());
  view.collapseAll();
  for (const id of [0, 1, 2, 4, 5]) assert.equal(view.isExpanded(id), false);
  checkRows(view, [[0, 0]]);
  assert.equal(view.indexOfNode(3), -1);
  view.expandTo(2);
  assert.equal(view.isExpanded(0), true);
  assert.equal(view.isExpanded(1), true);
  assert.equal(view.isExpanded(2), false);
  assert.equal(view.indexOfNode(2), 2);
  view.expandTo(3);
  assert.equal(view.indexOfNode(3), 3);
  view.collapseAll();
  view.expandAll();
  assert.equal(view.rowCount(), 9);
  assert.equal(view.indexOfNode(5), 7);
});

test('collapsing and expanding a 500k-node root takes under 200 ms', () => {
  const model = buildModel(Array.from({ length: 166_666 }, (_, n) => ({ a: n, b: null })).concat(0));
  assert.equal(model.size, 500_000);
  const view = createView(model);
  const expandedRows = view.rowCount();
  const start = performance.now();
  view.collapse(0);
  const collapsedRows = view.rowCount();
  view.expand(0);
  const elapsed = performance.now() - start;
  assert.equal(collapsedRows, 1);
  assert.equal(expandedRows, 666_667);
  assert.equal(view.rowCount(), expandedRows);
  assert.ok(elapsed < 200, `root collapse and expand took ${elapsed.toFixed(1)} ms`);
});
