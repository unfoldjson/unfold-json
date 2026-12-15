import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  clickAction, generateLargeFixture, getServiceWorker, inertPayloads, launchExtension, monitorCanary,
  paint, pasteJson, robustAction as action, robustRole as role, robustRoot as root, robustRows as rows,
  robustSession, robustTemp, viewerState,
} from './helpers.js';

const MiB = 1024 * 1024;
const counter = page => role(page, 'match-count');
const searchBox = page => role(page, 'search');
const row = (page, path) => rows(page).and(page.locator(`[data-path=${JSON.stringify(path)}]`));

async function expectCount(page, text) {
  await page.waitForFunction(expected =>
    document.querySelector('#unfold-json-root [data-role="match-count"]')?.textContent.trim() === expected, text);
}

test('payload keys and values are inert in tree, match navigation, small Raw and page title', { timeout: 30_000 }, async t => {
  const source = JSON.stringify(Object.fromEntries(inertPayloads.map(payload => [payload, payload])));
  const session = await robustSession(t, { '/canary': ['text/plain', source] });
  const { page, worker } = session;
  const assertInert = monitorCanary(page);
  await session.visit('/canary');
  const title = inertPayloads.join(' ');
  await page.evaluate(value => { document.title = value; }, title);
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  assert.deepEqual(await rows(page).locator('.uj-key').allTextContents(), inertPayloads.map(value => JSON.stringify(value)));
  assert.deepEqual(await rows(page).locator('.uj-string').allTextContents(), inertPayloads.map(value => JSON.stringify(value)));
  await assertInert();

  await searchBox(page).fill('data-uj-canary');
  await expectCount(page, '1 / 5');
  for (let i = 0; i < 5; i++) {
    await expectCount(page, `${i + 1} / 5`);
    assert.match(await page.locator('.uj-current-match').textContent(), /data-uj-canary/);
    await assertInert();
    await action(page, 'search-next').click();
  }
  await action(page, 'toggle-raw').click();
  assert.equal(await role(page, 'raw').textContent(), source);
  assert.equal(await page.title(), title);
  await assertInert();
});

test('payloads are inert in virtualized Raw, parser errors, over-cap preview, status and local viewer', { timeout: 30_000 }, async t => {
  const valid = '[\n' + inertPayloads.map(value => JSON.stringify(value)).join(',\n')
    + ',\n' + '"padding",\n'.repeat(210_000) + '"end"\n]';
  assert.ok(Buffer.byteLength(valid) > 2 * MiB);
  const oversized = inertPayloads.join('\n') + '\n' + 'x'.repeat(20 * MiB);
  const directory = await robustTemp(t);
  const largePath = join(directory, 'oversize.json');
  await writeFile(largePath, oversized);
  await writeFile(join(directory, 'virtual-raw.json'), valid);

  const context = await launchExtension(t);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  const assertInert = monitorCanary(page);
  await page.goto(new URL('/viewer.html', worker.url()).href);
  await page.evaluate(() => chrome.storage.local.get('theme'));

  await pasteJson(page, JSON.stringify({ [inertPayloads[0]]: inertPayloads[4] }));
  await viewerState(page, 'ready');
  await rows(page).locator('.uj-key').click();
  await action(page, 'copy-path').click();
  await role(page, 'status').filter({ hasText: /copy|copied/i }).waitFor();
  await assertInert();

  await pasteJson(page, valid);
  await viewerState(page, 'ready');
  await action(page, 'toggle-raw').click();
  assert.equal(await role(page, 'raw').getAttribute('data-virtualized'), 'true');
  for (const payload of inertPayloads) {
    await role(page, 'raw').filter({ hasText: JSON.stringify(payload) }).waitFor();
  }
  await assertInert();

  const invalid = '<img data-uj-canary src=x onerror="window.ujCanary=1;alert(1)">';
  await pasteJson(page, invalid);
  await viewerState(page, 'error');
  assert.match(await role(page, 'error').textContent(), /^Invalid JSON at line/);
  assert.equal(await role(page, 'raw').textContent(), invalid);
  await assertInert();

  await page.reload();
  await page.evaluate(() => chrome.storage.local.get('theme'));
  await page.locator('#file').setInputFiles(largePath);
  await viewerState(page, 'raw-too-large');
  assert.match(await role(page, 'limit-message').textContent(), /Pro opens larger files/i);
  await assertInert();
  await action(page, 'show-preview').click();
  for (const payload of inertPayloads) {
    await role(page, 'raw').filter({ hasText: payload }).waitFor();
  }
  await assertInert();
});

