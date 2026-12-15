import test from 'node:test';
import assert from 'node:assert/strict';
import { on } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import {
  clickAction, getTabId, paint, pasteJson, rawJson, robustAction as action,
  robustRole as role, robustRoot as root, robustSession, viewerState,
} from './helpers.js';

async function trackedTab(context, worker) {
  const ids = () => worker.evaluate(async () => (await chrome.tabs.query({})).map(tab => tab.id));
  const before = new Set(await ids());
  const page = await context.newPage();
  const added = (await ids()).filter(id => !before.has(id));
  assert.equal(added.length, 1);
  return [page, added[0]];
}

// A large first chunk makes Chromium commit and publish the text before EOF.
const streamStart = '{"first":"stream start","padding":"' + 'x'.repeat(100_000) + '","records":[';
const streamEnd = '5],"end":"stream complete"}';
const fullStream = streamStart + '1,2,3,4,' + streamEnd;

function streamedJson() {
  let response;
  return {
    fixture: ['text/plain', current => {
      // Serve a complete response if the browser revisits this history entry.
      if (response) {
        current.end(fullStream);
        return;
      }
      response = current;
      response.flushHeaders();
      response.write(streamStart);
    }],
    write: chunk => response.write(chunk),
    end: () => response.end(streamEnd),
  };
}

async function openStream(session, path) {
  const { page, server, worker, network } = session;
  const url = server.origin + path;
  network.allowFixture(url);
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.querySelector('pre')?.textContent.includes('stream start'));
  const tabId = await getTabId(worker, page);
  assert.equal(await page.evaluate(() => document.readyState), 'loading', 'fixture must still be streaming at click time');
  return tabId;
}

async function clickWhileLoading(worker, tabId) {
  await worker.evaluate(async id => {
    // Chromium normally queues executeScript until document_idle. Force the
    // injection timing to exercise the content code with a real partial body.
    const executeScript = chrome.scripting.executeScript;
    chrome.scripting.executeScript = details => executeScript({ ...details, injectImmediately: true });
    try {
      await globalThis.__ujTest.clickAction(id);
    } finally {
      chrome.scripting.executeScript = executeScript;
    }
  }, tabId);
}

test('click during document loading waits for the full streamed JSON response', { timeout: 30_000 }, async t => {
  const stream = streamedJson();
  const session = await robustSession(t, { '/stream': stream.fixture });
  const { page, worker } = session;
  const tabId = await openStream(session, '/stream');
  await Promise.all([clickWhileLoading(worker, tabId), (async () => {
    await delay(500);
    stream.write('1,2,');
    await delay(500);
    stream.write('3,4,');
    await delay(500);
    stream.end();
  })()]);
  await page.waitForLoadState('load');
  await viewerState(page, 'ready');
  assert.equal(await page.locator('.uj-row[data-path="end"] .uj-string').textContent(), '"stream complete"');
  await action(page, 'toggle-raw').click();
  assert.equal(await role(page, 'raw').textContent(), fullStream);
});

test('click handles JSON MIME variants and text/plain and applies styles under strict CSP', { timeout: 30_000 }, async t => {
  const types = ['application/json', 'text/json', 'application/problem+json',
    'application/vnd.api+json', 'text/plain'];
  const fixtures = Object.fromEntries(types.map((type, i) => [`/type-${i}`, [type, rawJson]]));
  fixtures['/csp'] = ['application/json', rawJson, {
    'Content-Security-Policy': "default-src 'none'; style-src 'none'",
  }];
  const session = await robustSession(t, fixtures);
  const { page, worker } = session;
  for (const path of Object.keys(fixtures)) {
    await session.visit(path);
    await clickAction(worker, page);
    await viewerState(page, 'ready');
    assert.equal(await page.locator('.uj-row[data-path="profile.name"] .uj-string').textContent(), '"Ada"', path);
    if (path === '/csp') {
      const styles = await page.locator(root).evaluate(viewer => {
        const row = viewer.querySelector('.uj-row');
        return [getComputedStyle(viewer).position, row.getBoundingClientRect().height,
          getComputedStyle(row).whiteSpace, getComputedStyle(viewer.querySelector('.uj-key')).color,
          getComputedStyle(viewer).color];
      });
      assert.deepEqual(styles.slice(0, 3), ['fixed', 20, 'pre']);
      assert.notEqual(styles[3], styles[4], 'syntax styles are applied despite CSP');
    }
  }
});

