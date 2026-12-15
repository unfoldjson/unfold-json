import test from 'node:test';
import assert from 'node:assert/strict';
import { open, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  clickAction, getServiceWorker, getTabId, launchExtension, paint, pasteJson,
  robustAction as action, robustRole as role, robustRows as rows, robustSession,
  robustTemp, viewerState,
} from './helpers.js';

const MiB = 1024 * 1024;
const cap = 20 * MiB;

async function localViewer(t) {
  const context = await launchExtension(t);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  await page.goto(new URL('/viewer.html', worker.url()).href);
  await page.evaluate(() => chrome.storage.local.get('theme'));
  return page;
}

async function timedClick(page, name, label, budget) {
  const ms = await action(page, name).evaluate(async button => {
    const start = performance.now();
    button.click();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now() - start;
  });
  console.log(`${label}: ${ms.toFixed(1)} ms through two animation frames`);
  assert.ok(ms < budget, `${label} took ${ms.toFixed(1)} ms (budget ${budget} ms)`);
}

async function timedOpen(session, path, budget = Infinity) {
  const { page, worker } = session;
  const start = performance.now();
  await clickAction(worker, page, await getTabId(worker, page));
  await viewerState(page, 'ready');
  await paint(page);
  const ms = performance.now() - start;
  console.log(`${path}: ${ms.toFixed(1)} ms from click through two animation frames`);
  assert.ok(ms < budget, `${path} took ${ms.toFixed(1)} ms (budget ${budget} ms)`);
  return ms;
}

const array = depth => '['.repeat(depth) + ']'.repeat(depth);
const object = depth => '{"a":'.repeat(depth - 1) + '{}' + '}'.repeat(depth - 1);

test('a 15 MiB string has a bounded preview but stays fully copyable and searchable', { timeout: 45_000 }, async t => {
  const tail = 'find-this-after-preview';
  const prefixLength = 15 * MiB - tail.length;
  const source = '{"value":"' + 'x'.repeat(prefixLength) + tail + '"}';
  await writeFile(join(await robustTemp(t), '15mib-string.json'), source);
  const session = await robustSession(t, { '/15mib-string': ['text/plain', source] });
  const { page, context, server } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/15mib-string');
  const readyMs = await timedOpen(session, '/15mib-string');

  const string = rows(page).locator('.uj-string');
  const preview = await string.evaluate(element => ({
    length: element.textContent.length,
    text: element.textContent.slice(0, 20_000),
    row: element.closest('.uj-row').textContent.slice(-200),
    nodes: element.closest('.uj-row').querySelectorAll('*').length,
  }));
  assert.ok(preview.length <= 12_000 && preview.nodes < 30,
    `string row has ${preview.length} text units and ${preview.nodes} elements`);
  assert.match(preview.text + preview.row, /…|\.{3}/);
  const fullLength = 15 * MiB;
  const lengthLabel = new RegExp(`(?:${fullLength}|${String(fullLength).replace(/(\d)(?=(\d{3})+$)/g, '$1[, .\\u00a0\\u202f]?')})`);
  assert.match(preview.row, lengthLabel, 'the row gives the full length');
  assert.ok(readyMs < 3000, `the bounded tree took ${readyMs.toFixed(1)} ms to open`);

  await role(page, 'search').fill(tail.toUpperCase());
  await role(page, 'match-count').filter({ hasText: /^1 \/ 1$/ }).waitFor();
  assert.equal(await page.locator('.uj-current-match .uj-string').count(), 1);
  await page.locator('.uj-current-match').click();
  await action(page, 'copy-value').click();
  await role(page, 'status').filter({ hasText: /Copied value/i }).waitFor();
  assert.ok(await page.evaluate(async ({ prefixLength, tail }) =>
    await navigator.clipboard.readText() === 'x'.repeat(prefixLength) + tail, { prefixLength, tail }),
  'the copied string must contain the entire value');
});

test('depth 10000 and 100000 arrays and objects can open and Expand all promptly', { timeout: 45_000 }, async t => {
  const fixtures = {};
  for (const [kind, generate] of [['array', array], ['object', object]]) {
    for (const depth of [10_000, 100_000]) {
      fixtures[`/${kind}-${depth}`] = ['text/plain', generate(depth)];
    }
  }
  const session = await robustSession(t, fixtures);
  const { page, worker } = session;
  for (const path of Object.keys(fixtures)) {
    await session.visit(path);
    const start = performance.now();
    await clickAction(worker, page);
    const root = page.locator('#unfold-json-root[data-state]');
    await root.waitFor({ state: 'attached' });
    console.log(`${path}: viewer mounted in ${(performance.now() - start).toFixed(1)} ms`);
    if (await root.getAttribute('data-state') !== 'ready') {
      assert.match(await root.innerText(), /(?:depth|nesting|nested)/i, 'graceful depth explanation');
      continue;
    }
    await timedClick(page, 'expand-all', path + ' Expand all', 2000);
    const rendered = await rows(page).count();
    assert.ok(rendered > 2 && rendered <= 300, `${path}: rendered ${rendered} opening rows`);
  }
});

