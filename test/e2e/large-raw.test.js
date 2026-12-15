// Run with: npm run build:test && node --test --test-concurrency=1 test/e2e/large-raw.test.js
// Fixture setup if scratch/data is missing: node scratch/gen.mjs 10 25 60 100 200
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { getServiceWorker, getTabId, inject, launchExtension, recordRequests, repoRoot } from './helpers.js';

const MiB = 1024 * 1024;
const options = { timeout: 180_000 };
const root = '#unfold-json-root';
const fixture = size => join(repoRoot, 'scratch', 'data', `api-${size}mb.json`);
const rawView = page => page.locator(`${root} [data-role="raw"]`);
const toggleRaw = page => page.locator(`${root} [data-action="toggle-raw"]`);

async function readSlice(file, start, length) {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await file.read(bytes, 0, length, start);
  assert.equal(bytesRead, length, 'fixture slice must be within the file');
  return bytes.toString('utf8');
}

async function makeInvalidFixture(t, sourceSize, byteLimit) {
  const dir = await mkdtemp(join(tmpdir(), 'uj-large-raw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'invalid.json');
  // Replace the opening quote of the first key so parsing can reject immediately.
  await writeFile(path, '{@');
  const end = byteLimit === undefined ? undefined : byteLimit - 1;
  await pipeline(createReadStream(fixture(sourceSize), { start: 2, end }),
    createWriteStream(path, { flags: 'a' }));
  return path;
}

async function serveFile(t, path, size, contentType) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: new URL(request.url, origin).href });
    if (request.url !== '/large.json') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': `${contentType}; charset=utf-8`,
      'Content-Length': size,
      'Cache-Control': 'no-store',
    });
    pipeline(createReadStream(path), response).catch(error => response.destroy(error));
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await listening;
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests };
}

async function openSession(t, server = { requests: [] }, fixtureUrl) {
  const context = await launchExtension(t);
  const recorder = recordRequests(context, server);
  if (fixtureUrl) recorder.allowFixture(fixtureUrl);
  const requests = [];
  context.on('request', request => requests.push(request.url()));
  const page = await context.newPage();
  const observation = { crashed: false, mounted: false, toleratedCrash: false };
  page.on('crash', () => { observation.crashed = true; });
  page.on('console', message => {
    if (message.text() === 'UJ test: viewer mounted') observation.mounted = true;
  });
  t.after(() => {
    assert.ok(!observation.crashed || observation.toleratedCrash, 'Chromium renderer crashed');
    recorder.assertAllowed();
    if (fixtureUrl) {
      assert.deepEqual(server.requests.filter(({ url }) => url === fixtureUrl),
        [{ method: 'GET', url: fixtureUrl }], 'only the test navigation should request the fixture');
    }
  });
  page.setDefaultTimeout(60_000);
  page.setDefaultNavigationTimeout(90_000);
  return { context, page, worker: await getServiceWorker(context), requests, observation };
}

async function openLocalFile(t, path) {
  const session = await openSession(t);
  const { page, worker } = session;
  await page.goto(`chrome-extension://${new URL(worker.url()).hostname}/viewer.html`);
  const input = page.locator('input[type="file"]');
  await input.evaluate(element => {
    // Capture before the viewer reads the file so the timing includes file I/O.
    element.addEventListener('change', () => { window.ujTestStart = performance.now(); },
      { capture: true, once: true });
  });
  await input.setInputFiles(path);
  return session;
}

async function waitForViewer(page, label, expectedState, paintSelector, budget = Infinity) {
  const viewer = page.locator(`${root}[data-state]`);
  await viewer.waitFor({ state: 'attached' });
  assert.equal(await viewer.getAttribute('data-state'), expectedState);
  const { elapsed, visible } = await viewer.evaluate(async (element, selector) => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    await frame();
    const target = element.querySelector(selector);
    return {
      elapsed: performance.now() - window.ujTestStart,
      visible: (target?.getBoundingClientRect().height ?? 0) > 0,
    };
  }, paintSelector);
  console.log(`${label}: ${expectedState} after ${elapsed.toFixed(1)} ms (two animation frames)`);
  assert.ok(Number.isFinite(elapsed) && elapsed < budget, `viewer took ${elapsed.toFixed(1)} ms`);
  assert.ok(visible, `expected a laid-out ${paintSelector} by the second frame`);
}

async function clickAndMeasure(button, label, budget = Infinity) {
  await button.waitFor();
  assert.ok(await button.isEnabled(), `${label} button must be enabled`);
  const elapsed = await button.evaluate(async element => {
    const start = performance.now();
    element.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now() - start;
  });
  console.log(`${label}: ${elapsed.toFixed(1)} ms (two animation frames)`);
  assert.ok(elapsed < budget, `${label} took ${elapsed.toFixed(1)} ms`);
}

