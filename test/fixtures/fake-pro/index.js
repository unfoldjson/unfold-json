import { openCheckout, openOptions } from '../../../src/core/actions.js';

function waitForRelease(root) {
  return new Promise(resolve => {
    function release(changes, area) {
      if (area !== 'local' || changes.fakeProRelease?.newValue !== true) return;
      chrome.storage.onChanged.removeListener(release);
      resolve();
    }
    chrome.storage.onChanged.addListener(release);
    root.dataset.fakeProInstall = 'waiting';
  });
}

function recordContext(ctx) {
  const { path, isArray, isObject, childCount } = ctx;
  const json = ctx.json();
  document.documentElement.dataset.fakeProContext = JSON.stringify({
    path, isArray, isObject, childCount, json, sameDocument: ctx.document === document,
  });
  return json;
}

const tools = [
  {
    action: 'fake-export',
    label: 'Fake export',
    title: 'Export the selected array as JSON',
    available: ctx => ctx.isArray && ctx.childCount > 0,
    run: ctx => ctx.download('selection.json', 'application/json', recordContext(ctx)),
  },
  {
    action: 'fake-inspect',
    label: 'Fake inspect',
    available: ctx => ctx.isObject,
    run: recordContext,
  },
  {
    action: 'fake-throw',
    label: 'Fake throw',
    available: ctx => ctx.isObject,
    run() { throw new Error('Fake tool threw'); },
  },
  {
    action: 'fake-reject',
    label: 'Fake reject',
    available: ctx => ctx.isObject,
    async run() {
      await Promise.resolve();
      throw new Error('Fake tool rejected');
    },
  },
];

export async function installPro(registry, env) {
  const { fakePro = {} } = await chrome.storage.local.get('fakePro');
  const root = document.documentElement;
  root.dataset.fakeProSurface = env?.surface ?? 'missing';
  if (fakePro.wait) await waitForRelease(root);

  if (fakePro.checkout) {
    registry.register('proOffer', {
      buy() {
        root.dataset.fakeProOffer = 'buy';
        return openCheckout(fakePro.checkout);
      },
      enterKey() {
        root.dataset.fakeProOffer = 'enterKey';
        return openOptions('#pro');
      },
    });
  }
  if (fakePro.maxBytes) registry.register('hugeFile', { maxBytes: fakePro.maxBytes });
  if (fakePro.tools) registry.register('tools', tools);
  root.dataset.fakeProInstall = 'complete';
}

export function mountProSettings(container) {
  container.dataset.fakeProInitiallyHidden = String(container.hidden);
  const heading = container.ownerDocument.createElement('h2');
  heading.textContent = 'Unfold JSON Pro';
  const message = container.ownerDocument.createElement('p');
  message.id = 'pro-message';
  message.textContent = 'Fake Pro settings mounted';
  const activate = container.ownerDocument.createElement('button');
  activate.type = 'button';
  activate.className = 'uj-primary';
  activate.textContent = 'Activate';
  container.append(heading, message, activate);
  container.hidden = false;
}
