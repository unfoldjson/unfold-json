import test from 'node:test';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import {
  clickAction, generateLargeFixture, getTabId, inertPayloads, monitorCanary, paint, rawJson,
  recordRequests, repoRoot, robustAction as action, robustRole as role, robustRoot as root,
  robustTemp, serveFixtures, viewerState, waitForWelcome,
} from './helpers.js';

const executablePath = '/usr/bin/google-chrome-stable';

async function stableSession(t, fixtures = {}) {
  try {
    await access(executablePath, constants.X_OK);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip(executablePath + ' is absent');
    return null;
  }

  const server = await serveFixtures(t, typeof fixtures === 'function' ? await fixtures() : fixtures);
  const context = await chromium.launchPersistentContext('', {
    executablePath,
    headless: true,
    args: ['--enable-unsafe-extension-debugging'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  t.after(() => context.close());
  context.setDefaultTimeout(5000);
  context.setDefaultNavigationTimeout(15_000);
  const browser = context.browser();
  assert.ok(browser, 'persistent context exposes the same browser used by its pages');
  const cdp = await browser.newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: resolve(repoRoot, 'dist-test') });
  const workerUrl = `chrome-extension://${id}/background.js`;
  const currentWorker = async () => context.serviceWorkers().find(candidate => candidate.url() === workerUrl)
    ?? await context.waitForEvent('serviceworker', { predicate: candidate => candidate.url() === workerUrl });

  const worker = await currentWorker();
  await waitForWelcome(context);
  const network = recordRequests(context, server, { allowBrowserPages: true });
  t.after(() => network.assertAllowed());
  const page = await context.newPage();
  const tabId = await worker.evaluate(async () => {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    return active?.id;
  });
  assert.ok(Number.isInteger(tabId));
  return {
    id, page, worker, context, network, currentWorker,
    async visit(path) {
      const url = server.origin + path;
      network.allowFixture(url);
      await page.goto(url);
    },
    click: async () => clickAction(await currentWorker(), page, tabId),
    badge: async () => (await currentWorker()).evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId),
  };
}

test('Chrome stable formats application/json and text/plain and ignores native JSON controls', { timeout: 30_000 }, async t => {
  const fixtures = {
    '/chrome-json': ['application/json', rawJson],
    '/chrome-plain': ['text/plain', rawJson],
  };
  const session = await stableSession(t, fixtures);
  if (!session) return;
  const { page, worker } = session;
  for (const [path, [type, source]] of Object.entries(fixtures)) {
    await session.visit(path);
    assert.equal(await page.evaluate(() => document.contentType), type);
    const nativeElements = await page.locator('body').evaluate(body => [...body.children].map(element => element.tagName));
    console.log(`Chrome stable ${type} native body elements: ${nativeElements.join(', ')}`);
    await clickAction(worker, page, await getTabId(worker, page));
    await viewerState(page, 'ready');
    assert.equal(await page.locator('.uj-row[data-path="profile.name"] .uj-string').textContent(), '"Ada"');
    await action(page, 'toggle-raw').click();
    assert.equal(await role(page, 'raw').textContent(), source, 'native UI text must stay out of Raw');
  }
});

test('Chrome stable leaves HTML untouched and renders JSON markup payloads inert', { timeout: 30_000 }, async t => {
  const source = JSON.stringify(Object.fromEntries(inertPayloads.map(payload => [payload, payload])));
  const session = await stableSession(t, { '/chrome-payload': ['application/json', source] });
  if (!session) return;
  const { page } = session;
  const assertInert = monitorCanary(page);
  await session.visit('/index.html');
  await session.click();
  await page.locator('#unfold-json-note').waitFor();
  assert.equal(await page.locator('#original').textContent(), 'Original HTML content');
  assert.equal(await page.locator(root).count(), 0);

  await session.visit('/chrome-payload');
  await session.click();
  await viewerState(page, 'ready');
  assert.deepEqual(await page.locator('.uj-key').allTextContents(), inertPayloads.map(value => JSON.stringify(value)));
  await assertInert();
  await action(page, 'toggle-raw').click();
  assert.equal(await role(page, 'raw').textContent(), source);
  await assertInert();
});

test('Chrome stable preserves a big number as written', { timeout: 30_000 }, async t => {
  const token = '12345678901234567890';
  const session = await stableSession(t, { '/chrome-big-number': ['application/json', `{"big":${token}}`] });
  if (!session) return;
  await session.visit('/chrome-big-number');
  await session.click();
  await viewerState(session.page, 'ready');
  assert.equal(await session.page.locator('.uj-number').textContent(), token);
});

test('Chrome stable with file access off opens the file-access notice and marks the tab', { timeout: 30_000 }, async t => {
  const session = await stableSession(t);
  if (!session) return;
  const { context, id, page, network, currentWorker } = session;
  const allowed = async () => (await currentWorker()).evaluate(() => chrome.extension.isAllowedFileSchemeAccess());
  if (await allowed()) {
    const management = await context.newPage();
    await management.goto('chrome://extensions/?id=' + id);
    const configurable = await management.evaluate(() => Boolean(chrome.developerPrivate?.updateExtensionConfiguration));
    if (!configurable) return t.skip('Chrome did not expose a file-access control for this profile');

    // Changing file access reloads the unpacked extension. Developer mode
    // lets Chrome enable it again after the reload in this temporary profile.
    await management.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    await management.waitForFunction(() => new Promise(resolve =>
      chrome.developerPrivate.getProfileConfiguration(profile => resolve(profile.inDeveloperMode))));
    await management.evaluate(extensionId => chrome.developerPrivate.updateExtensionConfiguration({
      extensionId, fileAccess: false,
    }), id);
    await management.waitForFunction(extensionId => new Promise(resolve => {
      chrome.developerPrivate.getExtensionInfo(extensionId, info =>
        resolve(info?.state === 'ENABLED' && info.fileAccess.isActive === false));
    }), id);
    await management.close();
  }
  assert.equal(await allowed(), false, 'the active extension has file access off');
  const fixture = join(await robustTemp(t), 'chrome-file.json');
  await writeFile(fixture, rawJson);
  const url = pathToFileURL(fixture).href;
  network.allowLocalFile(url);
  await page.goto(url);
  const [settings] = await Promise.all([context.waitForEvent('page', { timeout: 5000 }), session.click()]);
  await settings.waitForURL(`chrome-extension://${id}/options.html*`);
  await settings.locator('#file-access-note').waitFor();
  assert.match(await settings.locator('#file-access-note').textContent(), /Allow access to file URLs/);
  assert.equal(await session.badge(), '!');
  assert.equal(await page.locator(root).count(), 0);
});

test('Chrome stable opens a roughly 10 MB response to a virtualized tree', { timeout: 30_000 }, async t => {
  const session = await stableSession(t, async () => ({
    '/chrome-10mb': ['application/json', await generateLargeFixture()],
  }));
  if (!session) return;
  const { page } = session;
  await session.visit('/chrome-10mb');
  const start = performance.now();
  await session.click();
  await viewerState(page, 'ready');
  await paint(page);
  const elapsed = performance.now() - start;
  console.log(`Chrome stable 10 MB ready through two frames: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 5000, `ready took ${elapsed.toFixed(1)} ms`);
  assert.ok(await page.locator('.uj-row').count() <= 300);
});
