import { createRegistry } from '../core/features.js';
import { chooseMode, RAW_PREVIEW_BYTES } from '../core/limits.js';
import { normalizeTheme } from '../core/settings.js';
import { mountViewer } from '../ui/viewer.js';
import { installPro } from '@unfold/pro';

const viewer = document.getElementById('viewer');
const source = document.getElementById('source');
const paste = document.getElementById('paste');
const fileInput = document.getElementById('file');
const status = document.getElementById('file-status');
const registry = createRegistry();
installPro(registry);

const settings = await chrome.storage.local.get({ theme: 'system' });
settings.theme = normalizeTheme(settings.theme);
document.documentElement.dataset.theme = settings.theme;
let controller;
let request = 0;

function show(text, sourceBytes) {
  status.hidden = true;
  source.open = false;
  controller?.destroy();
  controller = mountViewer(viewer, {
    text,
    sourceBytes,
    registry,
    settings,
    onSettingsChange(change) {
      Object.assign(settings, change);
      document.documentElement.dataset.theme = settings.theme;
      return chrome.storage.local.set(change);
    },
  });
}

document.getElementById('paste-form').addEventListener('submit', event => {
  event.preventDefault();
  request++;
  show(paste.value);
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.value = '';
  const current = ++request;
  try {
    const overCap = chooseMode(file.size, registry) === 'raw-too-large';
    const input = overCap ? file.slice(0, RAW_PREVIEW_BYTES) : file;
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const text = decoder.decode(await input.arrayBuffer(), { stream: overCap });
    if (current === request) show(text, file.size);
  } catch {
    if (current !== request) return;
    status.textContent = 'Could not open this file.';
    status.hidden = false;
  }
});
