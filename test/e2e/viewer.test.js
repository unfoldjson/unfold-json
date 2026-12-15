import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  generateLargeFixture, getServiceWorker, getTabId, inject, invalidJson, launchExtension,
  rawJson, recordRequests, serveFixtures,
} from './helpers.js';

const rootSelector = '#unfold-json-root';
const readySelector = `${rootSelector}[data-state="ready"]`;
const row = (page, path) => page.locator(
  `${rootSelector} .uj-row[data-path=${JSON.stringify(path)}]`,
);
const treeRoot = page => row(page, '');
const role = (page, name) => page.locator(`${rootSelector} [data-role="${name}"]`);
const action = (page, name) => page.locator(`${rootSelector} [data-action="${name}"]`);
const toggle = (page, path) => row(page, path).locator('button.uj-toggle');

async function openSession(t, fixtures) {
  const server = await serveFixtures(t, fixtures);
  const context = await launchExtension(t);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  return { server, context, worker, page };
}

async function openFixture(session, path, shouldInject = true) {
  const { page, server, worker } = session;
  await page.goto(server.origin + path);
  if (shouldInject) {
    await inject(worker, page);
    await page.locator(readySelector).waitFor();
  }
}

async function waitForText(locator, expected) {
  await locator.filter({ hasText: expected }).waitFor();
  assert.equal((await locator.textContent()).trim(), expected);
}

async function waitForToggle(page, path, expanded) {
  await toggle(page, path).and(page.locator(`[aria-expanded="${expanded}"]`)).waitFor();
}

