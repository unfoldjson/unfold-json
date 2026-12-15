import test from 'node:test';
import assert from 'node:assert/strict';
import { isJsonContentType, looksLikeJsonDocument } from '../../src/core/detect.js';

test('recognizes JSON media types case-insensitively with optional parameters', () => {
  for (const type of ['application/json', 'text/json', 'APPLICATION/JSON; charset=UTF-8',
    'application/problem+json', 'Application/Vnd.API+JSON; charset=UTF-8']) {
    assert.equal(isJsonContentType(type), true, type);
  }
  for (const type of ['', 'text/plain', 'text/html', 'application/jsonp', 'application/json-seq']) {
    assert.equal(isJsonContentType(type), false, type);
  }
});

test('JSON media type requires nonempty text and accepts a primitive body', () => {
  assert.equal(looksLikeJsonDocument({
    contentType: 'application/json', bodyText: ' false ', singleTextBody: false,
  }), true);
  assert.equal(looksLikeJsonDocument({
    contentType: 'application/json', bodyText: '\n\t ', singleTextBody: true,
  }), false);
});

test('plain text needs a single body and an object or array prefix', () => {
  for (const contentType of ['text/plain', 'Text/Plain; charset=utf-8', '']) {
    for (const bodyText of ['  {"id": 1}', '\n[1, 2]']) {
      assert.equal(looksLikeJsonDocument({ contentType, bodyText, singleTextBody: true }), true);
      assert.equal(looksLikeJsonDocument({ contentType, bodyText, singleTextBody: false }), false);
    }
    assert.equal(looksLikeJsonDocument({ contentType, bodyText: 'true', singleTextBody: true }), false);
  }
  for (const bodyText of ['<main>Keep me</main>', '{"looks":"like JSON"}']) {
    assert.equal(looksLikeJsonDocument({
      contentType: 'text/html', bodyText, singleTextBody: true,
    }), false);
  }
});
