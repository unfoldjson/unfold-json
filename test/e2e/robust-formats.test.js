import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clickAction, getServiceWorker, launchExtension, pasteJson, robustAction as action,
  robustRoot as root, robustRole as role, robustRows as rows, robustSession, viewerState,
} from './helpers.js';

async function openLocalViewer(t) {
  const context = await launchExtension(t);
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  await page.goto(new URL('/viewer.html', worker.url()).href);
  await page.evaluate(() => chrome.storage.local.get('theme'));
  return page;
}

async function clipboard(page, kind) {
  await action(page, 'copy-' + kind).click();
  await role(page, 'status').filter({ hasText: new RegExp(`Copied ${kind}`, 'i') }).waitFor();
  return page.evaluate(() => navigator.clipboard.readText());
}

test('tree, Clipboard and search keep exact number text at every level', { timeout: 30_000 }, async t => {
  const tokens = ['12345678901234567890', '1e400', '-0', '1.0',
    '0.1000000000000000055511151231257827'];
  const source = '{"n":[' + tokens.join(',') + ']}';
  const session = await robustSession(t, { '/numbers': ['text/plain', source] });
  const { page, context, server, worker } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/numbers');
  await clickAction(worker, page);
  await viewerState(page, 'ready');

  assert.deepEqual(await rows(page).locator('.uj-number').allTextContents(), tokens, 'tree number tokens');
  for (const [index, token] of tokens.entries()) {
    await rows(page).locator('.uj-number').nth(index).click();
    assert.equal(await clipboard(page, 'value'), token);
    await role(page, 'search').fill(token);
    await role(page, 'match-count').filter({ hasText: /^1 \/ 1$/ }).waitFor();
    assert.equal(await page.locator('.uj-current-match .uj-number').textContent(), token);
  }
  await role(page, 'search').fill('');
  await rows(page).filter({ has: page.locator('.uj-key', { hasText: '"n"' }) }).click();
  assert.equal(await clipboard(page, 'value'), '[\n  ' + tokens.join(',\n  ') + '\n]');
  await rows(page).first().click({ position: { x: 100, y: 10 } });
  assert.equal(await clipboard(page, 'value'), '{\n  "n": [\n    ' + tokens.join(',\n    ') + '\n  ]\n}');
});

test('tree, Clipboard and match navigation follow source order for integer-like keys', { timeout: 30_000 }, async t => {
  const source = '{"b":"hit-b","2":"hit-2","1":"hit-1"}';
  const session = await robustSession(t, { '/order': ['text/plain', source] });
  const { page, context, server, worker } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/order');
  await clickAction(worker, page);
  await viewerState(page, 'ready');

  assert.deepEqual(await rows(page).locator('.uj-key').allTextContents(), ['"b"', '"2"', '"1"']);
  assert.equal(await clipboard(page, 'value'), '{\n  "b": "hit-b",\n  "2": "hit-2",\n  "1": "hit-1"\n}');
  await role(page, 'search').fill('hit-');
  for (const [index, key] of ['b', '2', '1'].entries()) {
    await role(page, 'match-count').filter({ hasText: `${index + 1} / 3` }).waitFor();
    assert.equal(await page.locator('.uj-current-match .uj-key').textContent(), JSON.stringify(key));
    await action(page, 'search-next').click();
  }
});

test('duplicate object members each have a visible row and survive parent clipboard copy', { timeout: 30_000 }, async t => {
  const session = await robustSession(t, { '/dup': ['text/plain', '{"a":1,"a":2}'] });
  const { page, context, server, worker } = session;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
  await session.visit('/dup');
  await clickAction(worker, page);
  await viewerState(page, 'ready');

  assert.deepEqual(await rows(page).locator('.uj-key').allTextContents(), ['"a"', '"a"']);
  assert.deepEqual(await rows(page).locator('.uj-number').allTextContents(), ['1', '2']);
  assert.equal(await clipboard(page, 'value'), '{\n  "a": 1,\n  "a": 2\n}');
});

test('invalid input shows exact coordinates and a plain-language explanation', { timeout: 30_000 }, async t => {
  const page = await openLocalViewer(t);
  const cases = [
    ['[[1],', ']', /trailing comma/i],
    ['[\n 1, ', '/* no */2]', /comments?/i],
    ['{"key":', "'value'}", /single quotes?|double quotes?/i],
    ['{\n ', 'bare: 1}', /quot(?:e|ed|es).*key|key.*quot(?:e|ed|es)/i],
    ...['NaN', 'Infinity', '-Infinity', 'undefined'].map(token => [
      '{"😀":' + (token.startsWith('-') ? '-' : ''), token.replace(/^-/, '') + '}',
      new RegExp(`${token.replace('-', '')}|JSON (?:value|literal|number)|after (?:a |the )?minus`, 'i'),
    ]),
    ['{"key":[1,', '', /unexpected end|truncat|incomplete|ended (?:early|before)/i],
    ['["😀', '\x01"]', /control character|must be escaped/i],
    ['{"😀":1} ', 'extra', /extra (?:data|text|characters)|after (?:the )?JSON/i],
  ];
  const wrong = [];
  for (const [prefix, suffix, reason] of cases) {
    await pasteJson(page, prefix + suffix);
    const error = await role(page, 'error').textContent();
    const lines = prefix.split('\n');
    const location = `Invalid JSON at line ${lines.length}, column ${lines.at(-1).length + 1}. `;
    if (!error.startsWith(location) || !reason.test(error.slice(location.length))) {
      wrong.push({ input: JSON.stringify(prefix + suffix), location, reason: String(reason), error });
    }
  }
  assert.deepEqual(wrong, []);
});

