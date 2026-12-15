import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getServiceWorker, launchExtensionContext, rawJson, serveFixtures, waitForWelcome } from './helpers.js';

const note = '#file-access-note';
const ready = '#unfold-json-root[data-state="ready"]';
const defaultTitle = 'Unfold JSON';
const noticeTitle = 'Unfold JSON: turn on "Allow access to file URLs" to format local files';

async function openSession(t, allowFileAccess) {
  const directory = await mkdtemp(join(tmpdir(), 'unfold-json-file-access-'));
  const profile = join(directory, 'profile');
  let context;
  t.after(async () => {
    try {
      await context?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  context = await launchExtensionContext(profile);
  await waitForWelcome(context);
  let worker = await getServiceWorker(context);
  const extensionId = new URL(worker.url()).hostname;
  if (!allowFileAccess) {
    await context.close();
    context = undefined;
    const preferencesPath = join(profile, 'Default', 'Preferences');
    const preferences = JSON.parse(await readFile(preferencesPath, 'utf8'));
    preferences.extensions.settings[extensionId].newAllowFileAccess = false;
    await writeFile(preferencesPath, JSON.stringify(preferences));
    context = await launchExtensionContext(profile);
    worker = await getServiceWorker(context);
  }

  assert.equal(await worker.evaluate(() => chrome.extension.isAllowedFileSchemeAccess()),
    allowFileAccess, 'expected the Chromium profile to match the requested file-access setting');

  // Capture the new tab by ID before navigating. Chrome can hide its file URL.
  const listTabIds = () => worker.evaluate(async () =>
    (await chrome.tabs.query({})).map(tab => tab.id));
  const existingIds = new Set(await listTabIds());
  const page = await context.newPage();
  const addedIds = (await listTabIds()).filter(id => !existingIds.has(id));
  assert.equal(addedIds.length, 1, 'expected one new target tab');
  const [tabId] = addedIds;
  assert.ok(Number.isInteger(tabId), 'expected a numeric tab ID');

  const settingsUrl = new URL('/options.html', worker.url());
  const isSettingsUrl = url => url.protocol === settingsUrl.protocol
    && url.host === settingsUrl.host && url.pathname === settingsUrl.pathname;
  const clickAction = () => worker.evaluate(id => globalThis.__ujTest.clickAction(id), tabId);

  return {
    page,
    tabId,
    settingsPages: () => context.pages().filter(tab => isSettingsUrl(new URL(tab.url()))),
    openSettings: () => page.goto(settingsUrl.href),
    async openFile() {
      const fixture = join(directory, 'data.json');
      await writeFile(fixture, rawJson);
      await page.goto(pathToFileURL(fixture).href);
    },
    clickAction,
    badgeText: () => worker.evaluate(id => chrome.action.getBadgeText({ tabId: id }), tabId),
    async clickAndFindSettings() {
      const [settings] = await Promise.all([
        context.waitForEvent('page'),
        clickAction(),
      ]);
      await settings.waitForURL(isSettingsUrl);
      return settings;
    },
    actionState: () => worker.evaluate(async id => {
      const tab = { tabId: id };
      return {
        title: await chrome.action.getTitle(tab),
        background: await chrome.action.getBadgeBackgroundColor(tab),
        textColor: await chrome.action.getBadgeTextColor?.(tab),
      };
    }, tabId),
  };
}

test('a blocked file click marks the tab and opens a single settings notice', async t => {
  const session = await openSession(t, false);
  await session.openFile();
  const settings = await session.clickAndFindSettings();
  const notice = settings.locator(note);
  await notice.waitFor();
  assert.match(await notice.textContent(), /Allow access to file URLs/);
  assert.match(await notice.textContent(), /chrome:\/\/extensions/i);
  assert.match(await notice.textContent(), /reload/i);
  assert.match(await notice.getAttribute('role') ?? '', /^(note|status)$/);

  assert.equal(await session.badgeText(), '!');
  const { title, background, textColor } = await session.actionState();
  assert.deepEqual(background, [185, 47, 18, 255]);
  if (textColor !== undefined) assert.deepEqual(textColor, [243, 236, 218, 255]);
  assert.equal(title, noticeTitle);
  assert.deepEqual(session.settingsPages(), [settings]);

  await session.page.bringToFront();
  await session.clickAction();
  assert.deepEqual(session.settingsPages(), [settings]);
});

test('settings opened normally with file access off hides the notice', async t => {
  const session = await openSession(t, false);
  await session.openSettings();
  assert.equal(await session.page.locator(note).isVisible(), false);
});

test('navigating away from a blocked file clears its badge and restores the title', async t => {
  const session = await openSession(t, false);
  await session.openFile();
  const settings = await session.clickAndFindSettings();
  await settings.locator(note).waitFor();
  assert.equal(await session.badgeText(), '!');
  assert.equal((await session.actionState()).title, noticeTitle);

  await session.page.goto('about:blank');
  await settings.waitForFunction(async ({ tabId, title }) => {
    const badge = await chrome.action.getBadgeText({ tabId });
    return badge === '' && await chrome.action.getTitle({ tabId }) === title;
  }, { tabId: session.tabId, title: defaultTitle });
});

test('a local JSON file formats with file access on and leaves the badge clear', async t => {
  const session = await openSession(t, true);
  await session.openFile();
  await session.clickAction();
  await session.page.locator(ready).waitFor();
  assert.equal(await session.badgeText(), '');
  assert.equal(session.settingsPages().length, 0);
});

test('HTTP JSON formats with file access off and leaves the badge clear', async t => {
  const server = await serveFixtures(t);
  const session = await openSession(t, false);
  await session.page.goto(server.origin + '/data.json');
  await session.clickAction();
  await session.page.locator(ready).waitFor();
  assert.equal(await session.badgeText(), '');
  assert.equal(session.settingsPages().length, 0);
});

test('a restricted non-file page leaves the badge clear with file access on', async t => {
  const session = await openSession(t, true);
  await session.page.goto('chrome://version/');
  await session.clickAction();
  assert.equal(await session.badgeText(), '');
  assert.equal(session.settingsPages().length, 0);
});