// Each .uj-raw-line exposes data-start, its zero-based UTF-16 code-unit offset.
// Its textContent is the original slice, with any terminating newline omitted.
// These minified ASCII fixtures have no line endings and byte offsets equal character offsets.
async function checkRaw(page, path, size) {
  const raw = rawView(page);
  await raw.waitFor();
  assert.equal(await raw.getAttribute('data-virtualized'), 'true');
  const file = await open(path, 'r');
  let rowHeight;
  let segmentSize;
  try {
    for (const fraction of [0, 0.5, 1]) {
      const sample = await raw.evaluate(async (viewport, fraction) => {
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const maxScroll = viewport.scrollHeight - viewport.clientHeight;
        viewport.scrollTop = fraction * maxScroll;
        await frame();
        await frame();
        const bounds = viewport.getBoundingClientRect();
        const top = bounds.top + viewport.clientTop;
        const bottom = top + viewport.clientHeight;
        const elements = [...viewport.querySelectorAll('.uj-raw-line')];
        const walker = document.createTreeWalker(viewport, NodeFilter.SHOW_TEXT);
        let maxTextNode = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          maxTextNode = Math.max(maxTextNode, node.length);
        }
        return {
          maxScroll, scrollTop: viewport.scrollTop, maxTextNode, count: elements.length,
          rows: elements.length <= 300 && elements.map(element => {
            const rect = element.getBoundingClientRect();
            return {
              start: element.getAttribute('data-start'),
              text: element.textContent,
              height: rect.height,
              visible: rect.top < bottom && rect.bottom > top,
            };
          }),
        };
      }, fraction);

      assert.ok(sample.maxScroll > 0, 'raw element must be scrollable');
      assert.ok(Math.abs(sample.scrollTop - fraction * sample.maxScroll) <= 2,
        `raw viewport did not reach scroll fraction ${fraction}`);
      assert.ok(sample.count > 0 && sample.count <= 300, `${sample.count} rows at ${fraction}`);
      assert.ok(sample.maxTextNode < size, 'raw view contains a whole-document text node');

      let previousEnd;
      const visible = [];
      for (const row of sample.rows) {
        assert.match(row.start ?? '', /^\d+$/, 'each row exposes its original offset');
        const start = Number(row.start);
        const end = start + row.text.length;
        assert.ok(Number.isSafeInteger(start) && end <= size && end > start,
          `invalid raw row range [${start}, ${end})`);
        if (previousEnd !== undefined) assert.equal(start, previousEnd, 'raw rows must be contiguous and ordered');
        previousEnd = end;
        rowHeight ??= row.height;
        assert.ok(rowHeight > 0 && Math.abs(row.height - rowHeight) <= 1, 'raw rows have a fixed height');
        if (end < size) {
          segmentSize ??= row.text.length;
          assert.equal(row.text.length, segmentSize, 'minified rows have a fixed segment size');
        }
        assert.ok(row.text === await readSlice(file, start, row.text.length),
          `raw row differs from the original slice [${start}, ${end})`);
        if (row.visible) visible.push({ start, end });
      }
      assert.ok(visible.length > 0, `no visible raw rows at ${fraction}`);
      if (fraction === 0) assert.equal(visible[0].start, 0, 'first character is visible at the top');
      if (fraction === 0.5) {
        const middle = Math.floor(size / 2);
        assert.ok(visible.some(({ start, end }) => start <= middle && middle < end),
          'middle character is visible halfway down the raw viewport');
      }
      if (fraction === 1) assert.equal(visible.at(-1).end, size, 'final character is visible at the bottom');
    }
  } finally {
    await file.close();
  }
}

test('a 10 MiB local file opens as a tree and toggles to virtualized Raw', options, async t => {
  const path = fixture(10);
  const { size } = await stat(path);
  assert.ok(size < 20 * MiB);
  const { page } = await openLocalFile(t, path);
  await waitForViewer(page, '10 MiB file input', 'ready', '.uj-row');
  assert.equal(await page.locator(root).getAttribute('data-view'), 'tree');
  await clickAndMeasure(toggleRaw(page), '10 MiB Raw toggle', 1000);
  assert.equal(await page.locator(root).getAttribute('data-view'), 'raw');
  await checkRaw(page, path, size);
  await toggleRaw(page).click();
  await page.locator(`${root}[data-view="tree"] .uj-row`).first().waitFor();
  await rawView(page).waitFor({ state: 'hidden' });
});

test('invalid 18 MiB local JSON shows virtualized, scrollable Raw', options, async t => {
  const path = await makeInvalidFixture(t, 25, 18 * MiB);
  const { size } = await stat(path);
  assert.equal(size, 18 * MiB);
  const { page } = await openLocalFile(t, path);
  await waitForViewer(page, 'invalid 18 MiB file input', 'error', '[data-role="raw"] .uj-raw-line');
  await checkRaw(page, path, size);
});

