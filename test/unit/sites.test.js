import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SITES, normalizeSite, sanitizeSites } from '../../src/core/sites.js';

const accepted = [
  ['  example.com  ', '*://example.com/*', 'example.com'],
  ['*://EXAMPLE.COM/', '*://example.com/*', 'example.com'],
  ['HTTPS://API.Example.com:8443/v1/x?y#z', 'https://api.example.com/*', 'https://api.example.com'],
  ['example.com:8080/path', '*://example.com/*', 'example.com'],
  ['example.com?query=value', '*://example.com/*', 'example.com'],
  ['example.com#fragment', '*://example.com/*', 'example.com'],
  ['sub-2.Example.com', '*://sub-2.example.com/*', 'sub-2.example.com'],
  ['*.Example.com', '*://*.example.com/*', '*.example.com'],
  ['https://*.example.com', 'https://*.example.com/*', 'https://*.example.com'],
  ['localhost', '*://localhost/*', 'localhost'],
  ['HTTP://LocalHost:3000', 'http://localhost/*', 'http://localhost'],
  ['127.0.0.1', '*://127.0.0.1/*', '127.0.0.1'],
  ['255.0.0.255', '*://255.0.0.255/*', '255.0.0.255'],
  ['file://', 'file:///*', 'Local files (file://)'],
  ['FILE:///tmp/data.json', 'file:///*', 'Local files (file://)'],
];

test('normalizeSite produces the exact match pattern and display for accepted inputs', () => {
  for (const [input, pattern, display] of accepted) {
    assert.deepEqual(normalizeSite(input), { ok: true, pattern, display }, input);
  }
});

test('normalizeSite is idempotent on every accepted pattern', () => {
  for (const [input] of accepted) {
    const result = normalizeSite(input);
    assert.equal(result.ok, true, input);
    assert.deepEqual(normalizeSite(result.pattern), result, input);
  }
});

test('normalizeSite returns the specified error for empty or whitespace-only input', () => {
  for (const input of ['', ' \t\n ']) {
    assert.deepEqual(normalizeSite(input), {
      ok: false,
      error: 'Enter a website, for example example.com.',
    });
  }
});

function assertRejected(inputs) {
  for (const input of inputs) {
    const result = normalizeSite(input);
    assert.equal(result.ok, false, input);
    assert.equal(typeof result.error, 'string', input);
    assert.match(result.error, /\S/, input);
  }
}

test('normalizeSite rejects catch-all patterns and misplaced wildcards', () => {
  assertRejected(['*', '<all_urls>', '*://*/*', '*.com', '*.localhost', 'api.*.example.com',
    '*.*.example.com', 'api*.example.com']);
});

test('normalizeSite rejects invalid DNS labels and single-label hosts other than localhost', () => {
  assertRejected(['intranet', 'bad host.example.com', 'bad_host.example.com', 'bad!.example.com',
    '-bad.example.com', 'bad-.example.com', 'example..com', '.example.com', 'https:///path']);
});

test('normalizeSite rejects IPv6 and out-of-range IPv4 addresses', () => {
  assertRejected(['[::1]', 'http://[2001:db8::1]:8080', '256.0.0.1', '127.0.0.256']);
});

test('normalizeSite rejects unsupported schemes', () => {
  assertRejected(['ftp://example.com', 'chrome://settings', 'chrome-extension://example.com',
    'data:application/json,{}', 'javascript:void(0)', 'about:blank', 'blob:https://example.com/id']);
});

test('sanitizeSites returns an empty list for non-arrays', () => {
  for (const value of [undefined, null, false, 42, '*://example.com/*', { 0: '*://example.com/*' }]) {
    assert.deepEqual(sanitizeSites(value), []);
  }
});

test('sanitizeSites keeps canonical strings in first-occurrence order', () => {
  const first = 'https://example.com/*';
  const second = 'http://localhost/*';
  const third = 'file:///*';
  assert.deepEqual(sanitizeSites([
    null, first, 42, '*', second, first, 'example.org', 'https://EXAMPLE.ORG/*',
    'http://localhost:3000/*', ' http://localhost/* ', 'file:///tmp/data.json',
    {}, [third], '<all_urls>', third, second,
  ]), [first, second, third]);
});

test('sanitizeSites caps the filtered, deduplicated list at exactly 50 entries', () => {
  assert.equal(MAX_SITES, 50);
  const patterns = Array.from({ length: 51 }, (_, index) => `*://site-${index}.example.com/*`);
  assert.deepEqual(sanitizeSites([null, patterns[0], '*', ...patterns]), patterns.slice(0, 50));
});
