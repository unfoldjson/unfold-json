import { sanitizeSites } from './core/sites.js';

const SCRIPT_ID = 'unfold-json-auto';
const origins = [__UJ_TEST__ ? 'http://127.0.0.1/*' : '<all_urls>'];
const css = ['viewer.css'];

async function injectIntoTab(tabId) {
  const target = { tabId };
  await chrome.scripting.executeScript({ target, files: ['content.js'] });
}

chrome.action.onClicked.addListener(tab => {
  if (tab.id !== undefined) injectIntoTab(tab.id).catch(report);
});

function report(error) {
  console.warn('Unfold JSON:', error.message);
}

async function isAutoFormatEnabled() {
  const [{ autoFormat }, allowed] = await Promise.all([
    chrome.storage.local.get({ autoFormat: false }),
    chrome.permissions.contains({ origins }),
  ]);
  return autoFormat && allowed;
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
  const enabled = autoFormat && allowed;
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
  if (autoFormat && !enabled) await chrome.storage.local.set({ autoFormat: false });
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
      if (!autoFormat) {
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

chrome.runtime.onInstalled.addListener(syncRegistration);
chrome.runtime.onStartup.addListener(syncRegistration);
chrome.permissions.onRemoved.addListener(syncRegistration);
chrome.permissions.onAdded.addListener(syncRegistration);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.autoSites) syncRegistration();
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'uj-insert-css' && sender.tab?.id !== undefined && sender.frameId === 0) {
    chrome.scripting.insertCSS({ target: { tabId: sender.tab.id }, files: css })
      .then(() => respond(true), () => respond(false));
    return true;
  }
  if (sender.url !== chrome.runtime.getURL('options.html')) return;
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