async function openStandalone(context, worker) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${new URL(worker.url()).hostname}/viewer.html`);
  const textarea = page.locator('textarea').first();
  await textarea.fill('{"pasted":[1,true]}');

  // Some pages render while typing. A page with an explicit submit button
  // can render on demand using its accessible label.
  const submit = page.getByRole('button', { name: /view|format|parse|render|load|show/i }).first();
  await page.locator(readySelector).or(submit).first().waitFor();
  if (await page.locator(readySelector).count() === 0) await submit.click();
  await page.locator(readySelector).waitFor();
  await action(page, 'expand-all').click();
  await row(page, 'pasted').waitFor();
  return page;
}

async function copySelection(page) {
  const name = row(page, 'profile.name');
  await name.click();
  await name.and(page.locator('.uj-selected')).waitFor();
  await action(page, 'copy-path').click();
  await waitForText(role(page, 'status'), 'Copied path');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'profile.name');
  await action(page, 'copy-value').click();
  await waitForText(role(page, 'status'), 'Copied value');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'Ada');
}

test('click injection renders styled rows and supports toggles and bulk expansion', async t => {
  const session = await openSession(t);
  const { page } = session;
  await openFixture(session, '/data.json', false);
  const original = page.locator('body > pre');
  await original.waitFor();
  await inject(session.worker, page);
  await page.locator(readySelector).waitFor();
  await original.waitFor({ state: 'hidden' });

  assert.equal(await treeRoot(page).getAttribute('data-node-id'), '0');
  assert.equal(await treeRoot(page).getAttribute('data-depth'), '0');
  await action(page, 'expand-all').click();
  const key = row(page, 'profile.name').locator('span.uj-key');
  await key.waitFor();
  assert.match((await key.textContent()).trim(), /^(?:"name"|name)$/);
  for (const [path, type] of [
    ['profile.name', 'string'], ['profile.active', 'boolean'], ['items[0]', 'number'], ['items[1]', 'null'],
  ]) {
    await row(page, path).locator(`span.uj-value.uj-${type}`).waitFor();
  }
  assert.ok(await page.locator(`${rootSelector} .uj-closing`).count() > 0);
  assert.equal(await page.locator(`${rootSelector} .uj-closing[data-path]`).count(), 0);

  await waitForToggle(page, 'profile', true);
  await toggle(page, 'profile').click();
  await waitForToggle(page, 'profile', false);
  await waitForText(row(page, 'profile').locator('.uj-summary'), '{2}');
  await row(page, 'profile.name').waitFor({ state: 'detached' });
  await toggle(page, 'profile').click();
  await row(page, 'profile.name').waitFor();
  await toggle(page, 'items').click();
  await waitForText(row(page, 'items').locator('.uj-summary'), '[2]');

  await action(page, 'collapse-all').click();
  await waitForToggle(page, '', false);
  assert.equal(await page.locator(`${rootSelector} .uj-row`).count(), 1);
  await action(page, 'expand-all').click();
  await waitForToggle(page, '', true);
  await row(page, 'items[1]').waitFor();
});

test('raw toggle preserves the original response text including whitespace', async t => {
  const session = await openSession(t);
  const { page } = session;
  await openFixture(session, '/data.json');
  await action(page, 'toggle-raw').click();
  await page.locator(`${readySelector}[data-view="raw"]`).waitFor();
  await role(page, 'raw').waitFor();
  assert.equal(await role(page, 'raw').textContent(), rawJson);
  await action(page, 'toggle-raw').click();
  await page.locator(`${readySelector}[data-view="tree"]`).waitFor();
  await role(page, 'raw').waitFor({ state: 'hidden' });
  await treeRoot(page).waitFor();
});

test('selecting a row copies its path and plain value and updates status', async t => {
  const session = await openSession(t);
  const { context, server, page } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await openFixture(session, '/data.json');
  await action(page, 'expand-all').click();
  await copySelection(page);
});

test('search navigates matches and reveals a distant row inside collapsed ancestors', async t => {
  const body = JSON.stringify({
    first: 'needle',
    filler: Array.from({ length: 400 }, (_, index) => index),
    deep: { nested: { needleKey: 'found by key' } },
  });
  const session = await openSession(t, { '/search.json': ['application/json', body] });
  const { page } = session;
  await openFixture(session, '/search.json');
  await action(page, 'collapse-all').click();
  await waitForToggle(page, '', false);
  await toggle(page, '').click();
  await waitForToggle(page, 'deep', false);
  await toggle(page, 'filler').click();

  const search = role(page, 'search');
  const count = role(page, 'match-count');
  await search.fill('absent');
  await waitForText(count, '0 results');
  await search.fill('NEEDLE');
  await waitForText(count, '1 / 2');
  await row(page, 'first').and(page.locator('.uj-current-match')).waitFor();
  await action(page, 'search-next').click();
  await waitForText(count, '2 / 2');
  const match = row(page, 'deep.nested.needleKey').and(page.locator('.uj-current-match'));
  await match.waitFor();
  await page.waitForFunction(() => {
    const viewport = document.querySelector('#unfold-json-root [data-role="viewport"]');
    const current = viewport?.querySelector('.uj-current-match[data-path="deep.nested.needleKey"]');
    const bounds = viewport?.getBoundingClientRect();
    const rowBounds = current?.getBoundingClientRect();
    return rowBounds && bounds && rowBounds.top >= bounds.top - 1
      && rowBounds.bottom <= bounds.bottom + 1;
  });
  await action(page, 'search-prev').click();
  await waitForText(count, '1 / 2');
  await row(page, 'first').and(page.locator('.uj-current-match')).waitFor();
  // Collapse the filler to bring the deep ancestor rows back into the DOM.
  await toggle(page, 'filler').click();
  await waitForToggle(page, 'deep', true);
  await waitForToggle(page, 'deep.nested', true);
  await search.press('Enter');
  await waitForText(count, '2 / 2');
  await search.press('Shift+Enter');
  await waitForText(count, '1 / 2');
  await search.fill('');
  await page.waitForFunction(() =>
    document.querySelector('#unfold-json-root [data-role="match-count"]')?.textContent.trim() === '');
});

test('theme cycles from system to light to dark and survives reload and reinjection', async t => {
  const session = await openSession(t);
  const { page, worker } = session;
  await page.emulateMedia({ colorScheme: 'dark' });
  await openFixture(session, '/data.json');
  await page.locator(`${readySelector}[data-theme-setting="system"][data-theme="dark"]`).waitFor();
  await action(page, 'theme').click();
  await page.locator(`${readySelector}[data-theme-setting="light"][data-theme="light"]`).waitFor();
  await action(page, 'theme').click();
  await page.locator(`${readySelector}[data-theme-setting="dark"][data-theme="dark"]`).waitFor();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await inject(worker, page);
  await page.locator(`${readySelector}[data-theme-setting="dark"][data-theme="dark"]`).waitFor();
});

test('invalid JSON shows the error coordinates and preserves raw text', async t => {
  const session = await openSession(t);
  const { page, worker } = session;
  await openFixture(session, '/invalid.json', false);
  await inject(worker, page);
  await page.locator(`${rootSelector}[data-state="error"]`).waitFor();
  await role(page, 'error').waitFor();
  assert.match(await role(page, 'error').textContent(), /\bline 3, column 10\b/i);
  await role(page, 'raw').waitFor();
  assert.equal(await role(page, 'raw').textContent(), invalidJson);
});

test('click injection recognizes a plain text JSON document', async t => {
  const session = await openSession(t);
  await openFixture(session, '/plain.txt');
  await action(session.page, 'expand-all').click();
  await row(session.page, '[0].plain').waitFor();
});

test('click injection on HTML shows an inline note and preserves the page', async t => {
  const session = await openSession(t);
  const { page, worker } = session;
  await openFixture(session, '/index.html', false);
  await inject(worker, page);
  await waitForText(page.locator('#unfold-json-note'), "This page doesn't look like JSON.");
  await waitForText(page.locator('#original'), 'Original HTML content');
  assert.equal(await page.locator(rootSelector).count(), 0);
  await page.locator('#unfold-json-note').waitFor({ state: 'detached' });
});

test('auto-format handles JSON navigation, leaves HTML alone and stops when disabled', async t => {
  const session = await openSession(t);
  const { page, worker } = session;
  const registered = () => worker.evaluate(async () =>
    (await chrome.scripting.getRegisteredContentScripts()).flatMap(script => script.matches));
  await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat());
  assert.equal(await worker.evaluate(() => globalThis.__ujTest.isAutoFormatEnabled()), true);
  assert.ok((await registered()).includes('http://127.0.0.1/*'));

  await openFixture(session, '/data.json', false);
  await page.locator(readySelector).waitFor();
  await openFixture(session, '/index.html', false);
  await waitForText(page.locator('#original'), 'Original HTML content');
  assert.equal(await page.locator(`${rootSelector}, #unfold-json-note`).count(), 0);

  await worker.evaluate(() => globalThis.__ujTest.disableAutoFormat());
  assert.equal(await worker.evaluate(() => globalThis.__ujTest.isAutoFormatEnabled()), false);
  assert.deepEqual(await registered(), []);
  await openFixture(session, '/data.json', false);
  assert.equal(await page.locator(rootSelector).count(), 0);
  assert.match(await page.locator('body').textContent(), /"profile"/);
});

