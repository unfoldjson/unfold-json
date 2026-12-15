import { normalizeTheme } from '../core/settings.js';

const instructions = document.getElementById('pin-instructions');
const pinned = document.getElementById('pinned');
let pinCheck = 0;

async function refreshPin() {
  if (!chrome.action?.getUserSettings) return;
  const current = ++pinCheck;
  try {
    const { isOnToolbar } = await chrome.action.getUserSettings();
    if (current !== pinCheck) return;
    instructions.hidden = isOnToolbar === true;
    pinned.hidden = !instructions.hidden;
  } catch {
    // The pin instructions are available when the browser cannot report the state.
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = normalizeTheme(theme);
}

window.addEventListener('focus', refreshPin);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshPin();
});
refreshPin();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.theme) applyTheme(changes.theme.newValue);
});
chrome.storage.local.get({ theme: 'system' }).then(({ theme }) => applyTheme(theme));
