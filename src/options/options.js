import { MAX_SITES, normalizeSite, sanitizeSites } from '../core/sites.js';
import { normalizeTheme } from '../core/settings.js';
import { mountProSettings } from '@unfold/pro';

const autoFormat = document.getElementById('auto-format');
const theme = document.getElementById('theme');
const status = document.getElementById('status');
const siteForm = document.getElementById('site-form');
const siteInput = document.getElementById('site-input');
const siteAdd = document.getElementById('site-add');
const siteList = document.getElementById('site-list');
const origins = [__UJ_TEST__ ? 'http://127.0.0.1/*' : '<all_urls>'];
let sites = [];
let siteRender = 0;
let changingSites = false;

const notice = document.getElementById('file-access-note');
if (new URLSearchParams(location.search).get('notice') === 'file-access') {
  notice.hidden = false;
} else {
  chrome.runtime.sendMessage({ type: 'uj-file-access-notice' }).then(requested => {
    notice.hidden = !requested;
  }).catch(() => {});
}

function applyTheme(value) {
  theme.value = normalizeTheme(value);
  document.documentElement.dataset.theme = theme.value;
}

async function refresh() {
  const [settings, allowed] = await Promise.all([
    chrome.storage.local.get({ autoFormat: false, theme: 'system' }),
    chrome.permissions.contains({ origins }),
  ]);
  autoFormat.checked = settings.autoFormat === true && allowed;
  applyTheme(settings.theme);
}

function siteRow(pattern, allowed) {
  const row = document.createElement('li');
  row.dataset.pattern = pattern;
  const name = document.createElement('span');
  name.className = 'uj-site-name';
  name.textContent = normalizeSite(pattern).display;
  const state = document.createElement('span');
  state.dataset.role = 'site-state';
  state.textContent = allowed ? 'Active' : 'Needs access';
  row.append(name, state);

  const actions = allowed ? [] : [['grant-site', 'Grant access']];
  actions.push(['remove-site', 'Remove']);
  for (const [action, label] of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action;
    button.textContent = label;
    row.append(button);
  }
  return row;
}

async function renderSites() {
  const render = ++siteRender;
  const { autoSites } = await chrome.storage.local.get({ autoSites: [] });
  const patterns = sanitizeSites(autoSites);
  const access = await Promise.all(patterns.map(pattern => chrome.permissions.contains({ origins: [pattern] })));
  if (render !== siteRender) return;
  sites = patterns;
  siteList.replaceChildren(...sites.map((pattern, index) => siteRow(pattern, access[index])));
  siteInput.disabled = siteAdd.disabled = false;
}

async function saveSites(updated) {
  const response = await chrome.runtime.sendMessage({ type: 'uj-auto-sites', sites: updated });
  if (response.error) throw new Error(response.error);
  sites = response.sites;
}

siteForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (changingSites) return;
  const { ok, pattern, display, error } = normalizeSite(siteInput.value);
  if (!ok) {
    status.textContent = error;
    return;
  }
  if (sites.includes(pattern)) {
    status.textContent = 'Already added.';
    return;
  }
  if (sites.length >= MAX_SITES) {
    status.textContent = `You can add up to ${MAX_SITES} sites.`;
    return;
  }
  changingSites = true;
  try {
    if (!(await chrome.permissions.request({ origins: [pattern] }))) {
      status.textContent = `Access to ${display} was declined.`;
      return;
    }
    await saveSites([...sites, pattern]);
    siteInput.value = '';
    await renderSites();
    status.textContent = `Added ${display}.`;
  } catch {
    status.textContent = 'Could not add the site.';
  } finally {
    changingSites = false;
  }
});

siteList.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button || changingSites) return;
  const { pattern } = button.closest('li').dataset;
  changingSites = true;
  status.textContent = '';
  try {
    if (button.dataset.action === 'grant-site') {
      await chrome.permissions.request({ origins: [pattern] });
    } else {
      await saveSites(sites.filter(site => site !== pattern));
    }
    await renderSites();
  } catch {
    status.textContent = 'Could not change site access.';
  } finally {
    changingSites = false;
  }
});

autoFormat.addEventListener('change', async () => {
  const enabled = autoFormat.checked;
  autoFormat.disabled = true;
  status.textContent = '';
  try {
    if (enabled && !(await chrome.permissions.request({ origins }))) {
      autoFormat.checked = false;
      status.textContent = 'Automatic formatting is off. Website access was declined.';
      return;
    }
    const response = await chrome.runtime.sendMessage({ type: 'uj-auto-format', enabled });
    if (response.error) throw new Error(response.error);
    autoFormat.checked = response.enabled;
  } catch {
    await refresh();
    status.textContent = 'Could not change automatic formatting.';
  } finally {
    autoFormat.disabled = false;
  }
});

theme.addEventListener('change', async () => {
  applyTheme(theme.value);
  await chrome.storage.local.set({ theme: theme.value });
});

chrome.permissions.onRemoved.addListener(refresh);
chrome.permissions.onAdded.addListener(renderSites);
chrome.permissions.onRemoved.addListener(renderSites);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.theme) applyTheme(changes.theme.newValue ?? 'system');
  if (changes.autoFormat) refresh();
  if (changes.autoSites) renderSites();
});

await Promise.all([refresh(), renderSites()]);
autoFormat.disabled = theme.disabled = false;
mountProSettings(document.getElementById('pro-settings'));
