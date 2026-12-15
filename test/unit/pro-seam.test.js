import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

const checkout = 'https://buy.stripe.com/unfold-json-e2e';
const optionsUrl = 'chrome-extension://extension-id/options.html';

function mockChrome(t, api) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  globalThis.chrome = api;
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'chrome', original);
    else delete globalThis.chrome;
  });
}

test('the public package, lockfile and manifest declare version 0.1.6', async () => {
  const paths = ['package.json', 'package-lock.json', 'src/manifest.json'];
  const [pkg, lock, manifest] = await Promise.all(paths.map(async path =>
    JSON.parse(await readFile(new URL(`../../${path}`, import.meta.url), 'utf8'))));
  assert.deepEqual({
    'package.json': pkg.version,
    'package-lock.json': lock.version,
    'package-lock.json root package': lock.packages[''].version,
    'src/manifest.json': manifest.version,
  }, {
    'package.json': '0.1.6',
    'package-lock.json': '0.1.6',
    'package-lock.json root package': '0.1.6',
    'src/manifest.json': '0.1.6',
  });
});

test('core actions can request options and checkout from a content script', async t => {
  const sendMessage = t.mock.fn(async () => {});
  mockChrome(t, { runtime: { sendMessage } });
  const { openOptions, openCheckout } = await import('../../src/core/actions.js');
  await openOptions();
  await openOptions('#pro');
  await openCheckout(checkout);
  const [plainOptions, proOptions, buy] = sendMessage.mock.calls.map(call => call.arguments[0]);
  assert.equal(sendMessage.mock.callCount(), 3);
  assert.equal(plainOptions.type, 'unfold:open-options');
  assert.equal(plainOptions.hash, undefined);
  assert.deepEqual(proOptions, { type: 'unfold:open-options', hash: '#pro' });
  assert.deepEqual(buy, { type: 'unfold:open-url', url: checkout });
});

test('the free stub exports a no-op settings hook', async () => {
  const { mountProSettings } = await import('../../src/pro-stub/index.js');
  assert.equal(typeof mountProSettings, 'function');
  const section = Object.freeze({ hidden: true });
  mountProSettings(section);
  assert.equal(section.hidden, true);
});

test('background handles options and restricts open-url to the Stripe checkout prefix', async t => {
  let onMessage;
  const event = { addListener() {} };
  const openOptionsPage = t.mock.fn(async () => {});
  const createTab = t.mock.fn(async () => ({}));
  mockChrome(t, {
    action: { onClicked: event },
    permissions: { onAdded: event, onRemoved: event },
    runtime: {
      getURL: path => new URL(path, optionsUrl).href,
      getManifest: () => ({ action: { default_title: 'Unfold JSON' } }),
      onInstalled: event,
      onStartup: event,
      onMessage: { addListener(listener) { onMessage = listener; } },
      openOptionsPage,
    },
    storage: { onChanged: event },
    tabs: { onUpdated: event, onRemoved: event, create: createTab },
  });
  globalThis.__UJ_TEST__ = false;
  t.after(() => { delete globalThis.__UJ_TEST__; });
  await import('../../src/background.js');
  const sender = { url: 'http://127.0.0.1/data.json', tab: { id: 1 }, frameId: 0 };
  async function send(message) {
    await onMessage(message, sender, () => {});
    await setImmediate();
  }
  const openedUrls = () => createTab.mock.calls.map(call => call.arguments[0].url);

  await t.test('opens plain options, then options with the requested hash', async () => {
    await send({ type: 'unfold:open-options' });
    const openedViaApi = openOptionsPage.mock.callCount() === 1 && openedUrls().length === 0;
    const openedViaTab = openOptionsPage.mock.callCount() === 0
      && openedUrls().length === 1 && openedUrls()[0] === optionsUrl;
    assert.ok(openedViaApi || openedViaTab, 'plain options message must open one options page');

    createTab.mock.resetCalls();
    openOptionsPage.mock.resetCalls();
    await send({ type: 'unfold:open-options', hash: '#pro' });
    assert.deepEqual(openedUrls(), [optionsUrl + '#pro']);
    assert.equal(openOptionsPage.mock.callCount(), 0);
  });

  await t.test('opens a Stripe URL and rejects other schemes, hosts and lookalikes', async () => {
    createTab.mock.resetCalls();
    await send({ type: 'unfold:open-url', url: checkout });
    assert.deepEqual(openedUrls(), [checkout]);

    for (const url of [
      'http://buy.stripe.com/checkout',
      'https://buy.stripe.com',
      'https://buy.stripe.com:443/checkout',
      'https://buy.stripe.com.example.invalid/checkout',
      'https://buy.stripe.com@example.invalid/checkout',
      'https://example.invalid/checkout',
      'javascript:void(0)',
      'file:///checkout',
      null,
    ]) {
      await send({ type: 'unfold:open-url', url });
      assert.deepEqual(openedUrls(), [checkout], `must reject ${url}`);
    }
  });
});