test('copying a 100000-deep tree reports compact output and returns the complete document', { timeout: 45_000 }, async t => {
  const depth = 100_000;
  const session = await robustSession(t, { '/deep-copy': ['text/plain', array(depth)] });
  const { page, context, server, worker } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/deep-copy');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  await action(page, 'copy-value').click();
  const status = role(page, 'status');
  await status.filter({ hasText: /copy|copied/i }).waitFor();
  assert.match(await status.textContent(), /copied value/i);
  assert.match(await status.textContent(), /compact|without indent|minified/i);
  assert.equal(await page.evaluate(async () => {
    let value = JSON.parse(await navigator.clipboard.readText());
    let levels = 0;
    while (Array.isArray(value) && value.length === 1) {
      value = value[0];
      levels++;
    }
    return Array.isArray(value) && value.length === 0 ? levels + 1 : -1;
  }), depth);
});

test('million-element array stays virtualized and responsive through Expand all and the last row', { timeout: 45_000 }, async t => {
  const source = '[0,' + '1,'.repeat(999_998) + '8675309]';
  await writeFile(join(await robustTemp(t), 'million.json'), source);
  const session = await robustSession(t, { '/million': ['text/plain', source] });
  const { page } = session;
  await session.visit('/million');
  await timedOpen(session, '/million', 5000);
  await timedClick(page, 'collapse-all', '1M collapse', 1000);
  await timedClick(page, 'expand-all', '1M expand', 750);
  await role(page, 'viewport').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await paint(page);
  const last = rows(page).last();
  assert.equal(await last.getAttribute('data-path'), '[999999]');
  assert.equal(await last.locator('.uj-number').textContent(), '8675309');
  assert.ok(await rows(page).count() <= 300);
});

test('a 100000-key object opens and scrolls to the final key', { timeout: 45_000 }, async t => {
  const source = '{' + Array.from({ length: 100_000 }, (_, i) => `"key${i}":${i}`).join(',') + '}';
  const session = await robustSession(t, { '/wide': ['text/plain', source] });
  const { page } = session;
  await session.visit('/wide');
  await timedOpen(session, '/wide', 4000);
  await role(page, 'viewport').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await paint(page);
  assert.equal(await rows(page).last().getAttribute('data-path'), 'key99999');
  assert.ok(await rows(page).count() <= 300);
});

