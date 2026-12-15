import { CHECKOUT_URL_PREFIX } from './core/actions.js';
import { sanitizeSites } from './core/sites.js';

const SCRIPT_ID = 'unfold-json-auto';
const origins = [__UJ_TEST__ ? 'http://127.0.0.1/*' : '<all_urls>'];
const css = ['viewer.css'];
const optionsUrl = chrome.runtime.getURL('options.html');
const noticeUrl = optionsUrl + '?notice=file-access';
const actionTitle = chrome.runtime.getManifest().action.default_title;
const fileAccessTitle = 'Unfold JSON: turn on "Allow access to file URLs" to format local files';
const actionClicks = new Map();
let openingNotice;
let pendingNotice = false;

async function injectIntoTab(tabId) {
  const target = { tabId };
  await chrome.scripting.executeScript({ target, files: ['content.js'], injectImmediately: true });
}

async function injectForClick(tabId) {
  // Chrome can leave executeScript pending on view-source tabs and report
  // the inner HTTP URL. Bound the click even when the scheme is hidden.
  let timer;
  try {
    return await Promise.race([
      injectIntoTab(tabId).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function openFileAccessNotice() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'] });
  const settings = contexts.find(context => context.documentUrl?.split(/[?#]/, 1)[0] === optionsUrl);
  if (settings) {
    pendingNotice = false;
    await chrome.tabs.update(settings.tabId, {
      active: true,
      ...(settings.documentUrl === noticeUrl ? {} : { url: noticeUrl }),
    });
    await chrome.windows.update(settings.windowId, { focused: true });
    return;
  }
  // Chrome opens the manifest's options URL. The new page claims the notice on load.
  pendingNotice = true;
  try {
    await chrome.runtime.openOptionsPage();
  } catch (error) {
    pendingNotice = false;
    throw error;
  }
}

async function handleActionClick({ id: tabId, url }) {
  if (tabId === undefined || /^(chrome|view-source):/.test(url ?? '')) return;
  const click = {};
  actionClicks.set(tabId, click);
  try {
    try {
      if (!await injectForClick(tabId)) return;
    } catch (error) {
      report(error);
      const fileAccess = await chrome.extension.isAllowedFileSchemeAccess().catch(() => undefined);
      if (fileAccess !== false
          || (url && !url.startsWith('file://'))
          || actionClicks.get(tabId) !== click) return;

      await Promise.all([
        chrome.action.setBadgeText({ tabId, text: '!' }),
        chrome.action.setBadgeBackgroundColor({ tabId, color: '#b92f12' }),
        chrome.action.setBadgeTextColor?.({ tabId, color: '#f3ecda' }),
        chrome.action.setTitle({ tabId, title: fileAccessTitle }),
      ]);
      if (actionClicks.get(tabId) !== click) return;
      openingNotice ??= openFileAccessNotice().finally(() => { openingNotice = undefined; });
      await openingNotice;
      return;
    }

    if (actionClicks.get(tabId) !== click) return;
    await Promise.all([
      chrome.action.setBadgeText({ tabId, text: '' }),
      chrome.action.setTitle({ tabId, title: actionTitle }),
    ]);
  } finally {
    if (actionClicks.get(tabId) === click) actionClicks.delete(tabId);
  }
}

chrome.action.onClicked.addListener(tab => handleActionClick(tab).catch(report));
// Chrome resets per-tab action state on navigation and close. Drop stale clicks too.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'loading') actionClicks.delete(tabId);
});
chrome.tabs.onRemoved.addListener(tabId => actionClicks.delete(tabId));

function report(error) {
  console.warn('Unfold JSON:', error.message);
}

async function isAutoFormatEnabled() {
  const [{ autoFormat }, allowed] = await Promise.all([
    chrome.storage.local.get({ autoFormat: false }),
    chrome.permissions.contains({ origins }),
  ]);
  return autoFormat === true && allowed;
}

async function hasSiteAccess(pattern) {
  if (__UJ_TEST__ && pattern.startsWith('*://')) {
    const httpPattern = pattern.replace('*:', 'http:');
    if (await chrome.permissions.contains({ origins: [httpPattern] })) return true;
  }
  return chrome.permissions.contains({ origins: [pattern] });
}

async function synchronize() {
  const [{ autoFormat, autoSites }, allowed] = await Promise.all([
    chrome.storage.local.get({ autoFormat: false, autoSites: [] }),
    chrome.permissions.contains({ origins }),
  ]);
  const enabled = autoFormat === true && allowed;
  const sites = enabled ? [] : sanitizeSites(autoSites);
  const access = await Promise.all(sites.map(hasSiteAccess));
  const matches = enabled ? origins : sites.filter((_, index) => access[index]);
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (!matches.length) {
    if (registered) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
  } else if (!registered) {
    await chrome.scripting.registerContentScripts([{
      id: SCRIPT_ID,
      js: ['content-auto.js'],
      matches,
      runAt: 'document_idle',
      persistAcrossSessions: true,
    }]);
  } else if (registered.matches?.slice().sort().join() !== matches.slice().sort().join()) {
    await chrome.scripting.updateContentScripts([{ id: SCRIPT_ID, matches }]);
  }
  if (autoFormat === true && !enabled) await chrome.storage.local.set({ autoFormat: false });
  return enabled;
}

let pending = Promise.resolve();
function queue(operation) {
  const task = pending.then(operation);
  pending = task.catch(report);
  return task;
}

function setAutoFormat(enabled) {
  return queue(async () => {
    const allowed = await chrome.permissions.contains({ origins });
    await chrome.storage.local.set({ autoFormat: enabled && allowed });
    try {
      return await synchronize();
    } catch (error) {
      if (enabled) {
        await chrome.storage.local.set({ autoFormat: false });
        if (!__UJ_TEST__) await chrome.permissions.remove({ origins });
      }
      throw error;
    } finally {
      if (!enabled && !__UJ_TEST__) await chrome.permissions.remove({ origins });
    }
  });
}

function setAutoSites(patterns) {
  return queue(async () => {
    const sites = sanitizeSites(patterns);
    const previous = __UJ_TEST__ ? null : await chrome.storage.local.get({ autoFormat: false, autoSites: [] });
    await chrome.storage.local.set({ autoSites: sites });
    if (!__UJ_TEST__) {
      const { autoFormat, autoSites } = previous;
      if (autoFormat !== true) {
        for (const pattern of sanitizeSites(autoSites)) {
          if (!sites.includes(pattern)) await chrome.permissions.remove({ origins: [pattern] }).catch(() => {});
        }
      }
    }
    await synchronize();
    return sites;
  });
}

function syncRegistration() {
  queue(synchronize);
}

async function openRequestedPage({ type, hash, url }) {
  if (type === 'unfold:open-options') {
    if (typeof hash !== 'string' || !hash) {
      await chrome.runtime.openOptionsPage();
    } else {
      const options = new URL(optionsUrl);
      options.hash = hash;
      await chrome.tabs.create({ url: options.href });
    }
  } else if (typeof url === 'string' && url.startsWith(CHECKOUT_URL_PREFIX)) {
    await chrome.tabs.create({ url });
  } else {
    throw new Error('This URL cannot be opened.');
  }
}

chrome.runtime.onInstalled.addListener(syncRegistration);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') return chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(report);
});
chrome.runtime.onStartup.addListener(syncRegistration);
chrome.permissions.onRemoved.addListener(syncRegistration);
chrome.permissions.onAdded.addListener(syncRegistration);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.autoSites || changes.autoFormat)) syncRegistration();
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'uj-insert-css' && sender.tab?.id !== undefined && sender.frameId === 0) {
    chrome.scripting.insertCSS({ target: { tabId: sender.tab.id }, files: css })
      .then(() => respond(true), () => respond(false));
    return true;
  }
  if (message?.type === 'unfold:open-options' || message?.type === 'unfold:open-url') {
    openRequestedPage(message).then(() => respond(), error => respond({ error: error.message }));
    return true;
  }
  if (sender.url !== optionsUrl && sender.url !== noticeUrl) return;
  if (message?.type === 'uj-file-access-notice') {
    respond(pendingNotice);
    pendingNotice = false;
    return;
  }
  if (message?.type === 'uj-auto-format') {
    setAutoFormat(message.enabled === true)
      .then(enabled => respond({ enabled }), error => respond({ error: error.message }));
    return true;
  }
  if (message?.type === 'uj-auto-sites') {
    setAutoSites(message.sites)
      .then(sites => respond({ sites }), error => respond({ error: error.message }));
    return true;
  }
});

if (__UJ_TEST__) {
  globalThis.__ujTest = {
    injectIntoTab,
    async clickAction(tabId) {
      await handleActionClick(await chrome.tabs.get(tabId)).catch(report);
    },
    async enableAutoFormat() {
      if (!(await chrome.permissions.contains({ origins })) && !(await chrome.permissions.request({ origins }))) {
        return false;
      }
      return setAutoFormat(true);
    },
    disableAutoFormat: () => setAutoFormat(false),
    isAutoFormatEnabled,
    setAutoSites,
    async getAutoSites() {
      const { autoSites } = await chrome.storage.local.get({ autoSites: [] });
      return autoSites;
    },
  };
}
