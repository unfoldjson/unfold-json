import test from 'node:test';
import assert from 'node:assert/strict';
import { isJsonContentType, looksLikeJsonDocument } from '../../src/core/detect.js';
import { buildModel } from '../../src/core/model.js';
import { search } from '../../src/core/search.js';

test('NDJSON and JSON Lines media types are JSON candidates', () => {
  for (const subtype of ['x-ndjson', 'ndjson', 'jsonl', 'x-jsonlines', 'jsonlines']) {
    const contentType = `Application/${subtype.toUpperCase()}; charset=UTF-8`;
    assert.equal(isJsonContentType(contentType), true, contentType);
    assert.equal(looksLikeJsonDocument({ contentType, bodyText: 'null\n42\n', singleTextBody: false }),
      true, contentType);
  }
});

test('only known leading XSSI prefixes allow plain-text object and array detection', () => {
  const plain = (bodyText, singleTextBody = true) => looksLikeJsonDocument({
    contentType: 'text/plain; charset=UTF-8', bodyText, singleTextBody,
  });
  const fixtures = [")]}'\n", ")]}',\n", 'while(1);', 'for(;;);'];
  for (const prefix of fixtures) {
    assert.equal(plain('\uFEFF \r\n' + prefix + '  {"k":1}'), true, prefix);
    assert.equal(plain(prefix + '[1]'), true, prefix);
    assert.equal(plain(prefix + 'null'), false, prefix);
    assert.equal(plain(prefix + '{}', false), false, prefix);
    assert.equal(plain('x' + prefix + '{}'), false, prefix);
    assert.equal(looksLikeJsonDocument({
      contentType: 'application/json', bodyText: prefix + '{}', singleTextBody: false,
    }), true, prefix);
  }
  for (const input of ['while (1);{}', 'for (;;);{}', ")]}'{}", 'while(1);for(;;);{}']) {
    assert.equal(plain(input), false, input);
  }
});

test('core search treats regex metacharacters literally and folds non-ASCII case', () => {
  const specials = '.*+?^$()[]{}|\\';
  const model = buildModel([specials, ...specials, 'Éclair', 'éclair', '😀']);
  assert.deepEqual(search(model, specials), [1]);
  for (const [index, symbol] of [...specials].entries()) {
    assert.deepEqual(search(model, symbol), [1, index + 2], symbol);
  }
  const upper = specials.length + 2;
  assert.deepEqual(search(model, 'ÉCLAIR'), [upper, upper + 1]);
  assert.deepEqual(search(model, 'éclair', { caseSensitive: true }), [upper + 1]);
  assert.deepEqual(search(model, '😀'), [upper + 2]);
});