test('HTML lookalikes and a JSON iframe keep their parent intact during click and auto-format', { timeout: 30_000 }, async t => {
  const fixtures = {
    '/starts-brace': ['text/html', '<!doctype html><body>{"still":"HTML"}<em id="keep">keep</em>'],
    '/pre-html': ['text/html', '<!doctype html><pre>{"still":"HTML"}</pre><em id="keep">keep</em>'],
    '/frame': ['text/html', '<!doctype html><em id="keep">keep</em><iframe src="/child-json"></iframe>'],
    '/child-json': ['application/json', '{"framed":true}'],
  };
  const session = await robustSession(t, fixtures);
  const { page, worker, server, network } = session;
  network.allowFixture(server.origin + '/child-json');
  for (const auto of [false, true]) {
    if (auto) assert.equal(await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat()), true);
    for (const path of ['/starts-brace', '/pre-html', '/frame']) {
      await session.visit(path);
      if (auto) {
        await paint(page);
        assert.equal(await page.locator('#unfold-json-note').count(), 0, path);
      } else {
        await clickAction(worker, page);
        await page.locator('#unfold-json-note').waitFor();
      }
      assert.equal(await page.locator('#keep').textContent(), 'keep');
      assert.equal(await page.locator(root).count(), 0, path);
      if (path === '/frame') {
        const frame = page.frameLocator('iframe');
        assert.equal(await frame.locator('pre').textContent(), '{"framed":true}');
        assert.equal(await frame.locator(root).count(), 0, 'formatter targets the top frame only');
      }
    }
  }
});

test('restricted Chrome and view-source clicks resolve with a clear badge', { timeout: 10_000 }, async t => {
  const session = await robustSession(t);
  const { context, worker, server, network } = session;
  const [page, tabId] = await trackedTab(context, worker);
  const fixture = server.origin + '/data.json';
  network.allowFixture(fixture);
  for (const url of ['chrome://version/', 'view-source:' + fixture]) {
    // Chromium can report the inner HTTP URL for a view-source navigation.
    const viewSource = url.startsWith('view-source:');
    await page.goto(url, { waitUntil: 'load', timeout: 3000 });
    if (viewSource) await page.locator('.line-content').first().waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => document.readyState), 'complete');
    const deadline = new AbortController();
    try {
      await Promise.race([
        clickAction(worker, page, tabId),
        delay(1500, undefined, { signal: deadline.signal }).then(() => {
          assert.fail(`${viewSource ? 'view-source' : 'chrome://version'} click handler did not settle within 1500 ms`);
        }),
      ]);
    } finally {
      deadline.abort();
    }
    assert.equal(await page.locator(root).count(), 0);
    assert.equal(await worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId), '');
  }
  assert.equal(context.pages().some(tab => tab.url().includes('notice=file-access')), false);
});

test('auto-format respects chosen vs all sites and unregisters after website access is revoked', { timeout: 30_000 }, async t => {
  const session = await robustSession(t);
  const { page, context, worker, server, network } = session;
  const loopback = 'http://127.0.0.1/*';
  const chosen = 'http://localhost/*';
  const localhost = server.localhostOrigin + '/data.json';
  network.allowFixture(localhost);
  const scripts = () => worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  const matches = async () => (await scripts()).flatMap(script => script.matches);
  await worker.evaluate(site => globalThis.__ujTest.setAutoSites([site]), chosen);
  assert.deepEqual(await matches(), [chosen]);
  await page.goto(localhost);
  await viewerState(page, 'ready');
  await session.visit('/data.json');
  assert.equal(await page.locator(root).count(), 0);
  assert.equal(await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat()), true);
  assert.deepEqual(await matches(), [loopback], 'all sites uses the test build loopback domain');
  await session.visit('/data.json');
  await viewerState(page, 'ready');
  await page.goto(localhost);
  assert.equal(await page.locator(root).count(), 0, 'neither new hosts nor permissions are needed');

  // Use Chrome's Extensions site's own control for revocation. A mandatory
  // test-manifest host cannot be removed with chrome.permissions.remove.
  await worker.evaluate(() => globalThis.__ujTest.setAutoSites([]));
  const management = await context.newPage();
  const id = new URL(worker.url()).hostname;
  await management.goto('chrome://extensions/?id=' + id);
  await management.evaluate(extensionId => chrome.developerPrivate.updateExtensionConfiguration({
    extensionId, hostAccess: 'ON_CLICK',
  }), id);
  const options = await context.newPage();
  await options.goto(new URL('/options.html', worker.url()).href);
  await options.waitForFunction(async origin => !await chrome.permissions.contains({ origins: [origin] }), loopback);
  await options.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 0);
  await session.visit('/data.json');
  await paint(page);
  assert.equal(await page.locator(root).count(), 0);
  assert.equal(await page.locator('pre').textContent(), rawJson);
});

