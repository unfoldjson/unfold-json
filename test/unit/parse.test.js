import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJson } from '../../src/core/parse.js';

test('parses every JSON value type and strips a leading BOM', () => {
  for (const [source, value] of [
    ['{}', {}], [' [1, null] ', [1, null]], ['"hi"', 'hi'],
    ['-1.25e2', -125], ['true', true], ['false', false], ['null', null],
    ['\uFEFF{ "name": "Ada" }', { name: 'Ada' }],
  ]) {
    assert.deepEqual(parseJson(source), { ok: true, value });
  }
});

test('rejects empty and whitespace-only input', () => {
  for (const source of ['', ' \t\r\n', '\uFEFF \n']) {
    const result = parseJson(source);
    assert.equal(result.ok, false);
    assert.match(result.error.message, /empty/i);
  }
});

test('reports the offending character in BOM-stripped multiline input', () => {
  const prefix = '{\r\n  "good": 1,\r\n  "bad": ';
  for (const bom of ['', '\uFEFF']) {
    const result = parseJson(bom + prefix + '@\r\n}');
    assert.equal(result.ok, false);
    assert.equal(result.error.line, 3);
    assert.equal(result.error.column, 10);
    assert.equal(result.error.position, prefix.length);
    assert.match(result.error.message, /\S/);
  }
});