test('the extension viewer page renders JSON entered in the paste field', async t => {
  const context = await launchExtension(t);
  const worker = await getServiceWorker(context);
  const page = await openStandalone(context, worker);
  await row(page, 'pasted[1]').locator('.uj-boolean').waitFor();
});

test('10 MB JSON becomes ready quickly and stays virtualized during scrolling', async t => {
  const body = await generateLargeFixture();
  assert.ok(body.byteLength >= 9_000_000 && body.byteLength <= 11_000_000,
    `expected roughly 10 MB, got ${body.byteLength} bytes`);
  const session = await openSession(t, { '/large.json': ['application/json', body] });
  const { page, worker } = session;
  const navigationStart = performance.now();
  await openFixture(session, '/large.json', false);
  await page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  console.log(`10 MB raw page settle: ${(performance.now() - navigationStart).toFixed(1)} ms`);

  const tabId = await getTabId(worker, page);
  const ready = page.locator(readySelector);
  const start = performance.now();
  await inject(worker, page, tabId);
  await ready.waitFor();
  const total = performance.now() - start;
  const [parse, render] = await ready.evaluate(element =>
    [element.dataset.parseMs, element.dataset.renderMs]);
  console.log(`10 MB ready: parse=${parse} ms, render=${render} ms, total=${total.toFixed(1)} ms`);
  for (const [name, value] of [['parse', parse], ['render', render]]) {
    assert.ok(value?.trim() && Number.isFinite(Number(value)) && Number(value) >= 0,
      `invalid ${name} time: ${value}`);
  }
  assert.ok(total < 2000, `ready took ${total.toFixed(1)} ms`);

  async function measureAction(name, expanded) {
    // Start the timer in the browser so locator actionability checks are outside the budget.
    const elapsed = await action(page, name).evaluate((button, expected) => {
      const root = document.querySelector('#unfold-json-root');
      const start = performance.now();
      button.click();
      return new Promise((resolve, reject) => {
        function check() {
          const rootToggle = root.querySelector('.uj-row[data-path=""] button.uj-toggle');
          const rows = root.querySelectorAll('.uj-row').length;
          const time = performance.now() - start;
          if (rootToggle?.getAttribute('aria-expanded') === String(expected)
            && (expected ? rows > 1 : rows === 1)) {
            resolve(time);
          } else if (time >= 1000) {
            reject(new Error(`Root did not reach expanded=${expected} within 1000 ms`));
          } else {
            requestAnimationFrame(check);
          }
        }
        requestAnimationFrame(check);
      });
    }, expanded);
    console.log(`10 MB ${name}: ${elapsed.toFixed(1)} ms`);
    assert.ok(elapsed < 1000, `${name} took ${elapsed.toFixed(1)} ms`);
  }

  await measureAction('collapse-all', false);
  await measureAction('expand-all', true);
  await waitForToggle(page, 'records[0].details', true);
  const samples = await role(page, 'viewport').evaluate(async viewport => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const maxScroll = viewport.scrollHeight - viewport.clientHeight;
    const steps = [];
    for (const fraction of [0, 0.125, 0.25, 0.5, 0.75, 0.875, 1]) {
      const start = await frame();
      viewport.scrollTop = fraction * maxScroll;
      const afterScroll = await frame();
      const afterPaint = await frame();
      steps.push({
        fraction,
        maxScroll,
        scrollTop: viewport.scrollTop,
        rowCount: viewport.querySelectorAll('.uj-row').length,
        firstId: viewport.querySelector('.uj-row')?.dataset.nodeId,
        frameTime: Math.max(afterScroll - start, afterPaint - afterScroll),
      });
    }
    return steps;
  });
  const maxFrameTime = Math.max(...samples.map(sample => sample.frameTime));
  console.log(`10 MB scroll: max frame ${maxFrameTime.toFixed(1)} ms`);
  for (const { fraction, maxScroll, scrollTop, rowCount, firstId } of samples) {
    assert.ok(maxScroll > 0, 'expected a scrollable tree');
    // Above 2^23 px, Chromium's float precision and pixel snapping can shift scrollTop by more than 1 px.
    assert.ok(Math.abs(scrollTop - fraction * maxScroll) <= 2, `viewport did not reach ${fraction}`);
    assert.ok(rowCount > 0 && rowCount <= 300, `${rowCount} DOM rows at ${fraction}`);
    assert.ok(firstId, `missing rows at ${fraction}`);
  }
  assert.ok(new Set(samples.map(sample => sample.firstId)).size >= 3, 'rows did not change while scrolling');
  assert.ok(maxFrameTime < 100, `slowest scroll frame took ${maxFrameTime.toFixed(1)} ms`);
  await role(page, 'viewport').evaluate(viewport => { viewport.scrollTop = 0; });
  await treeRoot(page).waitFor();
  await measureAction('collapse-all', false);
});

