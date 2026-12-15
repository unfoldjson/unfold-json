import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import * as models from '../../src/core/model.js';
import { parseJson } from '../../src/core/parse.js';
import { copyText } from '../../src/core/path.js';
import { search } from '../../src/core/search.js';

// Exercise today's implementation until the new entry point exists, so each
// behavior has its own diagnostic. The export itself is required below.
const fromText = text => typeof models.buildModelFromText === 'function'
  ? models.buildModelFromText(text)
  : models.buildModel(parseJson(text).value);

test('buildModelFromText exposes a source-backed model with the existing model API', () => {
  assert.equal(typeof models.buildModelFromText, 'function', 'export buildModelFromText from core/model.js');
  assert.throws(() => models.buildModelFromText('{bad}'), SyntaxError);
  const model = models.buildModelFromText('\uFEFF {"items":[42]}');
  assert.equal(model.size, 3);
  assert.deepEqual(model.children(0), [1]);
  assert.deepEqual(model.children(1), [2]);
  assert.equal(model.type(2), 'number');
  assert.equal(model.key(2), 0);
  assert.equal(model.parent(2), 1);
  assert.equal(model.depth(2), 2);
  assert.equal(model.childCount(2), 0);
  assert.equal(model.value(2), 42);
  assert.equal(models.createView(model).rowCount(), 5);
});

test('number lexemes survive primitive and ancestor copies and literal search', () => {
  const tokens = ['12345678901234567890', '1e400', '-0', '1.0',
    '0.1000000000000000055511151231257827', '7.250E+03', '1e-400'];
  const model = fromText('{"numbers":[' + tokens.join(',') + ']}');
  const [array] = model.children(0);
  const numbers = model.children(array);
  assert.deepEqual(numbers.map(id => copyText(model, id)), tokens);
  assert.deepEqual(tokens.map(token => search(model, token, { caseSensitive: true })[0]), numbers);
  assert.equal(copyText(model, array), '[\n  ' + tokens.join(',\n  ') + '\n]');
  assert.equal(copyText(model, 0), '{\n  "numbers": [\n    ' + tokens.join(',\n    ') + '\n  ]\n}');
  assert.equal(copyText(fromText('-0'), 0), '-0');
});

test('integer-like object keys keep textual order in model, copy, and search', () => {
  const model = fromText('{"b":"hit-b","2":"hit-2","1":"hit-1","01":"hit-01"}');
  const keys = ids => ids.map(id => model.key(id));
  assert.deepEqual(keys(model.children(0)), ['b', '2', '1', '01']);
  assert.deepEqual(keys(search(model, 'hit-')), ['b', '2', '1', '01']);
  assert.equal(copyText(model, 0), '{\n  "b": "hit-b",\n  "2": "hit-2",\n  "1": "hit-1",\n  "01": "hit-01"\n}');
});

test('duplicate and equivalently escaped keys remain separate members', () => {
  const model = fromText('{"a":1,"a":2,"\\u0061":3,"inner":{"a":4,"a":5}}');
  const children = model.children(0);
  assert.deepEqual(children.map(id => model.key(id)), ['a', 'a', 'a', 'inner']);
  assert.deepEqual(search(model, 'a').map(id => copyText(model, id)), ['1', '2', '3', '4', '5']);
  assert.equal(copyText(model, 0),
    '{\n  "a": 1,\n  "a": 2,\n  "a": 3,\n  "inner": {\n    "a": 4,\n    "a": 5\n  }\n}');
});

test('copying root and interior nodes at depth 100000 is bounded and round-trips', async t => {
  // Isolate the call so a quadratic implementation cannot exhaust the runner.
  const worker = new Worker(`
    import assert from 'node:assert/strict';
    import * as models from ${JSON.stringify(new URL('../../src/core/model.js', import.meta.url).href)};
    import { copyText } from ${JSON.stringify(new URL('../../src/core/path.js', import.meta.url).href)};
    const depth = 100_000;
    const arrays = '['.repeat(depth) + ']'.repeat(depth);
    const objects = '{"a":'.repeat(depth - 1) + '{}' + '}'.repeat(depth - 1);
    for (const [source, key, leaf] of [[arrays, 0, []], [objects, 'a', {}]]) {
      const model = typeof models.buildModelFromText === 'function'
        ? models.buildModelFromText(source) : models.buildModel(JSON.parse(source));
      for (const id of [0, 50_000, depth - 1]) {
        const start = performance.now();
        const copied = copyText(model, id);
        const elapsed = performance.now() - start;
        console.log(model.type(id) + ' copy at node ' + id + ': ' + elapsed.toFixed(1)
          + ' ms, ' + copied.length + ' code units');
        assert.ok(elapsed < 2_000, 'copy must finish within two seconds');
        let value = JSON.parse(copied);
        for (let level = id; level < depth - 1; level++) {
          assert.equal(Array.isArray(value), key === 0);
          const keys = Object.keys(value);
          assert.equal(keys.length, 1);
          assert.equal(keys[0], String(key));
          value = value[key];
        }
        assert.deepEqual(value, leaf);
      }
    }
  `, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 256 } });
  const deadline = setTimeout(() => worker.terminate(), 10_000);
  t.after(() => clearTimeout(deadline));
  const [code] = await once(worker, 'exit');
  assert.equal(code, 0, 'deep copy worker must finish within ten seconds');
});