test('a valid 19 MiB local file stays responsive through Expand all', { timeout: 45_000 }, async t => {
  const path = join(await robustTemp(t), '19mib.json');
  const row = '{"label":"' + 'a'.repeat(198) + '","nested":{"items":[1,2,3]}},';
  const size = 19 * MiB;
  const count = Math.floor((size - 3) / row.length);
  const source = '[' + row.repeat(count) + '0]' + ' '.repeat(size - 3 - count * row.length);
  await writeFile(path, source);
  assert.equal((await stat(path)).size, size);
  const page = await localViewer(t);
  const start = performance.now();
  await page.locator('#file').setInputFiles(path);
  await viewerState(page, 'ready');
  await paint(page);
  const elapsed = performance.now() - start;
  console.log(`19 MiB file ready in ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed < 5000, 'file picker to painted tree must stay under five seconds');
  await timedClick(page, 'collapse-all', '19 MiB collapse', 1000);
  await timedClick(page, 'expand-all', '19 MiB expand', 750);
  await rows(page).locator('.uj-number').first().waitFor();
  assert.ok(await rows(page).count() <= 300);
});

test('a 300 MiB sparse file is size-gated and reads at most a 1 MiB preview', { timeout: 45_000 }, async t => {
  const path = join(await robustTemp(t), 'sparse.json');
  const handle = await open(path, 'w');
  try {
    await handle.write('{"firstPreviewBytes":"visible"}\n');
    await handle.truncate(300 * MiB);
  } finally {
    await handle.close();
  }
  const page = await localViewer(t);
  await page.evaluate(budget => {
    const audit = window.ujFileRead = { bytes: 0, rejected: [] };
    const charge = bytes => {
      audit.bytes += bytes;
      if (audit.bytes > budget) {
        audit.rejected.push(bytes);
        throw new Error('test guard refused an over-budget file read');
      }
    };
    for (const name of ['arrayBuffer', 'bytes', 'text']) {
      const original = Blob.prototype[name];
      if (!original) continue;
      Blob.prototype[name] = function (...args) {
        charge(this.size);
        return original.apply(this, args);
      };
    }
    for (const name of ['readAsArrayBuffer', 'readAsBinaryString', 'readAsDataURL', 'readAsText']) {
      const original = FileReader.prototype[name];
      FileReader.prototype[name] = function (blob, ...args) {
        charge(blob.size);
        return original.call(this, blob, ...args);
      };
    }
    const stream = Blob.prototype.stream;
    Blob.prototype.stream = function () {
      return stream.call(this).pipeThrough(new TransformStream({
        transform(chunk, controller) {
          charge(chunk.byteLength);
          controller.enqueue(chunk);
        },
      }));
    };
  }, MiB + 64 * 1024);
  await page.locator('#file').setInputFiles(path);
  await page.waitForFunction(() => window.ujFileRead.rejected.length
    || document.querySelector('#unfold-json-root[data-state]'));
  assert.deepEqual(await page.evaluate(() => window.ujFileRead.rejected), [],
    'file size must be checked before the entire 300 MiB file is read');
  await viewerState(page, 'raw-too-large');
  assert.match(await role(page, 'limit-message').textContent(), /300\.0 MB.*Pro opens larger files/i);
  const preview = page.getByRole('button', { name: 'Show first 1 MB as text' });
  await preview.click();
  await role(page, 'raw').filter({ hasText: /firstPreviewBytes/ }).waitFor();
  const { bytes, rejected } = await page.evaluate(() => window.ujFileRead);
  assert.deepEqual(rejected, []);
  assert.ok(bytes > 0 && bytes <= MiB + 64 * 1024, `preview read ${bytes} bytes`);
});

function utf8BoundaryFixtures() {
  // Keep the native text page cheap to lay out while retaining enough
  // multibyte characters to distinguish byte counts from string lengths.
  const first = '[\n' + JSON.stringify('é€😀'.repeat(16)) + ',\n';
  const row = ' '.repeat(1023) + '\n';
  const beginning = first + row.repeat(Math.floor((cap - Buffer.byteLength(first) - 12) / row.length));
  const missing = cap - Buffer.byteLength(beginning);
  const exact = beginning + '0]' + ' '.repeat(missing - 2);
  // The emoji starts three bytes before the cap and its fourth byte crosses it.
  const straddle = beginning + '"' + 'x'.repeat(missing - 4) + '😀"]';
  assert.equal(Buffer.byteLength(exact), cap);
  assert.equal(Buffer.byteLength(straddle.slice(0, straddle.lastIndexOf('😀'))), cap - 3);
  assert.equal(Buffer.byteLength(straddle), cap + 3);
  return [exact, exact + ' ', straddle];
}

test('UTF-8 file picker size gate is inclusive at exactly 20 MiB', { timeout: 45_000 }, async t => {
  const directory = await robustTemp(t);
  const page = await localViewer(t);
  const [exact, plusOne] = utf8BoundaryFixtures();
  for (const [index, source] of [exact.slice(0, -1), exact, plusOne].entries()) {
    const path = join(directory, `boundary-${index}.json`);
    await writeFile(path, source);
    assert.equal((await stat(path)).size, cap - 1 + index);
    await page.reload();
    await page.evaluate(() => chrome.storage.local.get('theme'));
    await page.locator('#file').setInputFiles(path);
    await viewerState(page, index < 2 ? 'ready' : 'raw-too-large');
  }
});

test('pasted and page text count UTF-8 bytes at and across the 20 MiB boundary', { timeout: 45_000 }, async t => {
  const sources = utf8BoundaryFixtures();
  const fixtures = Object.fromEntries(sources.map((source, i) => {
    const body = Buffer.from(source);
    return [`/bytes-${i}`, ['text/plain', body, { 'Content-Length': body.length }]];
  }));
  const session = await robustSession(t, fixtures);
  const { page, worker, context } = session;
  const local = await context.newPage();
  await local.goto(new URL('/viewer.html', worker.url()).href);
  await local.evaluate(() => chrome.storage.local.get('theme'));
  for (const [index, source] of sources.entries()) {
    const state = index === 0 ? 'ready' : 'raw-too-large';
    await pasteJson(local, source);
    await viewerState(local, state);
    await session.visit(`/bytes-${index}`);
    assert.equal(await page.evaluate(() => new TextEncoder().encode(document.body.textContent).length),
      Buffer.byteLength(source), 'the page received the complete boundary fixture');
    await clickAction(worker, page);
    await viewerState(page, state);
  }
});
