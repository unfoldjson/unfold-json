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
      url: new URL(request.url, `http://${request.headers.host}`).href,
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
  const localhostOrigin = `http://localhost:${server.address().port}`;
  return { origin, localhostOrigin, requests };
}

export async function launchExtension(t) {
  const context = await launchExtensionContext();
  t.after(() => context.close());
  return context;
}

export async function launchExtensionContext(userDataDir = '') {
  const dist = resolve(repoRoot, 'dist-test');
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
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
  const fixtureUrls = new Set();
  const fixtureOrigins = new Set();
  const onRequest = request => browserRequests.push({
    method: request.method(),
    url: request.url(),
    extensionWorker: request.serviceWorker()?.url().startsWith('chrome-extension://') ?? false,
  });
  context.on('request', onRequest);

  function assertAllowed() {
    assert.deepEqual(browserRequests.filter(({ extensionWorker }) => extensionWorker), [],
      'observed requests from an extension service worker');

    const requests = [...browserRequests, ...server.requests];
    const nonExtensionRequests = requests.filter(({ url }) => !url.startsWith('chrome-extension://'));
    const outsideFixtureOrigins = nonExtensionRequests.filter(({ url }) =>
      !fixtureOrigins.has(new URL(url).origin));
    assert.deepEqual(outsideFixtureOrigins, [], 'observed requests outside the navigated fixture origins');

    const disallowed = nonExtensionRequests.filter(({ method, url }) => {
      if (fixtureUrls.has(url)) return false;
      // Chromium requests /favicon.ico on JSON navigation even with no extension loaded.
      const { origin } = new URL(url);
      return method !== 'GET' || url !== origin + '/favicon.ico';
    });
    assert.deepEqual(disallowed, [], 'observed unexpected requests on the navigated fixture origins');
  }

  return {
    allowFixture(url) {
      const { origin } = new URL(url);
      assert.ok(origin === server.origin || origin === server.localhostOrigin,
        `expected a loopback fixture origin, got ${origin}`);
      fixtureUrls.add(url);
      fixtureOrigins.add(origin);
    },
    assertAllowed,
  };
}