const prefixCases = [")]}'\n", ")]}',\n", 'while(1);', 'for(;;);'];

for (const type of ['application/json', 'text/plain']) {
  test(`known XSSI prefixes open as ${type} while Raw keeps the original response`, { timeout: 30_000 }, async t => {
    const sources = prefixCases.map((prefix, index) => {
      // The unit detection test covers BOM. Chrome's UTF-8 decoder consumes transport BOMs.
      return ' \n ' + prefix + `{"prefixRecord":${index}}\n`;
    });
    const fixtures = Object.fromEntries(sources.map((source, i) => [`/prefix-${i}`, [type, source]]));
    const session = await robustSession(t, fixtures);
    const { page, worker } = session;
    for (const [index, source] of sources.entries()) {
      await session.visit(`/prefix-${index}`);
      await clickAction(worker, page);
      await page.locator(`${root}[data-state], #unfold-json-note`).first().waitFor();
      assert.equal(await page.locator('#unfold-json-note').count(), 0, 'recognized prefix: ' + prefixCases[index]);
      await viewerState(page, 'ready');
      assert.equal(await rows(page).locator('.uj-number').textContent(), String(index));
      assert.match(await role(page, 'status').textContent(), /prefix/i);
      await action(page, 'toggle-raw').click();
      assert.equal(await role(page, 'raw').textContent(), source);
    }
    if (type === 'application/json') {
      // A pasted BOM reaches the viewer intact, unlike a transport BOM.
      const source = '\uFEFF \n' + prefixCases[0] + '{"bom":true}';
      await page.goto(new URL('/viewer.html', worker.url()).href);
      await page.evaluate(() => chrome.storage.local.get('theme'));
      await pasteJson(page, source);
      await viewerState(page, 'ready');
      assert.match(await role(page, 'status').textContent(), /prefix/i);
      await action(page, 'toggle-raw').click();
      assert.equal(await role(page, 'raw').textContent(), source);
    }
  });
}

test('XSSI handling preserves strings and rejects unknown, embedded and repeated prefixes', { timeout: 30_000 }, async t => {
  const page = await openLocalViewer(t);
  const inString = JSON.stringify({ value: prefixCases.join('|') });
  await pasteJson(page, inString);
  await viewerState(page, 'ready');
  assert.equal(await page.locator('.uj-string').textContent(), JSON.stringify(prefixCases.join('|')));
  for (const invalid of ['while (1);{}', ")]}'{}", '{} while(1);{}', 'for(;;);while(1);{}']) {
    await pasteJson(page, invalid);
    await viewerState(page, 'error');
    assert.equal(await role(page, 'raw').textContent(), invalid);
  }
});

test('JSON Lines uses a synthetic array, preserves Raw and prefers ordinary JSON', { timeout: 30_000 }, async t => {
  const source = '\n{"a":1}\n \n{"b":2}\nfalse\nnull\n';
  const session = await robustSession(t, {
    // Chromium downloads application/x-ndjson. The unit test covers that MIME
    // classification while this fixture exercises a navigable text document.
    '/ndjson': ['text/plain', source],
    '/ordinary': ['application/json', '[\n  1,\n  2\n]\n'],
  });
  const { page, worker } = session;
  await session.visit('/ordinary');
  await clickAction(worker, page);
  await viewerState(page, 'ready');
  assert.doesNotMatch(await role(page, 'status').textContent(), /JSON Lines/i);

  await session.visit('/ndjson');
  await clickAction(worker, page);
  await page.locator(`${root}[data-state], #unfold-json-note`).first().waitFor();
  assert.equal(await page.locator('#unfold-json-note').count(), 0, 'plain-text JSON Lines must be recognized');
  await viewerState(page, 'ready');
  assert.match(await role(page, 'status').textContent(), /JSON Lines/i);
  assert.match(await role(page, 'status').textContent(), /\b4\b/);
  const paths = await rows(page).evaluateAll(elements => elements.map(element => element.dataset.path));
  assert.deepEqual(paths, ['', '[0]', '[0].a', '[1]', '[1].b', '[2]', '[3]']);
  await action(page, 'toggle-raw').click();
  assert.equal(await role(page, 'raw').textContent(), source);
});

test('invalid JSON Lines identifies the malformed record in the original text', { timeout: 30_000 }, async t => {
  const source = ' \r\n{"a":1}\r\n\r{"b":2}\n{"😀": @}\n';
  const session = await robustSession(t, { '/bad-lines': ['application/json', source] });
  const { page, worker } = session;
  await session.visit('/bad-lines');
  await clickAction(worker, page);
  await viewerState(page, 'error');
  assert.match(await role(page, 'error').textContent(), /^Invalid JSON at line 5, column 8\./);
});

test('JSON Lines fallback also handles pasted primitive records and rejects a single invalid line', { timeout: 30_000 }, async t => {
  const page = await openLocalViewer(t);
  await pasteJson(page, '"first"\n\n-0\nfalse\n');
  await viewerState(page, 'ready');
  assert.deepEqual(await rows(page).locator('.uj-value').allTextContents(), ['"first"', '-0', 'false']);
  assert.match(await role(page, 'status').textContent(), /JSON Lines/i);
  for (const source of ['\n{bad}\n', '\n[]\n{bad}\n42']) {
    await pasteJson(page, source);
    await viewerState(page, 'error');
  }
});
