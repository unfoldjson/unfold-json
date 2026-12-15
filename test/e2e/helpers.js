import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

export const rawJson = '{\n  "profile": { "name": "Ada", "active": true },\n  "items": [7, null]\n}\n';
export const invalidJson = '{\n  "valid": true,\n  "bad": @\n}\n';
const html = '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">'
  + '<main id="original">Original HTML content</main>';

export async function serveFixtures(t, extra = {}) {
  const fixtures = new Map(Object.entries({
    '/data.json': ['application/json', rawJson],
    '/invalid.json': ['application/json', invalidJson],
    '/plain.txt': ['text/plain', ' \n[{"plain":true}]\n'],
    '/index.html': ['text/html', html],
    ...extra,
  }));
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method,
      url: new URL(request.url, origin).href,
    });

    const fixture = fixtures.get(request.url);
    if (!fixture) {
      response.writeHead(404).end();
      return;
    }
    const [contentType, body] = fixture;
    response.writeHead(200, {
      'Content-Type': `${contentType}; charset=utf-8`,
      'Cache-Control': 'no-store',
    }).end(body);
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolveClose, reject) => {
    server.close(error => error ? reject(error) : resolveClose());
    server.closeAllConnections();
  }));
  await listening;
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests };
}

export async function launchExtension(t) {
  const dist = resolve(repoRoot, 'dist-test');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  t.after(() => context.close());
  context.setDefaultTimeout(5000);
  context.setDefaultNavigationTimeout(10000);
  return context;
}

export async function getServiceWorker(context) {
  const isExtension = worker => worker.url().startsWith('chrome-extension://');
  return context.serviceWorkers().find(isExtension)
    ?? context.waitForEvent('serviceworker', { predicate: isExtension });
}

export async function getTabId(worker, page) {
  const tabs = await worker.evaluate(url => chrome.tabs.query({ url }), page.url());
  assert.equal(tabs.length, 1, `expected one tab for ${page.url()}`);
  assert.ok(Number.isInteger(tabs[0].id), 'expected a numeric tab ID');
  return tabs[0].id;
}

export async function inject(worker, page, tabId) {
  const id = tabId ?? await getTabId(worker, page);
  await worker.evaluate(targetId => globalThis.__ujTest.injectIntoTab(targetId), id);
}

export async function generateLargeFixture() {
  const records = Array.from({ length: 40_000 }, (_, id) => ({
    id,
    name: `record-${String(id).padStart(5, '0')}`,
    active: id % 2 === 0,
    score: id / 4,
    note: null,
    tags: ['alpha', 'beta'],
    details: { metadata: { info: { payload: '0123456789abcdef'.repeat(7) } } },
  }));
  const body = Buffer.from(JSON.stringify({ records }));
  const directory = resolve(repoRoot, '.tmp');
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'large.json'), body);
  return body;
}

export function recordRequests(context, server) {
  const browserRequests = [];
  const allowed = new Set();
  const onRequest = request => browserRequests.push({
    method: request.method(),
    url: request.url(),
  });
  context.on('request', onRequest);

  function assertAllowed() {
    const disallowed = [...browserRequests, ...server.requests].filter(({ url }) =>
      !url.startsWith('chrome-extension://') && !allowed.has(url));
    assert.deepEqual(disallowed, [], 'observed requests outside the navigated fixtures');
  }

  return {
    allowFixture(url) {
      assert.equal(new URL(url).origin, server.origin);
      allowed.add(url);
    },
    assertAllowed,
  };
}