for (const nominalSize of [60, 100]) {
  test(`invalid ${nominalSize} MiB local JSON shows the over-cap screen and a bounded preview`, options, async t => {
    const path = await makeInvalidFixture(t, nominalSize);
    const { size } = await stat(path);
    const session = await openLocalFile(t, path);
    await checkOverCap(session, path, size, `invalid ${nominalSize} MiB file input`,
      nominalSize === 60 ? 1000 : Infinity);
  });
}

const limitMessage = '[data-role="limit-message"]';

async function checkOverCap(session, path, size, label, budget) {
  const { context, page, requests } = session;
  await waitForViewer(page, label, 'raw-too-large', limitMessage, budget);
  // Labels say MB. X is the file's byte count divided by 2^20, rounded to one decimal.
  const displaySize = (size / MiB).toFixed(1);
  const viewer = page.locator(root);
  const message = viewer.locator(limitMessage);
  assert.equal((await message.textContent()).trim(),
    `This file is ${displaySize} MB. Free opens files up to 20 MB; Unfold JSON Pro opens larger files.`);
  assert.equal(await viewer.locator('.uj-row').count(), 0, 'over-cap screen must omit tree rows');
  const raw = rawView(page);
  assert.ok(await viewer.evaluate(element => {
    const raw = element.querySelector('[data-role="raw"]');
    return !raw || (!raw.querySelector('.uj-raw-line') && raw.textContent.length === 0);
  }), 'the initial over-cap screen must leave Raw empty');

  const getPro = viewer.locator('[data-action="get-pro"]');
  assert.deepEqual(await getPro.evaluate(element => ({
    tag: element.tagName,
    href: element.hasAttribute('href'),
    text: element.textContent.trim(),
  })), { tag: 'BUTTON', href: false, text: 'Get Pro' });
  const url = page.url();
  const navigations = [];
  const newPages = [];
  page.on('framenavigated', frame => navigations.push(frame.url()));
  context.on('page', opened => newPages.push(opened.url()));
  const requestsBeforeClick = requests.length;
  await getPro.click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(page.url(), url);
  assert.deepEqual(navigations, [], 'Get Pro must not navigate');
  assert.deepEqual(newPages, [], 'Get Pro must not open another page');
  assert.deepEqual(requests.slice(requestsBeforeClick), [], 'Get Pro must not request any URLs');
  assert.equal(await viewer.getAttribute('data-state'), 'raw-too-large');

  await clickAndMeasure(viewer.locator('button[data-action="show-preview"]'), `${label} preview`, 1000);
  assert.equal(await raw.isVisible(), true, 'preview must be visible after two animation frames');
  // The preview contract uses UTF-16 code units, equal to bytes in these ASCII fixtures.
  if (await raw.getAttribute('data-virtualized') === 'true') {
    await checkRaw(page, path, MiB);
  } else {
    const file = await open(path, 'r');
    try {
      const preview = await raw.textContent();
      assert.equal(preview.length, MiB);
      assert.ok(preview === await readSlice(file, 0, MiB),
        'preview must contain exactly the first MiB of the original text');
    } finally {
      await file.close();
    }
  }
}

async function openLink(session, url, label, allowPremountCrash) {
  const { page, worker, observation } = session;
  try {
    await page.goto(url);
    const tabId = await getTabId(worker, page);
    await page.evaluate(selector => {
      // Emit an observable mount signal even if the renderer crashes before Playwright can query it.
      const observer = new MutationObserver(() => {
        if (!document.querySelector(selector)) return;
        console.log('UJ test: viewer mounted');
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true, attributes: true });
      window.ujTestStart = performance.now();
    }, root);
    await inject(worker, page, tabId);
    await page.locator(root).waitFor({ state: 'attached' });
    observation.mounted = true;
  } catch (error) {
    if (!allowPremountCrash || !observation.crashed || observation.mounted) throw error;
    observation.toleratedCrash = true;
    console.log(`${label}: Chromium tab crashed before the viewer mounted`);
    return false;
  }
  console.log(`${label}: viewer mounted before any tab crash`);
  return true;
}

for (const nominalSize of [25, 60, 100, 200]) {
  const path = fixture(nominalSize);
  const budget = nominalSize <= 60 ? 1000 : Infinity;

  test(`${nominalSize} MiB local file shows the over-cap screen and a bounded preview`, options, async t => {
    const { size } = await stat(path);
    const session = await openLocalFile(t, path);
    await checkOverCap(session, path, size, `${nominalSize} MiB file input`, budget);
  });

  const contentTypes = nominalSize >= 100 ? ['application/json', 'text/plain'] : ['application/json'];
  for (const contentType of contentTypes) {
    test(`${nominalSize} MiB ${contentType} link shows the over-cap screen if Chromium reaches the viewer`,
      options, async t => {
        const { size } = await stat(path);
        const server = await serveFile(t, path, size, contentType);
        const url = server.origin + '/large.json';
        const label = `${nominalSize} MiB ${contentType} click injection`;
        const session = await openSession(t, server, url);
        if (await openLink(session, url, label, nominalSize >= 100)) {
          await checkOverCap(session, path, size, label, budget);
        }
      });
  }
}