test('double and five rapid clicks mount one working viewer in each of two tabs', { timeout: 30_000 }, async t => {
  const session = await robustSession(t, {
    '/first-tab': ['text/plain', '{"first":"tab one"}'],
    '/second-tab': ['text/plain', '{"second":"tab two"}'],
  });
  const { page, context, worker } = session;
  const other = await context.newPage();
  await session.visit('/first-tab');
  await session.visit('/second-tab', other);
  const firstId = await getTabId(worker, page);
  const secondId = await getTabId(worker, other);
  await worker.evaluate(async ({ firstId, secondId }) => {
    await Promise.all([
      ...Array.from({ length: 5 }, () => globalThis.__ujTest.clickAction(firstId)),
      ...Array.from({ length: 2 }, () => globalThis.__ujTest.clickAction(secondId)),
    ]);
  }, { firstId, secondId });
  for (const [tab, tabId, key] of [[page, firstId, 'first'], [other, secondId, 'second']]) {
    await viewerState(tab, 'ready');
    await clickAction(worker, tab, tabId);
    assert.equal(await tab.locator(root).count(), 1);
    assert.equal(await tab.locator('.uj-key').textContent(), JSON.stringify(key));
    await action(tab, 'toggle-raw').click();
    assert.match(await role(tab, 'raw').textContent(), new RegExp(key));
  }
});