test('hostile keys stay own data and Clipboard paths distinguish quoting and array indices', { timeout: 30_000 }, async t => {
  const quotedPaths = new Map([
    ['a"b', '["a\\"b"]'], ['a.b', '["a.b"]'], ['a b', '["a b"]'], ['a[b]', '["a[b]"]'],
    ['a\nb', '["a\\nb"]'], ['a\u2028b', '["a\u2028b"]'], ['😀', '["😀"]'],
    ['', '[""]'], ['0', '["0"]'], ['Éclair', 'Éclair'], ['字段', '字段'],
  ]);
  const hostile = ['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString'];
  const source = '{"__proto__":{"polluted":1},"nested":'
    + JSON.stringify(Object.fromEntries(hostile.map(key => [key, 'value:' + key])))
    + ',"items":[42],' + [...quotedPaths.keys()]
      .map((key, index) => JSON.stringify(key) + ':' + JSON.stringify('probe:' + index)).join(',') + '}';
  const session = await robustSession(t, { '/keys': ['text/plain', source] });
  const { page, worker, context, server } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/keys');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  assert.equal(await page.evaluate(() => ({}).polluted), undefined);
  const read = () => page.evaluate(() => navigator.clipboard.readText());
  await action(page, 'copy-value').click();
  await role(page, 'status').filter({ hasText: 'Copied value' }).waitFor();
  const rebuilt = JSON.parse(await read());
  assert.equal(rebuilt.__proto__.polluted, 1);
  assert.deepEqual(rebuilt, JSON.parse(source));
  assert.equal(await page.evaluate(() => ({}).polluted), undefined);

  for (const key of hostile) {
    await searchBox(page).fill('value:' + key);
    await expectCount(page, '1 / 1');
    assert.equal(await page.locator('.uj-current-match .uj-key').textContent(), JSON.stringify(key));
  }
  for (const [index, path] of [...quotedPaths.values()].entries()) {
    await searchBox(page).fill('probe:' + index);
    // probe:1 is also a literal substring of probe:10; use the exact value row.
    const matchingRow = rows(page).filter({
      has: page.locator('.uj-string').filter({ hasText: new RegExp(`^"probe:${index}"$`) }),
    });
    await matchingRow.click();
    await action(page, 'copy-path').click();
    await role(page, 'status').filter({ hasText: 'Copied path' }).waitFor();
    assert.equal(await read(), path);
  }
  await searchBox(page).fill('42');
  await expectCount(page, '1 / 1');
  await page.locator('.uj-current-match').click();
  await action(page, 'copy-path').click();
  await role(page, 'status').filter({ hasText: 'Copied path' }).waitFor();
  assert.equal(await read(), 'items[0]');
});

