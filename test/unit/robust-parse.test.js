import test from 'node:test';
import assert from 'node:assert/strict';
import * as models from '../../src/core/model.js';
import { parseJson } from '../../src/core/parse.js';
import { copyText } from '../../src/core/path.js';

function random(seed) {
  return limit => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % limit;
  };
}

const keyPool = ['', 'b', '2', '1', '01', '名', '𝄞', 'a"b', '\n', '\u2028', '__proto__', 'k'.repeat(513)];
const strings = ['""', '"a\\tb\\n\\r\\b\\f"', '"éΩ😀"', '"\\uD800"', '"\\uDC00"', '"\\uD834\\uDD1E"',
  '"\\u2028\\u2029"', String.raw`"\\\"\/"`];
const whites = ['', ' ', '\n', '\r', '\r\n', '\t '];

function documentFactory(seed) {
  const pick = random(seed);
  const whitespace = () => whites[pick(whites.length)];

  function node(depth = 0) {
    const kind = pick(depth < 5 ? 7 : 5);
    if (kind < 5) {
      const values = ['null', 'true', 'false', strings[pick(strings.length)],
        [String(pick(1000)), '-0.25', '3.50e+08', '-3.14E-2', '0', '-527'][pick(6)]];
      return { text: values[kind], size: 1, children: [] };
    }
    const object = kind === 5;
    const candidates = [...keyPool];
    const children = Array.from({ length: pick(5) }, (_, index) => {
      const key = object ? candidates.splice(pick(candidates.length), 1)[0] : index;
      return { key, ...node(depth + 1) };
    });
    const text = children.map(child => object
      ? JSON.stringify(child.key) + whitespace() + ':' + whitespace() + child.text
      : child.text).join(',' + whitespace());
    return {
      text: (object ? '{' : '[') + whitespace() + text + whitespace() + (object ? '}' : ']'),
      size: 1 + children.reduce((sum, child) => sum + child.size, 0),
      children,
    };
  }
  return () => {
    const root = node();
    return { ...root, text: whitespace() + root.text + whitespace() };
  };
}

function checkOrder(model, id, expected) {
  const actual = model.children(id);
  assert.deepEqual(actual.map(child => model.key(child)), expected.children.map(child => child.key));
  actual.forEach((child, index) => checkOrder(model, child, expected.children[index]));
}

function runValidCases(check) {
  const generate = documentFactory(0x71a4c097);
  let firstMismatch;
  let failures = 0;
  for (let i = 0; i < 3000; i++) {
    const fixture = generate();
    try {
      const parsed = parseJson(fixture.text);
      assert.equal(parsed.ok, true);
      const model = typeof models.buildModelFromText === 'function'
        ? models.buildModelFromText(fixture.text) : models.buildModel(parsed.value);
      check(model, fixture);
    } catch (error) {
      firstMismatch ??= `document ${i} ${JSON.stringify(fixture.text).slice(0, 280)}: ${error.message}`;
      failures++;
    }
  }
  assert.ok(!failures, `${failures}/3000 documents failed. First: ${firstMismatch}`);
}

test('3000 seeded JSON documents round-trip semantically with the correct node count', () => {
  runValidCases((model, fixture) => {
    assert.equal(model.size, fixture.size);
    const copied = copyText(model, 0);
    // String primitives deliberately copy without quotes.
    const rebuilt = JSON.parse(model.type(0) === 'string' ? JSON.stringify(copied) : copied);
    assert.deepEqual(rebuilt, JSON.parse(fixture.text));
  });
});

test('3000 seeded models retain textual child order throughout the tree', () => {
  runValidCases((model, fixture) => checkOrder(model, 0, fixture));
});

function mutationCases() {
  const next = documentFactory(0x4c0ffee1);
  return Array.from({ length: 2400 }, (_, i) => {
    const lead = (i % 5 === 0 ? '\uFEFF' : '') + whites[i % whites.length];
    const value = next().text;
    const before = lead + '{"😀":' + value + ',"nested":';
    // Mutate one local token in an otherwise valid document. The split marks
    // the first position where the edited input can no longer be valid JSON.
    switch (i % 8) {
      case 0: return [before + '[0', '!true]}']; // replace the comma in [0,true]
      case 1: return [before + '[[0],', ']}']; // insert a trailing comma
      case 2: return [before, '/* comment */0}'];
      case 3: return [before, "'x'}"];
      case 4: return [before + '{"a"', '0}}']; // delete colon
      case 5: return [before + '[true,', '']; // truncate
      case 6: return [before + '"a', '\x01b"}'];
      default: return [before + 'null} ', '@']; // extra text
    }
  });
}

const withoutBom = text => text.replace(/^\uFEFF/, '');

test('2400 seeded JSON mutations agree with JSON.parse acceptance and never throw', () => {
  for (const [prefix, suffix] of mutationCases()) {
    const text = prefix + suffix;
    assert.throws(() => JSON.parse(withoutBom(text)), SyntaxError, 'fixture must be invalid');
    assert.equal(parseJson(text).ok, false, JSON.stringify(text).slice(0, 250));
  }
});

test('2400 seeded JSON mutations report the first offending UTF-16 position', () => {
  let firstMismatch;
  let failures = 0;
  for (const [prefix, suffix] of mutationCases()) {
    const { error } = parseJson(prefix + suffix);
    const before = withoutBom(prefix);
    const lines = before.split(/\r\n|\r|\n/);
    const expected = [before.length, lines.length, lines.at(-1).length + 1];
    const actual = [error.position, error.line, error.column];
    if (actual.some((part, index) => part !== expected[index])) {
      firstMismatch ??= `${JSON.stringify(prefix + '⟨error⟩' + suffix).slice(0, 400)} expected ${expected}, got ${actual}`;
      failures++;
    }
  }
  assert.ok(!failures, `${failures}/2400 wrong positions. First: ${firstMismatch}`);
});

test('strict parser handles BOM, empty input, primitives and empty containers', () => {
  for (const text of ['\uFEFF\r\n{}', '"string"', '0', '-0', 'null', 'true', 'false', '[]', '{}']) {
    assert.deepEqual(parseJson(text), { ok: true, value: JSON.parse(withoutBom(text)) }, text);
  }
  for (const text of ['', '\uFEFF', '\t \r\n \r ']) {
    const result = parseJson(text);
    assert.equal(result.ok, false);
    assert.match(result.error.message, /empty/i);
  }
});

test('strict parser locates malformed escapes, literals, numbers and late delimiters', () => {
  for (const [prefix, suffix] of [
    ['[[1],', ']'], ['{"a":{ },"b":', '}'], ['[false,tru', 'X]'], ['[1e+', ']'],
    ['["\\', 'x"]'], ['["\\u12', 'g4"]'], ['[0', '1]'], ['[1.', ']'],
    ['[\r\n"😀",\r 1,\n true ', 'false]'], ['"unterminated', ''],
  ]) {
    const lines = prefix.split(/\r\n|\r|\n/);
    const { ok, error } = parseJson(prefix + suffix);
    assert.equal(ok, false, prefix + suffix);
    assert.deepEqual([error.position, error.line, error.column],
      [prefix.length, lines.length, lines.at(-1).length + 1], prefix + suffix);
  }
});
