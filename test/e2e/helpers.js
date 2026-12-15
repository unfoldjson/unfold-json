import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    const [contentType, body, headers] = fixture;
    response.writeHead(200, {
      'Content-Type': `${contentType}; charset=utf-8`,
      'Cache-Control': 'no-store',
      ...headers,
    });
    if (typeof body === 'function') body(response);
    else response.end(body);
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
  await waitForWelcome(context);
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

export async function waitForWelcome(context) {
  const worker = await getServiceWorker(context);
  const url = new URL('welcome.html', worker.url()).href;
  const isWelcome = page => page.url() === url;
  // Let the install tab take focus before the test opens its own foreground tab.
  const page = context.pages().find(isWelcome) ?? await context.waitForEvent('page', { predicate: isWelcome });
  await page.waitForLoadState();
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

export function recordRequests(context, server, { allowBrowserPages = false } = {}) {
  const browserRequests = [];
  const fixtureUrls = new Set();
  const fixtureOrigins = new Set();
  const localResources = new Set();
  const onRequest = request => browserRequests.push({
    method: request.method(),
    url: allowBrowserPages ? request.url().replace(/^view-source:/, '') : request.url(),
    extensionWorker: request.serviceWorker()?.url().startsWith('chrome-extension://') ?? false,
  });
  context.on('request', onRequest);

  function assertAllowed() {
    assert.deepEqual(browserRequests.filter(({ extensionWorker }) => extensionWorker), [],
      'observed requests from an extension service worker');

    const requests = [...browserRequests, ...server.requests];
    const nonExtensionRequests = requests.filter(({ url }) =>
      !url.startsWith('chrome-extension://')
      && !(allowBrowserPages && /^(chrome|chrome-untrusted):\/\//.test(url))
      && !localResources.has(url));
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
    allowLocalFile(url) {
      assert.equal(new URL(url).protocol, 'file:');
      localResources.add(url);
    },
    allowBlobDownload(url) {
      assert.equal(new URL(url).protocol, 'blob:');
      localResources.add(url);
    },
    assertAllowed,
  };
}

export const robustRoot = '#unfold-json-root';
export const robustRole = (page, role) => page.locator(`${robustRoot} [data-role="${role}"]`);
export const robustAction = (page, action) => page.locator(`${robustRoot} [data-action="${action}"]`);
export const robustRows = page => page.locator(`${robustRoot} .uj-row:not(.uj-closing)`);

export async function robustTemp(t) {
  const parent = resolve(repoRoot, '.tmp');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(resolve(parent, 'robust-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

export async function robustLaunch(t, { dist = resolve(repoRoot, 'dist-test'), args = [], ...options } = {}) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, ...args],
    ...options,
  });
  context.setDefaultTimeout(5000);
  context.setDefaultNavigationTimeout(15_000);
  t.after(() => context.close());
  await waitForWelcome(context);
  return context;
}

export async function robustSession(t, fixtures, options) {
  const server = await serveFixtures(t, fixtures);
  const context = await robustLaunch(t, options);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  const network = recordRequests(context, server, { allowBrowserPages: true });
  t.after(() => network.assertAllowed());
  return {
    server, context, worker, page, network,
    async visit(path, tab = page) {
      const url = server.origin + path;
      network.allowFixture(url);
      await tab.goto(url);
    },
  };
}

export async function clickAction(worker, page, tabId) {
  const id = tabId ?? await getTabId(worker, page);
  await worker.evaluate(targetId => globalThis.__ujTest.clickAction(targetId), id);
}

export async function viewerState(page, state) {
  const viewer = page.locator(`${robustRoot}[data-state]`);
  await viewer.waitFor({ state: 'attached' });
  const actual = await viewer.getAttribute('data-state');
  const explanation = actual === 'error' ? await robustRole(page, 'error').textContent() : undefined;
  assert.equal(actual, state, explanation);
  return viewer;
}

export async function paint(page) {
  await page.bringToFront();
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

export async function pasteJson(page, text) {
  // Avoid Playwright's keyboard/clipboard transport for multi-megabyte strings.
  await page.locator('#paste').evaluate((input, value) => {
    input.value = value;
    input.form.requestSubmit();
  }, text);
}

export const inertPayloads = [
  '<img data-uj-canary src=x onerror="window.ujCanary=1;alert(1)">',
  '<script data-uj-canary>window.ujCanary=1;alert(1)</script>',
  '</pre><span data-uj-canary>escaped pre</span>',
  '<a data-uj-canary href="javascript:window.ujCanary=1">link</a>',
  '<svg data-uj-canary onload="window.ujCanary=1;alert(1)"></svg>',
  '${window.ujCanary=1} `template literal`',
];

export function monitorCanary(page) {
  const dialogs = [];
  page.on('dialog', dialog => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  return async () => {
    await paint(page);
    const observed = await page.evaluate(rootSelector => ({
      canary: Object.hasOwn(window, 'ujCanary'),
      elements: [...document.querySelectorAll('[data-uj-canary]')].map(element => element.tagName),
      foreign: [...document.querySelectorAll(`${rootSelector} *`)]
        .filter(element => !['DIV', 'SPAN', 'SECTION', 'BUTTON', 'INPUT', 'PRE', 'MARK', 'TEXTAREA',
          'P', 'SMALL', 'STRONG', 'LABEL'].includes(element.tagName))
        .map(element => element.tagName),
    }), robustRoot);
    assert.deepEqual({ ...observed, dialogs }, { canary: false, elements: [], foreign: [], dialogs: [] });
  };
}
