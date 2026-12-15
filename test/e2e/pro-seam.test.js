import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  getServiceWorker, inject, paint, pasteJson, rawJson, recordRequests, repoRoot,
  robustAction as action, robustLaunch, robustRole as role, robustRoot as root,
  robustRows as rows, robustSession, robustTemp, serveFixtures, viewerState,
} from './helpers.js';

const MiB = 1024 * 1024;
const checkout = 'https://buy.stripe.com/unfold-json-e2e';
const beforeCut = 'last-preview-bytes';
const afterCut = 'outside-the-preview';
const offerActions = '[data-action="get-pro"], [data-action="enter-key"]';

function largeJson(size) {
  const head = '{"payload":"preview-start ';
  const tail = '","tail":12345678901234567890}';
  return head + 'x'.repeat(MiB - head.length - beforeCut.length) + beforeCut + afterCut
    + 'x'.repeat(size - MiB - afterCut.length - tail.length) + tail;
}

async function buildFixture(t, fixture, ...flags) {
  const directory = await mkdtemp(join(tmpdir(), 'unfold-json-pro-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dist = join(directory, 'extension');
  const defaults = await defaultBuilds();
  execFileSync(process.execPath, [
    'scripts/build.mjs', ...flags, `--pro=test/fixtures/${fixture}`, `--outdir=${dist}`,
  ], { cwd: repoRoot, stdio: 'inherit' });
  assert.deepEqual(await defaultBuilds(), defaults, 'the custom build must leave both default build directories alone');
  assert.ok((await stat(join(dist, 'manifest.json'))).isFile());
  return dist;
}

async function defaultBuilds() {
  return Promise.all(['dist', 'dist-test'].map(async name => {
    try {
      const { ino, mtimeMs } = await stat(join(repoRoot, name));
      return { ino, mtimeMs };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }));
}

async function extensionSession(t, dist, config) {
  const context = await robustLaunch(t, { dist });
  const network = recordRequests(context, { requests: [] });
  t.after(() => network.assertAllowed());
  const worker = await getServiceWorker(context);
  if (config) await configure(worker, config);
  return { page: await context.newPage(), worker };
}

function configure(worker, fakePro) {
  return worker.evaluate(config => chrome.storage.local.set({ fakePro: config }), fakePro);
}

function extensionUrl(worker, path) {
  return new URL(path, worker.url()).href;
}

async function secureContentSession(t, dist) {
  const origin = 'https://127.0.0.1';
  const url = origin + '/data.json';
  const context = await robustLaunch(t, { dist, args: ['--enable-unsafe-extension-debugging'] });
  const network = recordRequests(context, { origin, requests: [] });
  network.allowFixture(url);
  t.after(() => network.assertAllowed());
  await context.route(url, route => route.fulfill({ contentType: 'text/plain', body: rawJson }));
  const worker = await getServiceWorker(context);
  const page = await context.newPage();
  return {
    page,
    worker,
    async open() {
      await page.goto(url);
      const cdp = await context.browser().newBrowserCDPSession();
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      const target = targetInfos.find(tab => tab.url === url);
      assert.ok(target, 'the HTTPS tab has an extension action target');
      // Trigger the toolbar action so Chrome grants activeTab on the HTTPS fixture.
      await cdp.send('Extensions.triggerAction', { id: new URL(worker.url()).hostname, targetId: target.targetId });
    },
  };
}

test('a production --pro build uses its own --outdir and keeps the trust settings', async t => {
  const dist = await buildFixture(t, 'fake-pro');
  const manifest = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage']);
  assert.deepEqual(manifest.optional_host_permissions, ['<all_urls>']);
  assert.equal(Object.hasOwn(manifest, 'host_permissions'), false);
  assert.equal(Object.hasOwn(manifest, 'content_scripts'), false);
  assert.equal(manifest.content_security_policy.extension_pages,
    "default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; img-src 'self' data:; style-src 'self'");
  const forbiddenApi = /\b(?:fetch|eval)\s*\(|\b(?:XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|\bnew\s+Function\b/;
  for (const name of (await readdir(dist)).filter(name => name.endsWith('.js'))) {
    const bundle = await readFile(join(dist, name), 'utf8');
    assert.doesNotMatch(bundle, forbiddenApi, name);
    assert.doesNotMatch(bundle, /__ujTest/, name);
  }
});

test('the free stub keeps the Pro settings section hidden', async t => {
  const { page, worker } = await extensionSession(t);
  await page.goto(extensionUrl(worker, '/options.html'));
  const section = page.locator('section#pro-settings');
  assert.equal(await section.count(), 1);
  assert.equal(await section.evaluate(element => element.hidden), true);
  assert.equal(await section.isVisible(), false);
});

test('a synchronous Pro installer can still register a callable hugeFile handler', async t => {
  const dist = await buildFixture(t, 'sync-pro', '--test');
  const { page, worker } = await extensionSession(t, dist);
  const size = 20 * MiB + 1;
  const path = join(await robustTemp(t), 'callable-huge-file.json');
  await writeFile(path, largeJson(size));
  await page.goto(extensionUrl(worker, '/viewer.html'));
  await page.locator('#file').setInputFiles(path);
  await page.locator('#fake-callable-huge-file').filter({ hasText: String(size) }).waitFor();
});

test('custom test build with the async fake Pro module', async t => {
  const dist = await buildFixture(t, 'fake-pro', '--test');

  for (const [entry, surface] of [
    ['manual HTTP content script', 'web'], ['automatic HTTP content script', 'web'],
    ['manual HTTPS content script', 'web'], ['file:// content script', 'local'], ['viewer.html', 'local'],
  ]) {
    await t.test(`${entry} awaits installPro with the ${surface} surface`, async t => {
      const secure = entry === 'manual HTTPS content script';
      const { page, worker, visit, network, open } = secure
        ? await secureContentSession(t, dist)
        : await robustSession(t, {}, { dist });
      await configure(worker, { wait: true, tools: true });

      if (secure) {
        await open();
      } else if (entry === 'viewer.html') {
        await page.goto(extensionUrl(worker, '/viewer.html'), { waitUntil: 'commit' });
      } else if (surface === 'local') {
        const path = join(await robustTemp(t), 'surface.json');
        await writeFile(path, rawJson);
        const url = pathToFileURL(path).href;
        network.allowLocalFile(url);
        await page.goto(url);
        await inject(worker, page);
      } else {
        if (entry.startsWith('automatic')) {
          assert.equal(await worker.evaluate(() => globalThis.__ujTest.enableAutoFormat()), true);
        }
        await visit('/data.json');
        if (entry.startsWith('manual')) await inject(worker, page);
      }

      const waiting = page.locator('html[data-fake-pro-install="waiting"]');
      await waiting.waitFor({ state: 'attached' });
      assert.equal(await waiting.getAttribute('data-fake-pro-surface'), surface);
      if (entry === 'viewer.html') {
        await paint(page);
        await page.locator('#paste').evaluate((input, value) => {
          input.value = value;
          input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }, rawJson);
      }
      await paint(page);
      assert.equal(await page.locator(root).count(), 0, 'viewer mounted while installPro was pending');

      await worker.evaluate(() => chrome.storage.local.set({ fakeProRelease: true }));
      if (entry === 'viewer.html') {
        await page.waitForLoadState();
        await page.locator('html[data-fake-pro-install="complete"][data-theme]').waitFor();
        await pasteJson(page, rawJson);
      }
      await viewerState(page, 'ready');
      assert.equal(await action(page, 'fake-inspect').isEnabled(), true);
    });
  }

  await t.test('options calls mountProSettings with the initially hidden section', async t => {
    const { page, worker } = await extensionSession(t, dist);
    await page.goto(extensionUrl(worker, '/options.html'));
    const settings = page.locator('section#pro-settings[data-fake-pro-initially-hidden="true"]');
    await settings.filter({ hasText: 'Fake Pro settings mounted' }).waitFor();
  });

  await t.test('over-cap Get Pro and I have a key call the offer and open the requested tabs', async t => {
    const path = '/over-free-cap.json';
    const server = await serveFixtures(t, { [path]: ['text/plain', largeJson(21 * MiB)] });
    const routeHits = [];
    const unexpected = [];
    const context = await robustLaunch(t, {
      dist,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    const fixtureUrl = server.origin + path;
    // The initial navigation from chrome.tabs.create can precede page-level interception.
    const cdp = await context.browser().newBrowserCDPSession();
    cdp.on('Fetch.requestPaused', async ({ requestId, request: { url, method }, resourceType }) => {
      if (method === 'GET') {
        if (url === fixtureUrl || url === server.origin + '/favicon.ico') {
          return cdp.send('Fetch.continueRequest', { requestId });
        }
        if (url === checkout && resourceType === 'Document') {
          routeHits.push(url);
          return cdp.send('Fetch.fulfillRequest', {
            requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
            body: Buffer.from('<link rel="icon" href="data:,">Checkout fixture').toString('base64'),
          });
        }
      }
      unexpected.push(url);
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] });
    context.on('request', request => {
      if (request.serviceWorker()) unexpected.push(request.url());
    });
    t.after(() => {
      assert.deepEqual(unexpected, [], 'observed unexpected network requests');
      assert.deepEqual(server.requests.filter(request => request.url === fixtureUrl),
        [{ method: 'GET', url: fixtureUrl }]);
    });

    const worker = await getServiceWorker(context);
    await configure(worker, { checkout });
    const page = await context.newPage();
    await page.goto(fixtureUrl);
    await inject(worker, page);
    await viewerState(page, 'raw-too-large');
    assert.equal(await role(page, 'limit-message').textContent(),
      'This file is 21.0 MB. Free opens files up to 20 MB; Unfold JSON Pro opens larger files.');
    assert.deepEqual(routeHits, [], 'checkout must wait for a user click');

    const getPro = action(page, 'get-pro').filter({ hasText: /^Get Pro$/ });
    const [payment] = await Promise.all([context.waitForEvent('page'), getPro.click()]);
    await payment.waitForURL(checkout);
    await payment.getByText('Checkout fixture').waitFor();
    assert.deepEqual(routeHits, [checkout]);
    assert.equal(await page.locator('html').getAttribute('data-fake-pro-offer'), 'buy');

    const enterKey = action(page, 'enter-key').filter({ hasText: /^I have a key$/ });
    const [settings] = await Promise.all([context.waitForEvent('page'), enterKey.click()]);
    await settings.waitForURL(extensionUrl(worker, '/options.html#pro'));
    assert.equal(await page.locator('html').getAttribute('data-fake-pro-offer'), 'enterKey');
    assert.equal(page.url(), fixtureUrl);
  });

  await t.test('object hugeFile opens through maxBytes and shows a bounded preview above it', async t => {
    const { page, worker } = await extensionSession(t, dist, { maxBytes: 21 * MiB });
    const directory = await robustTemp(t);
    const atLimit = join(directory, 'at-pro-limit.json');
    const overLimit = join(directory, 'over-pro-limit.json');
    await writeFile(atLimit, largeJson(21 * MiB));
    await writeFile(overLimit, largeJson(22 * MiB));
    await page.goto(extensionUrl(worker, '/viewer.html'));
    await page.locator('html[data-fake-pro-install="complete"][data-theme]').waitFor();

    await page.locator('#file').setInputFiles(atLimit);
    await viewerState(page, 'ready');
    assert.equal(await rows(page).locator('.uj-number').textContent(), '12345678901234567890');
    assert.equal(await action(page, 'copy-value').isEnabled(), true);

    await page.locator('#file').setInputFiles(overLimit);
    await page.locator(`${root}[data-state="raw-too-large"]`).waitFor();
    const message = await role(page, 'limit-message').textContent();
    assert.match(message, /\b22(?:\.0+)? Mi?B\b/i);
    assert.match(message, /\b21(?:\.0+)? Mi?B\b/i);
    assert.match(message, /up to|at most|limit|maximum/i);
    assert.equal(await page.locator(offerActions).count(), 0, 'hugeFile alone does not register proOffer');
    assert.equal(await rows(page).count(), 0);

    await action(page, 'show-preview').click();
    const raw = role(page, 'raw');
    await raw.filter({ hasText: 'preview-start' }).waitFor();
    await raw.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await paint(page);
    assert.match(await raw.textContent(), new RegExp(beforeCut));
    assert.doesNotMatch(await raw.textContent(), new RegExp(afterCut));
  });

  await t.test('tree tools follow selection, receive exact JSON and download a Blob', async t => {
    const json = '{"big numbers":[{"id":12345678901234567890},-2.50e+12],"object":{"ok":true},"empty":[]}';
    const { page, worker, context, server, visit, network } = await robustSession(t,
      { '/tools.json': ['application/json', json] }, { dist });
    await configure(worker, { tools: true });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.origin });
    await visit('/tools.json');
    await inject(worker, page);
    await viewerState(page, 'ready');
    const exportButton = action(page, 'fake-export');
    const inspectButton = action(page, 'fake-inspect');
    const row = path => rows(page).and(page.locator(`[data-path=${JSON.stringify(path)}]`));
    const readContext = () => page.locator('html').evaluate(html => JSON.parse(html.dataset.fakeProContext));
    assert.equal(await exportButton.textContent(), 'Fake export');
    assert.equal(await inspectButton.textContent(), 'Fake inspect');
    assert.equal(await exportButton.isDisabled(), true);
    assert.equal(await inspectButton.isEnabled(), true);

    await row('object').click();
    await inspectButton.click();
    const objectContext = await readContext();
    assert.equal(objectContext.path, 'object');
    assert.equal(objectContext.childCount, 1);
    assert.equal(objectContext.isObject, true);
    assert.equal(objectContext.isArray, false);
    assert.deepEqual(JSON.parse(objectContext.json), { ok: true });

    const path = '["big numbers"]';
    await row(path).click();
    assert.equal(await exportButton.isEnabled(), true);
    assert.equal(await inspectButton.isDisabled(), true);
    const copy = async kind => {
      await action(page, `copy-${kind}`).click();
      await role(page, 'status').filter({ hasText: `Copied ${kind}` }).waitFor();
      return page.evaluate(() => navigator.clipboard.readText());
    };
    const copiedPath = await copy('path');
    const copiedValue = await copy('value');
    assert.equal(copiedPath, path);
    assert.match(copiedValue, /12345678901234567890/);
    assert.match(copiedValue, /-2\.50e\+12/);

    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    network.allowBlobDownload(download.url());
    assert.equal(download.suggestedFilename(), 'selection.json');
    assert.equal(await readFile(await download.path(), 'utf8'), copiedValue);
    assert.deepEqual(await readContext(), {
      path: copiedPath, json: copiedValue, isArray: true, isObject: false, childCount: 2, sameDocument: true,
    });

    await row('empty').click();
    assert.equal(await exportButton.isDisabled(), true);
    assert.equal(await inspectButton.isDisabled(), true);
    await row('object').click();
    await action(page, 'fake-throw').click();
    await role(page, 'status').filter({ hasText: 'Fake tool threw' }).waitFor();
    await action(page, 'fake-reject').click();
    await role(page, 'status').filter({ hasText: 'Fake tool rejected' }).waitFor();
  });
});
