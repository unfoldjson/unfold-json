const SCRIPT_ID = 'unfold-json-auto';
const origins = [__UJ_TEST__ ? 'http://127.0.0.1/*' : '<all_urls>'];
const css = ['viewer.css'];

async function injectIntoTab(tabId) {
  const target = { tabId };
  await chrome.scripting.insertCSS({ target, files: css });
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

async function synchronize() {
  const enabled = await isAutoFormatEnabled();
  const [registered] = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
  if (!enabled) {
    if (registered) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    await chrome.storage.local.set({ autoFormat: false });
  } else if (!registered) {
    await chrome.scripting.registerContentScripts([{
      id: SCRIPT_ID,
      js: ['content-auto.js'],
      matches: origins,
      runAt: 'document_idle',
      persistAcrossSessions: true,
    }]);
  } else if (registered.matches?.join() !== origins.join()) {
    await chrome.scripting.updateContentScripts([{ id: SCRIPT_ID, matches: origins }]);
  }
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

function syncRegistration() {
  queue(synchronize);
}

chrome.runtime.onInstalled.addListener(syncRegistration);
chrome.runtime.onStartup.addListener(syncRegistration);
chrome.permissions.onRemoved.addListener(syncRegistration);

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
  };
}