test('keyboard tree navigation selects accessible rows and keeps focus through virtualization', { timeout: 30_000 }, async t => {
  const source = JSON.stringify({ branch: { first: { leaf: 17 } },
    items: Array.from({ length: 600 }, (_, index) => index) });
  const session = await robustSession(t, { '/keyboard': ['text/plain', source] });
  const { page, worker, context, server } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/keyboard');
  await clickAction(worker, page);
  await viewerState(page, 'ready');

  const tree = page.getByRole('tree', { name: /\S/ });
  assert.equal(await tree.count(), 1, 'tree viewport has a tree role and accessible name');
  assert.equal(await role(page, 'viewport').getAttribute('role'), 'tree');
  const opening = tree.getByRole('treeitem');
  assert.equal(await opening.count(), await rows(page).count());
  await row(page, '').and(tree.getByRole('treeitem')).waitFor();
  for (const element of await opening.all()) {
    assert.equal(Number(await element.getAttribute('aria-level')), Number(await element.getAttribute('data-depth')) + 1);
  }
  const buttons = page.locator(`${root} button:visible`);
  for (const button of await buttons.all()) {
    assert.match(await button.ariaSnapshot(), /button "[^"]+"/);
  }

  for (let i = 0; i < 24; i++) {
    await page.keyboard.press('Tab');
    if (await tree.evaluate(element => element.contains(document.activeElement))) break;
  }
  assert.ok(await tree.evaluate(element => element.contains(document.activeElement)), 'Tab reaches the tree');
  async function selected(path) {
    const target = row(page, path).and(tree.getByRole('treeitem', { selected: true }));
    await target.waitFor();
    assert.equal(await tree.getByRole('treeitem', { selected: true }).count(), 1);
    assert.ok(await tree.evaluate(element => element.contains(document.activeElement)), 'focus stays inside tree');
  }

  await page.keyboard.press('Home');
  await selected('');
  await page.keyboard.press('ArrowDown');
  await selected('branch');
  await page.keyboard.press('ArrowRight');
  await selected('branch.first');
  assert.equal(await row(page, 'branch.first').getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('ArrowRight');
  await selected('branch.first');
  assert.equal(await row(page, 'branch.first').getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('ArrowRight');
  await selected('branch.first.leaf');
  await page.keyboard.press('ArrowLeft');
  await selected('branch.first');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await row(page, 'branch.first').getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Enter');
  assert.equal(await row(page, 'branch.first').getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Space');
  assert.equal(await row(page, 'branch.first').getAttribute('aria-expanded'), 'false');

  await page.keyboard.press('End');
  await selected('items[599]');
  await page.keyboard.press('ArrowUp');
  await selected('items[598]');
  assert.ok(await role(page, 'viewport').evaluate(element => element.scrollTop > 0));
  for (const [command, expected] of [['copy-path', 'items[598]'], ['copy-value', '598']]) {
    const button = action(page, command);
    let focused = false;
    for (let i = 0; i < 24; i++) {
      await page.keyboard.press('Tab');
      focused = await button.evaluate(element => element === document.activeElement);
      if (focused) break;
    }
    assert.ok(focused, `Tab reaches ${command}`);
    await page.keyboard.press('Enter');
    await role(page, 'status').filter({ hasText: /Copied/ }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
  }
});

test('search Enter and Shift+Enter navigate, and Escape clears the active search', { timeout: 30_000 }, async t => {
  const session = await robustSession(t, { '/keys-search': ['text/plain', '["Éclair","éclair"]'] });
  const { page, worker } = session;
  await session.visit('/keys-search');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  const input = searchBox(page);
  await input.fill('ÉCLAIR');
  await expectCount(page, '1 / 2');
  await input.press('Enter');
  await expectCount(page, '2 / 2');
  await input.press('Shift+Enter');
  await expectCount(page, '1 / 2');
  await input.press('Escape');
  assert.equal(await input.inputValue(), '');
  await expectCount(page, '');
  assert.equal(await page.locator('.uj-current-match').count(), 0);
});

test('literal search wraps 10000 matches and reveals a deeply folded branch', { timeout: 30_000 }, async t => {
  const token = 'Éclair .*+?^$()[]{}|\\';
  const branch = { deep: { deeper: { deepest: { payload: token } } } };
  const source = JSON.stringify({ items: Array(10_000).fill(token), branch });
  const session = await robustSession(t, { '/many-matches': ['text/plain', source] });
  const { page, worker } = session;
  await session.visit('/many-matches');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  await action(page, 'collapse-all').click();
  await searchBox(page).fill(token.toLowerCase());
  await expectCount(page, '1 / 10001');
  assert.equal(await page.locator('.uj-current-match').getAttribute('data-path'), 'items[0]');
  await action(page, 'search-prev').click();
  await expectCount(page, '10001 / 10001');
  const active = page.locator('.uj-current-match');
  assert.equal(await active.getAttribute('data-path'), 'branch.deep.deeper.deepest.payload');
  assert.ok(await active.evaluate(element => {
    const rowBounds = element.getBoundingClientRect();
    const viewport = element.closest('[data-role="viewport"]').getBoundingClientRect();
    return rowBounds.top >= viewport.top - 1 && rowBounds.bottom <= viewport.bottom + 1;
  }));
  await action(page, 'search-next').click();
  await expectCount(page, '1 / 10001');
});

test('30 rapid keystrokes on about 10 MB finish with the correct match counter', { timeout: 30_000 }, async t => {
  const base = (await generateLargeFixture()).toString();
  const query = 'abcdefghijklmnopqrstuvwxyz0123';
  const source = '{"needle":"' + query + '","data":' + base + '}';
  const session = await robustSession(t, { '/rapid-search': ['text/plain', source] });
  const { page, worker } = session;
  await session.visit('/rapid-search');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  const input = searchBox(page);
  await input.focus();
  await input.evaluate(element => {
    const durations = window.ujSearchDurations = [];
    // Capture before the viewer's input handler and sample at the end of bubbling.
    let start;
    window.addEventListener('input', event => {
      if (event.target === element) start = performance.now();
    }, true);
    window.addEventListener('input', event => {
      if (event.target === element) durations.push(performance.now() - start);
    });
  });
  await page.keyboard.type(query, { delay: 0 });
  await expectCount(page, '1 / 1');
  assert.equal(await input.inputValue(), query);
  assert.equal(await page.locator('.uj-current-match').getAttribute('data-path'), 'needle');
  const durations = await page.evaluate(() => window.ujSearchDurations);
  assert.equal(durations.length, 30);
  const max = Math.max(...durations);
  console.log(`~10 MB search: slowest input dispatch ${max.toFixed(1)} ms`);
  assert.ok(max < 250, `slowest input dispatch took ${max.toFixed(1)} ms`);
});

async function contrastSamples(page) {
  return page.locator(root).evaluate(viewer => {
    function channels(color) {
      return color.match(/[\d.]+/g).map(Number);
    }
    function composite(front, back, alpha) {
      return front.map((value, i) => value * alpha + back[i] * (1 - alpha));
    }
    function background(element) {
      const colors = [];
      for (let node = element; node; node = node.parentElement) {
        colors.push(channels(getComputedStyle(node).backgroundColor));
      }
      return colors.reverse().reduce((back, [r, g, b, alpha = 1]) =>
        composite([r, g, b], back, alpha), [255, 255, 255]);
    }
    function luminance(rgb) {
      const [r, g, b] = rgb.map(code => code / 255)
        .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const selector = '.uj-row, .uj-key, .uj-string, .uj-number, .uj-boolean, .uj-null, '
      + '[data-role="error"], [data-role="status"], [data-role="match-count"], button:enabled';
    return [viewer, ...viewer.querySelectorAll(selector)]
      .filter(element => element.getClientRects().length && getComputedStyle(element).visibility === 'visible')
      .map(element => {
        const { color, opacity } = getComputedStyle(element);
        const bg = background(element);
        const [r, g, b, alpha = 1] = channels(color);
        const backdrop = background(element.parentElement);
        const blendedBg = composite(bg, backdrop, Number(opacity));
        const blendedInk = composite(composite([r, g, b], bg, alpha), backdrop, Number(opacity));
        const [low, high] = [luminance(blendedBg), luminance(blendedInk)].sort((a, b) => a - b);
        return {
          label: element.getAttribute('aria-label') || element.textContent.trim().slice(0, 40),
          foreground: blendedInk.map(Math.round),
          background: blendedBg.map(Math.round), ratio: (high + 0.05) / (low + 0.05),
        };
      });
  });
}

test('light and dark tree text, error and status text, and enabled buttons meet 4.5:1 contrast', { timeout: 30_000 }, async t => {
  const session = await robustSession(t, {
    '/contrast': ['text/plain', '{"name":"Ada","count":42,"active":true,"empty":null}'],
  });
  const { page, context, server, worker } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/contrast');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  const invalid = await context.newPage();
  await session.visit('/invalid.json', invalid);
  await clickAction(worker, invalid);
  await viewerState(invalid, 'error');
  await role(invalid, 'error').waitFor();
  await page.bringToFront();

  const failures = [];
  for (const theme of ['light', 'dark']) {
    for (const tab of [page, invalid]) {
      await action(tab, 'theme').click();
      assert.equal(await tab.locator(root).getAttribute('data-theme'), theme);
    }
    failures.push(...(await contrastSamples(invalid))
      .filter(sample => sample.ratio < 4.5).map(sample => ({ theme, ...sample })));

    await page.bringToFront();
    await searchBox(page).fill('name');
    await expectCount(page, '1 / 1');
    for (const path of ['name', 'count', 'active', 'empty']) {
      await row(page, path).click();
      await action(page, 'copy-value').click();
      await role(page, 'status').filter({ hasText: 'Copied value' }).waitFor();
      failures.push(...(await contrastSamples(page))
        .filter(sample => sample.ratio < 4.5).map(sample => ({ theme, path, ...sample })));
    }
  }
  assert.deepEqual(failures, [], 'each failing sample lists the computed foreground and composite background');
});

test('switching themes preserves the query, current match and match counter', { timeout: 30_000 }, async t => {
  const session = await robustSession(t, { '/search-theme': ['text/plain', '["Éclair","éclair"]'] });
  const { page, worker } = session;
  await session.visit('/search-theme');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  await searchBox(page).fill('éclair');
  await expectCount(page, '1 / 2');
  await action(page, 'search-next').click();
  await expectCount(page, '2 / 2');
  for (const theme of ['light', 'dark']) {
    await action(page, 'theme').click();
    assert.equal(await page.locator(root).getAttribute('data-theme'), theme);
    assert.equal(await searchBox(page).inputValue(), 'éclair');
    assert.equal(await counter(page).textContent(), '2 / 2');
    assert.equal(await page.locator('.uj-current-match').getAttribute('data-path'), '[1]');
  }
  await paint(page);
});
