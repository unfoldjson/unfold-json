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
const ready = initialize();
let controller;
let request = 0;

async function initialize() {
  const [, settings] = await Promise.all([
    installPro(registry, { surface: 'local' }),
    chrome.storage.local.get({ theme: 'system' }),
  ]);
  settings.theme = normalizeTheme(settings.theme);
  document.documentElement.dataset.theme = settings.theme;
  return settings;
}

function show(text, settings, sourceBytes) {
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

document.getElementById('paste-form').addEventListener('submit', async event => {
  event.preventDefault();
  const current = ++request;
  const text = paste.value;
  const settings = await ready;
  if (current === request) show(text, settings);
});

fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  fileInput.value = '';
  const current = ++request;
  try {
    const settings = await ready;
    if (current !== request) return;
    const overCap = chooseMode(file.size, registry) === 'raw-too-large';
    const input = overCap ? file.slice(0, RAW_PREVIEW_BYTES) : file;
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const text = decoder.decode(await input.arrayBuffer(), { stream: overCap });
    if (current === request) show(text, settings, file.size);
  } catch {
    if (current !== request) return;
    status.textContent = 'Could not open this file.';
    status.hidden = false;
  }
});

async function showWelcomeSample() {
  const current = ++request;
  source.open = false;
  // The extension CSP allows same-origin frames and blocks connect requests.
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.src = chrome.runtime.getURL('sample.json');
  try {
    const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    document.body.append(frame);
    const [settings] = await Promise.all([ready, loaded]);
    if (current !== request) return;
    const text = frame.contentDocument?.querySelector('pre')?.textContent;
    if (!text) throw new Error('Sample document is empty.');
    show(text, settings);
  } catch {
    if (current !== request) return;
    source.open = true;
    status.textContent = 'Could not open the sample.';
    status.hidden = false;
  } finally {
    frame.remove();
  }
}

if (new URLSearchParams(location.search).get('sample') === 'welcome') showWelcomeSample();
