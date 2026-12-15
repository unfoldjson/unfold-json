// Run with: npm run build:test && node --test --test-concurrency=1 test/e2e/large-raw.test.js
// Fixture setup if scratch/data is missing: node scratch/gen.mjs 60 100 200
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, mkdtemp, open, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pipeline } from 'node:stream/promises';
import { getServiceWorker, inject, launchExtension, recordRequests, repoRoot } from './helpers.js';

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

async function makeUnderCapFixture(t) {
  const original = fixture(100);
  const cap = 100 * MiB;
  const suffix = '],"links":{"next":null,"prev":null}}';
  assert.ok((await stat(original)).size > cap, 'source fixture should be over the cap');
  const file = await open(original, 'r');
  let cut;
  try {
    const start = cap - 64 * 1024;
    const tail = await readSlice(file, start, cap - suffix.length - start);
    // This prefix identifies a top-level record from scratch/gen.mjs.
    const records = [...tail.matchAll(/,\{"id":\d+,"uuid":"/g)];
    assert.ok(records.length, 'expected a record boundary near the cap');
    cut = start + records.at(-1).index;
  } finally {
    await file.close();
  }

  const dir = await mkdtemp(join(tmpdir(), 'uj-large-raw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'under-cap.json');
  await pipeline(createReadStream(original, { end: cut - 1 }), createWriteStream(path));
  await appendFile(path, suffix);
  const { size } = await stat(path);
  assert.ok(size > 90 * MiB && size <= cap, `expected >90 and <=100 MiB, got ${size} bytes`);
  return path;
}

async function serveFile(t, path, size) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: new URL(request.url, origin).href });
    if (request.url !== '/large.json') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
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
  const page = await context.newPage();
  let crashed = false;
  page.on('crash', () => { crashed = true; });
  t.after(() => {
    assert.equal(crashed, false, 'Chromium renderer crashed');
    recorder.assertAllowed();
  });
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(60_000);
  return { page, worker: await getServiceWorker(context) };
}

async function readState(page, label, start) {
  const viewer = page.locator(`${root}[data-state]`);
  await viewer.waitFor();
  const state = await viewer.getAttribute('data-state');
  console.log(`${label}: ${state} after ${(performance.now() - start).toFixed(1)} ms`);
  return state;
}

async function openLocalFile(t, path) {
  const { page, worker } = await openSession(t);
  await page.goto(`chrome-extension://${new URL(worker.url()).hostname}/viewer.html`);
  const start = performance.now();
  await page.locator('input[type="file"]').setInputFiles(path);
  return { page, start };
}

async function showRaw(page, label, budget) {
  await page.locator(`${root}[data-state="ready"][data-view="tree"] .uj-row`).first().waitFor();
  const { elapsed, hasPaintableRow } = await toggleRaw(page).evaluate(async button => {
    const start = performance.now();
    button.click();
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    await frame();
    const elapsed = performance.now() - start;
    const row = document.querySelector('#unfold-json-root [data-role="raw"] .uj-raw-line');
    return { elapsed, hasPaintableRow: (row?.getBoundingClientRect().height ?? 0) > 0 };
  });
  console.log(`${label} Raw toggle: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < budget, `Raw toggle took ${elapsed.toFixed(1)} ms (budget ${budget} ms)`);
  assert.equal(await page.locator(root).getAttribute('data-view'), 'raw');
  assert.ok(hasPaintableRow, 'a raw row must be laid out by the second frame');
}

// Each .uj-raw-line exposes data-start, its zero-based UTF-16 code-unit offset.
// Its textContent is the original slice, with any terminating newline omitted.
// These minified ASCII fixtures have no line endings and byte offsets equal character offsets.
async function checkRaw(page, path, positions) {
  const raw = rawView(page);
  await raw.waitFor();
  assert.equal(await raw.getAttribute('data-virtualized'), 'true');
  const { size } = await stat(path);
  const file = await open(path, 'r');
  let rowHeight;
  let segmentSize;
  try {
    for (const fraction of positions) {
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

test('click injection on 60 MiB paints virtualized Raw in under 1 s and returns to Pretty', options, async t => {
  const path = fixture(60);
  const { size } = await stat(path);
  assert.ok(size > 59 * MiB && size <= 61 * MiB);
  const server = await serveFile(t, path, size);
  const url = server.origin + '/large.json';
  const { page, worker } = await openSession(t, server, url);
  await page.goto(url);
  const start = performance.now();
  await inject(worker, page);
  assert.equal(await readState(page, '60 MiB click injection', start), 'ready');
  await showRaw(page, '60 MiB', 1000);
  await checkRaw(page, path, [0, 0.5, 1]);
  await toggleRaw(page).click();
  await page.locator(`${root}[data-state="ready"][data-view="tree"] .uj-row`).first().waitFor();
  await rawView(page).waitFor({ state: 'hidden' });
});

test('a local file just under 100 MiB opens as tree and paints virtualized Raw', options, async t => {
  const path = await makeUnderCapFixture(t);
  const { page, start } = await openLocalFile(t, path);
  assert.equal(await readState(page, 'Under-cap file input', start), 'ready');
  await showRaw(page, 'Under-cap file', 8000);
  await checkRaw(page, path, [0, 0.5, 1]);
});

test('a 200 MiB local file shows the 100 MB message and virtualized Raw', options, async t => {
  const path = fixture(200);
  const { size } = await stat(path);
  assert.ok(size > 199 * MiB && size < 201 * MiB);
  const { page, start } = await openLocalFile(t, path);
  assert.equal(await readState(page, '200 MiB file input', start), 'raw-too-large');
  await t.test('inline size message', async () => {
    const message = 'This file is larger than 100 MB, so it is shown as raw text.';
    assert.equal(await page.locator(root).getByText(message, { exact: true }).isVisible(), true,
      `expected inline message "${message}"`);
  });
  await t.test('virtualized raw text reaches the last character', async () => {
    await checkRaw(page, path, [0, 1]);
  });
});