test('10 MB auto-format navigation', async t => {
  const body = await generateLargeFixture();
  const session = await openSession(t, { '/large-auto-format.json': ['application/json', body] });
  const { page, worker } = session;
  await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat());
  try {
    const start = performance.now();
    await openFixture(session, '/large-auto-format.json', false);
    await page.locator(readySelector).waitFor();
    const total = performance.now() - start;
    console.log(`10 MB auto-format goto→ready: ${total.toFixed(1)} ms`);
    assert.ok(total < 4000, `auto-format ready took ${total.toFixed(1)} ms`);
  } finally {
    await worker.evaluate(() => globalThis.__ujTest.disableAutoFormat());
  }
});

test('a full viewer session sends no requests outside navigated fixtures and extension URLs', async t => {
  const server = await serveFixtures(t);
  const context = await launchExtension(t);
  const recorder = recordRequests(context, server);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  const session = { server, worker, page };
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });

  recorder.allowFixture(server.origin + '/index.html');
  await openFixture(session, '/index.html', false);
  await inject(worker, page);
  await page.locator('#unfold-json-note').waitFor();
  recorder.allowFixture(server.origin + '/data.json');
  await openFixture(session, '/data.json');
  await role(page, 'search').fill('Ada');
  await waitForText(role(page, 'match-count'), '1 / 1');
  await copySelection(page);
  await action(page, 'theme').click();
  await page.locator(`${readySelector}[data-theme-setting="light"]`).waitFor();
  const standalone = await openStandalone(context, worker);
  await standalone.waitForLoadState('load');

  assert.ok(server.requests.some(({ url }) => url === server.origin + '/data.json'),
    'the fixture server did not record the JSON navigation');
  recorder.assertAllowed();
});