test('navigation interrupts a streamed click and back restores one working formatted viewer', { timeout: 30_000 }, async t => {
  const stream = streamedJson();
  const session = await robustSession(t, {
    '/cached': ['text/plain', '{"cached":"keep the viewer"}', { 'Cache-Control': 'max-age=60' }],
    '/abandoned': stream.fixture,
  }, { ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  const { page, worker, server, context } = session;

  await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat());
  await session.visit('/cached');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  await page.evaluate(() => {
    window.ujRestored = false;
    window.addEventListener('pageshow', event => { window.ujRestored = event.persisted; });
  });
  const tabId = await openStream(session, '/abandoned');
  await Promise.all([clickWhileLoading(worker, tabId), (async () => {
    await delay(500);
    stream.write('1,2,');
    await session.visit('/index.html');
  })()]);
  assert.equal(await page.locator('#original').textContent(), 'Original HTML content');
  assert.equal(await page.locator(root).count(), 0);
  // Select the original entry from history. Chrome may keep the aborted load
  // as a separate entry or replace it when the next page commits.
  const cdp = await context.newCDPSession(page);
  const cachedUrl = server.origin + '/cached';
  const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory');
  const cached = entries.slice(0, currentIndex).find(entry => entry.url === cachedUrl);
  assert.ok(cached, 'the original formatted page is in back history');
  await Promise.all([
    // A back/forward-cache restore sends pageshow without firing load again.
    page.waitForURL(cachedUrl, { waitUntil: 'commit', timeout: 5000 }),
    cdp.send('Page.navigateToHistoryEntry', { entryId: cached.id }),
  ]);
  await paint(page);
  const restored = await page.evaluate(() => window.ujRestored === true);
  console.log(`history restoration used back/forward cache: ${restored}`);
  await viewerState(page, 'ready');
  assert.equal(await page.locator(root).count(), 1);
  await role(page, 'search').fill('keep the viewer');
  await role(page, 'match-count').filter({ hasText: /^1 \/ 1$/ }).waitFor();
});

async function waitForWorkerStatus(cdp, workerUrl, status) {
  const events = on(cdp, 'ServiceWorker.workerVersionUpdated', { signal: AbortSignal.timeout(4000) });
  for await (const [{ versions }] of events) {
    const version = versions.find(item => item.scriptURL === workerUrl && item.runningStatus === status);
    if (version) return version;
  }
}

test('an MV3 worker stopped by CDP starts again and can format the next tab', { timeout: 30_000 }, async t => {
  const session = await robustSession(t, {}, { args: ['--enable-unsafe-extension-debugging'] });
  const { page, context, worker } = session;
  await session.visit('/data.json');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  const next = await context.newPage();
  await session.visit('/plain.txt', next);
  const options = await context.newPage();
  const optionsUrl = new URL('/options.html', worker.url()).href;
  await options.goto(optionsUrl);
  await options.locator('#theme:enabled').waitFor();
  const cdp = await context.newCDPSession(options);
  const workerUrl = worker.url();
  const [initial] = await Promise.all([
    waitForWorkerStatus(cdp, workerUrl, 'running'),
    cdp.send('ServiceWorker.enable'),
  ]);
  const browserCDP = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await browserCDP.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const target = targetInfos.find(tab => tab.url === next.url());
  assert.ok(target, 'the second tab has a CDP action target');
  await next.bringToFront();
  await Promise.all([
    waitForWorkerStatus(cdp, workerUrl, 'stopped'),
    cdp.send('ServiceWorker.stopWorker', { versionId: initial.versionId }),
  ]);
  // Chrome can reuse the same target ID and Playwright Worker wrapper.
  await Promise.all([
    waitForWorkerStatus(cdp, workerUrl, 'running'),
    browserCDP.send('Extensions.triggerAction', { id: new URL(workerUrl).hostname, targetId: target.targetId }),
  ]);
  await viewerState(next, 'ready');
  assert.equal(await next.locator(root).count(), 1);
});

test('corrupted theme and site settings default safely in options and the local viewer', { timeout: 30_000 }, async t => {
  const session = await robustSession(t);
  const { page, context, worker } = session;
  const local = await context.newPage();
  for (const [theme, autoSites] of [[123, 'x'], ['neon', {}], [null, [1, null]]]) {
    await worker.evaluate(settings => chrome.storage.local.set(settings), { theme, autoSites, autoFormat: false });
    await page.goto(new URL('/options.html', worker.url()).href);
    await page.locator('#theme:enabled').waitFor();
    assert.equal(await page.locator('#site-list li').count(), 0);
    assert.equal(await page.locator('#auto-format').isChecked(), false);
    await local.goto(new URL('/viewer.html', worker.url()).href);
    await local.evaluate(() => chrome.storage.local.get('theme'));
    await pasteJson(local, '{"usable":1}');
    const viewer = await viewerState(local, 'ready');
    assert.equal(await viewer.getAttribute('data-theme-setting'), 'system');
    assert.equal(await page.locator('#theme').inputValue(), 'system',
      `invalid theme ${JSON.stringify(theme)} should select the System option`);
  }
});

test('truthy non-boolean auto-format values stay off in options and on navigation', { timeout: 30_000 }, async t => {
  const session = await robustSession(t);
  const { worker, page } = session;
  const failures = [];
  for (const autoFormat of ['yes', 1]) {
    await worker.evaluate(value => chrome.storage.local.set({ autoFormat: value, autoSites: [] }), autoFormat);
    await page.goto(new URL('/options.html', worker.url()).href);
    await page.locator('#auto-format:enabled').waitFor();
    const checked = await page.locator('#auto-format').isChecked();
    const enabled = await worker.evaluate(() => globalThis.__ujTest.isAutoFormatEnabled());
    await session.visit('/data.json');
    await paint(page);
    const viewers = await page.locator(root).count();
    if (checked || enabled !== false || viewers) failures.push({ autoFormat, checked, enabled, viewers });
  }
  assert.deepEqual(failures, []);
});
