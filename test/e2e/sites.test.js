import test from 'node:test';
import assert from 'node:assert/strict';
import { getServiceWorker, launchExtension, rawJson, recordRequests, serveFixtures } from './helpers.js';

const ipPattern = 'http://127.0.0.1/*';
const wildcardIpPattern = '*://127.0.0.1/*';
const localhostPattern = 'http://localhost/*';
const scriptId = 'unfold-json-auto';
const root = '#unfold-json-root';

async function openSession(t) {
  const server = await serveFixtures(t);
  const context = await launchExtension(t);
  const recorder = recordRequests(context, server);
  t.after(() => recorder.assertAllowed());
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  const ipJson = server.origin + '/data.json';
  const localhostJson = server.localhostOrigin + '/data.json';

  async function openJson(url, formatted) {
    recorder.allowFixture(url);
    await page.goto(url);
    if (formatted) {
      await page.locator(`${root}[data-state="ready"]`).waitFor();
    } else {
      const raw = page.locator('body > pre');
      await raw.waitFor();
      assert.equal(await raw.textContent(), rawJson, url);
      assert.equal(await page.locator(root).count(), 0, url);
    }
  }

  return {
    worker, page, ipJson, localhostJson, openJson,
    openOptions: () => page.goto(new URL('/options.html', worker.url()).href),
    setAutoSites: sites => worker.evaluate(patterns => globalThis.__ujTest.setAutoSites(patterns), sites),
    getAutoSites: () => worker.evaluate(() => globalThis.__ujTest.getAutoSites()),
    registered: () => worker.evaluate(id => chrome.scripting.getRegisteredContentScripts({ ids: [id] }),
      scriptId),
  };
}

async function assertMatches(session, patterns) {
  const scripts = await session.registered();
  assert.equal(scripts.length, 1);
  assert.deepEqual([...scripts[0].matches].sort(), [...patterns].sort());
}

function siteRow(page, pattern) {
  return page.locator(`#site-list li[data-pattern=${JSON.stringify(pattern)}]`);
}

async function addSite(page, input) {
  await page.locator('#site-input').fill(input);
  await page.locator('#site-form button[type="submit"]').click();
}

test('chosen sites format only the matching hostname and clearing the list unregisters the script', async t => {
  const session = await openSession(t);
  const { ipJson, localhostJson, openJson } = session;

  await session.setAutoSites([wildcardIpPattern]);
  await assertMatches(session, [wildcardIpPattern]);
  await openJson(ipJson, true);
  await openJson(localhostJson, false);

  await session.setAutoSites([localhostPattern]);
  await assertMatches(session, [localhostPattern]);
  await openJson(localhostJson, true);
  await openJson(ipJson, false);

  assert.deepEqual(await session.setAutoSites([]), []);
  assert.deepEqual(await session.registered(), []);
  await openJson(localhostJson, false);
  await openJson(ipJson, false);
});

test('all-websites mode takes precedence and preserves the chosen sites across both toggles', async t => {
  const session = await openSession(t);
  const { worker, ipJson, localhostJson, openJson } = session;
  const sites = [localhostPattern];
  await session.setAutoSites(sites);
  await assertMatches(session, sites);

  await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat());
  assert.equal(await worker.evaluate(() => globalThis.__ujTest.isAutoFormatEnabled()), true);
  await assertMatches(session, [ipPattern]);
  assert.deepEqual(await session.getAutoSites(), sites);
  await openJson(ipJson, true);
  await openJson(localhostJson, false);

  await worker.evaluate(() => globalThis.__ujTest.disableAutoFormat());
  assert.equal(await worker.evaluate(() => globalThis.__ujTest.isAutoFormatEnabled()), false);
  assert.deepEqual(await session.getAutoSites(), sites);
  await assertMatches(session, sites);
  await openJson(localhostJson, true);
  await openJson(ipJson, false);
});

test('setAutoSites drops invalid and non-canonical entries before storing and registering', async t => {
  const session = await openSession(t);
  const sites = [localhostPattern, ipPattern];
  assert.deepEqual(await session.setAutoSites([
    '*', localhostPattern, null, 'http://localhost', '<all_urls>', ipPattern, localhostPattern,
  ]), sites);
  assert.deepEqual(await session.getAutoSites(), sites);
  await assertMatches(session, sites);
});

test('options adds an active site and removes it from the list and storage', async t => {
  const session = await openSession(t);
  const { page } = session;
  await session.openOptions();
  await addSite(page, 'http://localhost');

  const row = siteRow(page, localhostPattern);
  const state = row.locator('[data-role="site-state"]').filter({ hasText: /^Active$/ });
  await state.waitFor();
  assert.deepEqual(await session.getAutoSites(), [localhostPattern]);

  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('#site-list li').waitFor({ state: 'detached' });
  assert.deepEqual(await session.getAutoSites(), []);
});

test('options reports invalid and duplicate sites without adding list entries', async t => {
  const session = await openSession(t);
  const { page } = session;
  await session.openOptions();

  await addSite(page, '*');
  await page.locator('#status').filter({ hasText: /\S/ }).waitFor();
  assert.equal(await page.locator('#site-list li').count(), 0);
  assert.deepEqual(await session.getAutoSites(), []);

  await addSite(page, 'http://localhost');
  await page.locator('#status').filter({ hasText: /^Added http:\/\/localhost\.$/ }).waitFor();
  await addSite(page, 'http://localhost');
  await page.locator('#status').filter({ hasText: /^Already added\.$/ }).waitFor();
  assert.equal(await page.locator('#site-list li').count(), 1);
  assert.deepEqual(await session.getAutoSites(), [localhostPattern]);
});

test('stored sites without host access render as Needs access and stay out of registered matches', async t => {
  const session = await openSession(t);
  const { page, worker } = session;
  const missing = 'https://example.com/*';
  await session.setAutoSites([localhostPattern]);
  await assertMatches(session, [localhostPattern]);

  await session.openOptions();
  await siteRow(page, localhostPattern).waitFor();
  const sites = [missing, ipPattern];
  assert.equal(await worker.evaluate(pattern => chrome.permissions.contains({ origins: [pattern] }),
    missing), false);
  await worker.evaluate(autoSites => chrome.storage.local.set({ autoSites }), sites);

  const row = siteRow(page, missing);
  await row.locator('[data-role="site-state"]').filter({ hasText: /^Needs access$/ }).waitFor();
  await row.getByRole('button', { name: 'Grant access', exact: true }).waitFor();
  await page.waitForFunction(async ({ id, pattern }) => {
    const [script] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    return script?.matches?.includes(pattern);
  }, { id: scriptId, pattern: ipPattern });
  await assertMatches(session, [ipPattern]);
  assert.deepEqual(await session.getAutoSites(), sites);
});
