import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { build, transform } from 'esbuild';

const background = new URL('../../src/background.js', import.meta.url);
const origin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/';

function startWorker(code) {
  const listeners = [];
  const created = [];
  const registered = [];
  const event = { addListener() {} };
  runInNewContext(code, {
    console,
    URL,
    chrome: {
      runtime: {
        getURL: path => new URL(path, origin).href,
        getManifest: () => ({ action: { default_title: 'Unfold JSON' } }),
        onInstalled: { addListener: listener => listeners.push(listener) },
        onStartup: event,
        onMessage: event,
      },
      action: { onClicked: event },
      tabs: {
        onUpdated: event,
        onRemoved: event,
        create: async ({ url }) => { created.push(url); },
      },
      permissions: { onAdded: event, onRemoved: event, contains: async () => true },
      storage: {
        onChanged: event,
        local: { get: async () => ({ autoFormat: true, autoSites: [] }) },
      },
      scripting: {
        getRegisteredContentScripts: async () => [],
        registerContentScripts: async scripts => { registered.push(...scripts); },
      },
    },
  });
  return { listeners, created, registered };
}

test('welcome and registration-sync onInstalled listeners are declared at the worker top level', async () => {
  const source = await readFile(background, 'utf8');
  // esbuild removes comments and normalizes indentation so nested calls cannot match.
  const { code } = await transform(source, { loader: 'js', legalComments: 'none' });
  const registrations = code.match(/^chrome\.runtime\.onInstalled\.addListener\(/gm) ?? [];
  assert.ok(registrations.length >= 2, 'expected top-level registrations for welcome and settings sync');
});

test('onInstalled opens one welcome tab only for install and still synchronizes registration', async t => {
  const { outputFiles: [{ text: code }] } = await build({
    entryPoints: [fileURLToPath(background)],
    bundle: true,
    format: 'iife',
    write: false,
    define: { __UJ_TEST__: 'false' },
  });
  for (const reason of ['install', 'update', 'chrome_update', 'shared_module_update']) {
    await t.test(reason, async () => {
      const { listeners, created, registered } = startWorker(code);
      assert.deepEqual(created, [], 'worker startup should not open a tab');
      await Promise.all(listeners.map(listener => listener({ reason })));
      // The settings listener queues its work without returning the queued promise.
      await setImmediate();
      assert.deepEqual(registered.map(({ id }) => id), ['unfold-json-auto']);
      assert.deepEqual(created, reason === 'install' ? [origin + 'welcome.html'] : []);
    });
  }
});
