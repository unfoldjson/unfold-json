const autoFormat = document.getElementById('auto-format');
const theme = document.getElementById('theme');
const status = document.getElementById('status');
const origins = [__UJ_TEST__ ? 'http://127.0.0.1/*' : '<all_urls>'];

function applyTheme(value) {
  theme.value = value;
  document.documentElement.dataset.theme = value;
}

async function refresh() {
  const [settings, allowed] = await Promise.all([
    chrome.storage.local.get({ autoFormat: false, theme: 'system' }),
    chrome.permissions.contains({ origins }),
  ]);
  autoFormat.checked = Boolean(settings.autoFormat && allowed);
  applyTheme(settings.theme);
}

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
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) applyTheme(changes.theme.newValue ?? 'system');
});

await refresh();
autoFormat.disabled = theme.disabled = false;
