import { looksLikeJsonDocument, isJsonContentType } from './core/detect.js';
import { createRegistry } from './core/features.js';
import { mountViewer } from './ui/viewer.js';
import { installPro } from '@unfold/pro';

async function run() {
  if (document.readyState === 'loading') {
    await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, { once: true }));
  }
  const { body, contentType } = document;
  if (!body || globalThis.unfoldJsonMounting || document.getElementById('unfold-json-root')) return;
  const type = contentType.toLowerCase();
  const jsonType = isJsonContentType(type);
  const candidate = jsonType || type === 'text/plain' || !type;
  const only = body.childNodes.length === 1 ? body.firstChild : null;
  const singleTextBody = only?.nodeType === Node.TEXT_NODE
    || (only?.nodeName === 'PRE' && [...only.childNodes].every(node => node.nodeType === Node.TEXT_NODE));
  // Chrome's built-in JSON controls may be siblings of the source <pre>.
  const pre = jsonType && [...body.children].find(child => child.nodeName === 'PRE');
  const bodyText = candidate ? (pre || body).textContent : '';
  if (!looksLikeJsonDocument({ contentType, bodyText, singleTextBody })) {
    if (!__UJ_AUTO__ && !document.getElementById('unfold-json-note')) {
      const note = document.createElement('div');
      note.id = 'unfold-json-note';
      note.setAttribute('role', 'status');
      note.textContent = "This page doesn't look like JSON.";
      note.style.cssText = 'all:initial;position:fixed;inset:auto 16px 16px auto;z-index:2147483647;'
        + 'padding:10px 14px;border:1px solid #bac8de;border-radius:8px;background:#fff;'
        + 'color:#17243b;font:14px system-ui,sans-serif;pointer-events:none';
      body.append(note);
      setTimeout(() => note.remove(), 3000);
    }
    return;
  }

  globalThis.unfoldJsonMounting = true;
  try {
    const settings = await chrome.storage.local.get({ theme: 'system' });
    const registry = createRegistry();
    await installPro(registry, { surface: location.protocol === 'file:' ? 'local' : 'web' });
    const originalChildren = [...body.childNodes];
    body.replaceChildren();
    let inserted;
    try {
      inserted = await chrome.runtime.sendMessage({ type: 'uj-insert-css' });
    } finally {
      if (!inserted) body.replaceChildren(...originalChildren);
    }
    if (!inserted) return;

    mountViewer(body, {
      text: bodyText,
      settings,
      onSettingsChange: change => chrome.storage.local.set(change),
      registry,
    });
    document.getElementById('unfold-json-root')?.classList.add('uj-page');
  } finally {
    globalThis.unfoldJsonMounting = false;
  }
}

run().catch(error => console.warn('Unfold JSON could not open this page.', error.message));
