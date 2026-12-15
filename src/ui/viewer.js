import { chooseMode, FREE_MAX_BYTES } from '../core/limits.js';
import { buildModel, createView } from '../core/model.js';
import { parseJson } from '../core/parse.js';
import { copyText, formatPath, pathOf } from '../core/path.js';
import { search } from '../core/search.js';
import { indexRaw, safeBoundary } from './raw.js';

const MIB = 1024 * 1024;
const RAW_VIRTUAL_THRESHOLD = 2 * MIB;
const ROW_HEIGHT = 20;
const OVERSCAN = 8;
const MAX_SPACER_HEIGHT = 30_000_000;
const THEMES = ['system', 'light', 'dark'];

function byteLength(text) {
  // Avoid allocating an encoded copy of the input.
  const firstNonAscii = text.search(/[^\x00-\x7f]/);
  let bytes = text.length;
  if (firstNonAscii === -1) return bytes;
  for (let i = firstNonAscii; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) continue;
    bytes += code < 0x800 ? 1 : 2;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
  }
  return bytes;
}

async function writeClipboard(root, text) {
  const { ownerDocument: doc } = root;
  try {
    await doc.defaultView.navigator.clipboard.writeText(text);
  } catch {
    const focus = doc.activeElement;
    const field = doc.createElement('textarea');
    field.className = 'uj-clipboard';
    field.value = text;
    root.append(field);
    try {
      field.select();
      if (!doc.execCommand('copy')) throw new Error('Clipboard unavailable');
    } finally {
      field.remove();
      focus?.focus({ preventScroll: true });
    }
  }
}

export function mountViewer(container, { text, settings, onSettingsChange, registry }) {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  const start = win.performance.now();
  const bytes = byteLength(text);
  const mode = chooseMode(bytes, registry);
  const hugeFile = mode === 'pro-huge' && registry.get('hugeFile');
  if (typeof hugeFile === 'function') {
    return hugeFile(container, { text, settings, onSettingsChange });
  }

  const parsed = mode === 'tree' ? parseJson(text) : null;
  const parseEnd = win.performance.now();
  const model = parsed?.ok ? buildModel(parsed.value) : null;
  const view = model && createView(model, { expandDepth: 2 });
  const overCap = !parsed;
  const virtualRaw = overCap || bytes >= RAW_VIRTUAL_THRESHOLD;

  function element(tag, parent, { className, role, content } = {}) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (role) node.dataset.role = role;
    if (content !== undefined) node.textContent = content;
    parent.append(node);
    return node;
  }

  const root = element('section', container);
  root.id = 'unfold-json-root';
  root.dataset.state = model ? 'ready' : parsed ? 'error' : 'raw-too-large';
  const toolbar = element('div', root, { className: 'uj-toolbar' });
  const commands = element('div', toolbar, { className: 'uj-controls' });
  const find = element('div', toolbar, { className: 'uj-controls' });
  const status = element('span', toolbar, { role: 'status' });
  status.setAttribute('role', 'status');
  const media = win.matchMedia('(prefers-color-scheme: dark)');
  let theme = THEMES.includes(settings?.theme) ? settings.theme : 'system';
  let selected = 0;
  let matches = [];
  let matchIndex = 0;
  let frame = 0;

  function button(parent, action, label, handler, disabled = false) {
    const control = element('button', parent, { content: label });
    control.type = 'button';
    control.dataset.action = action;
    control.disabled = disabled;
    if (handler) control.addEventListener('click', handler);
    return control;
  }

  const rawButton = button(commands, 'toggle-raw', 'Raw', () => {
    setRaw(root.dataset.view === 'tree');
  }, !model);
  const expandButton = button(commands, 'expand-all', 'Expand all', () => {
    view.expandAll();
    render();
  });
  const collapseButton = button(commands, 'collapse-all', 'Collapse all', () => {
    view.collapseAll();
    viewport.scrollTop = 0;
    render();
  });
  const copyPath = button(commands, 'copy-path', 'Copy path', () => copy('path'));
  const copyValue = button(commands, 'copy-value', 'Copy value', () => copy('value'));
  const themeButton = button(commands, 'theme', '', () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    applyTheme();
    onSettingsChange?.({ theme });
  });
  const input = element('input', find, { role: 'search' });
  input.type = 'search';
  input.placeholder = 'Search keys and values';
  input.setAttribute('aria-label', input.placeholder);
  const counter = element('span', find, { role: 'match-count' });
  counter.setAttribute('aria-live', 'polite');
  const previous = button(find, 'search-prev', '↑', () => moveMatch(-1), true);
  const next = button(find, 'search-next', '↓', () => moveMatch(1), true);
  previous.setAttribute('aria-label', 'Previous match');
  next.setAttribute('aria-label', 'Next match');

  if (parsed && !parsed.ok) {
    const { message, line, column } = parsed.error;
    element('div', root, { role: 'error', content: `Invalid JSON at line ${line}, column ${column}. ${message}` });
  } else if (overCap) {
    const panel = element('div', root, { className: 'uj-message' });
    const size = (bytes / MIB).toFixed(1);
    const limit = FREE_MAX_BYTES / MIB;
    element('div', panel, {
      role: 'limit-message',
      content: `This file is ${size} MB. Free opens files up to ${limit} MB; Unfold JSON Pro opens larger files.`,
    });
    const actions = element('div', panel, { className: 'uj-controls' });
    button(actions, 'get-pro', 'Get Pro');
    button(actions, 'show-preview', 'Show first 1 MB as text', () => setRaw(true));
  }

  const viewport = element('div', root, { role: 'viewport' });
  const spacer = element('div', viewport, { className: 'uj-spacer' });
  const layer = element('div', spacer, { className: 'uj-layer' });
  const raw = element(virtualRaw ? 'div' : 'pre', root, { role: 'raw' });
  let rawText;
  let rawOffsets;
  let rawSpacer;
  let rawLayer;

  function applyTheme() {
    root.dataset.themeSetting = theme;
    root.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
    themeButton.textContent = `Theme · ${theme}`;
  }

  function setRaw(show) {
    root.dataset.view = show || !view ? 'raw' : 'tree';
    raw.hidden = !show;
    viewport.hidden = show || !view;
    rawButton.textContent = show && view ? 'Pretty' : 'Raw';
    for (const control of [expandButton, collapseButton, copyPath, copyValue, input]) {
      control.disabled = show || !view;
    }
    previous.disabled = next.disabled = show || !matches.length;
    if (show && rawText === undefined) {
      rawText = overCap ? text.slice(0, safeBoundary(text, MIB)) : text;
      if (virtualRaw) {
        rawOffsets = indexRaw(rawText);
        raw.dataset.virtualized = 'true';
        rawSpacer = element('div', raw, { className: 'uj-spacer' });
        rawLayer = element('div', rawSpacer, { className: 'uj-layer' });
      } else {
        raw.textContent = rawText;
      }
    }
    render();
  }

  async function copy(kind) {
    try {
      const value = kind === 'path' ? formatPath(pathOf(model, selected)) : copyText(model, selected);
      await writeClipboard(root, value);
      status.textContent = `Copied ${kind}`;
    } catch {
      status.textContent = `Could not copy ${kind}`;
    }
  }

  function makeRow(index) {
    const { nodeId, depth, closing } = view.rowAt(index);
    const row = doc.createElement('div');
    row.className = closing ? 'uj-row uj-closing' : 'uj-row';
    row.dataset.nodeId = nodeId;
    row.dataset.depth = depth;
    row.style.paddingInlineStart = `${8 + Math.min(depth, 80) * 16}px`;
    const type = model.type(nodeId);
    const object = type === 'object';
    const container = object || type === 'array';
    const open = object ? '{' : '[';
    const close = object ? '}' : ']';
    if (closing) {
      element('span', row, { className: 'uj-gutter' });
      row.append(close);
      return row;
    }

    row.dataset.path = formatPath(pathOf(model, nodeId));
    row.classList.toggle('uj-selected', nodeId === selected);
    row.classList.toggle('uj-current-match', nodeId === matches[matchIndex]);
    if (container) {
      const expanded = view.isExpanded(nodeId);
      const toggle = element('button', row, { className: 'uj-toggle', content: expanded ? '▾' : '▸' });
      toggle.type = 'button';
      toggle.disabled = model.childCount(nodeId) === 0;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', expanded ? 'Collapse' : 'Expand');
    } else {
      element('span', row, { className: 'uj-gutter' });
    }

    const key = model.key(nodeId);
    if (typeof key === 'string') {
      element('span', row, { className: 'uj-key', content: JSON.stringify(key) });
      row.append(': ');
    } else if (typeof key === 'number') {
      element('span', row, { className: 'uj-index', content: `${key}: ` });
    }

    if (container) {
      const count = model.childCount(nodeId);
      if (view.isExpanded(nodeId)) row.append(open);
      else if (!count) row.append(open + close);
      else element('span', row, { className: 'uj-summary', content: open + count + close });
    } else {
      const value = model.value(nodeId);
      element('span', row, {
        className: `uj-value uj-${type}`,
        content: type === 'string' ? JSON.stringify(value) : String(value),
      });
    }
    return row;
  }

  function geometry(count, scrollport, scrollSpacer) {
    const height = scrollport.clientHeight;
    const fullHeight = count * ROW_HEIGHT;
    const scrollHeight = Math.min(fullHeight, MAX_SPACER_HEIGHT);
    const scale = fullHeight > scrollHeight ? (fullHeight - height) / (scrollHeight - height) : 1;
    scrollSpacer.style.height = `${scrollHeight}px`;
    return { height, scale };
  }

  function renderRows(count, scrollport, scrollSpacer, rowLayer, createRow) {
    const { height, scale } = geometry(count, scrollport, scrollSpacer);
    const scrollTop = scrollport.scrollTop;
    const logicalTop = scrollTop * scale;
    const start = Math.max(0, Math.floor(logicalTop / ROW_HEIGHT) - OVERSCAN);
    const end = Math.min(count, start + 300, Math.ceil((logicalTop + height) / ROW_HEIGHT) + OVERSCAN);
    rowLayer.style.top = `${scrollTop - logicalTop + start * ROW_HEIGHT}px`;
    const rows = doc.createDocumentFragment();
    for (let index = start; index < end; index++) rows.append(createRow(index));
    rowLayer.replaceChildren(rows);
  }

  function makeRawRow(index) {
    const start = rawOffsets[index];
    let end = rawOffsets[index + 1] ?? rawText.length;
    if (end > start && rawText.charCodeAt(end - 1) === 10) end--;
    if (end > start && rawText.charCodeAt(end - 1) === 13) end--;
    const row = doc.createElement('div');
    row.className = 'uj-raw-line';
    row.dataset.start = start;
    row.textContent = rawText.slice(start, end);
    return row;
  }

  function render() {
    if (!raw.hidden && rawOffsets) {
      renderRows(rawOffsets.length, raw, rawSpacer, rawLayer, makeRawRow);
    } else if (view && !viewport.hidden) {
      renderRows(view.rowCount(), viewport, spacer, layer, makeRow);
    }
  }

  function select(id) {
    layer.querySelector('.uj-selected')?.classList.remove('uj-selected');
    selected = id;
    layer.querySelector(`.uj-row[data-node-id="${id}"]:not(.uj-closing)`)?.classList.add('uj-selected');
    status.textContent = '';
  }

  function revealMatch() {
    counter.textContent = matches.length ? `${matchIndex + 1} / ${matches.length}` : input.value ? '0 results' : '';
    previous.disabled = next.disabled = !matches.length;
    if (matches.length) {
      const id = matches[matchIndex];
      view.expandTo(id);
      const { height, scale } = geometry(view.rowCount(), viewport, spacer);
      const top = view.indexOfNode(id) * ROW_HEIGHT;
      const visibleTop = viewport.scrollTop * scale;
      if (top < visibleTop || top + ROW_HEIGHT > visibleTop + height) {
        viewport.scrollTop = Math.max(0, top - Math.floor(height / 2)) / scale;
      }
    }
    render();
  }

  function moveMatch(step) {
    if (!matches.length) return;
    matchIndex = (matchIndex + step + matches.length) % matches.length;
    revealMatch();
  }

  input.addEventListener('input', () => {
    matches = search(model, input.value);
    matchIndex = 0;
    revealMatch();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      moveMatch(event.shiftKey ? -1 : 1);
    }
  });
  layer.addEventListener('click', event => {
    const row = event.target.closest('.uj-row:not(.uj-closing)');
    if (!row) return;
    const id = Number(row.dataset.nodeId);
    select(id);
    if (event.target.closest('.uj-toggle')) {
      view.toggle(id);
      render();
      layer.querySelector(`.uj-row[data-node-id="${id}"] .uj-toggle`)?.focus({ preventScroll: true });
    }
  });

  function scheduleRender() {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }

  viewport.addEventListener('scroll', scheduleRender, { passive: true });
  if (virtualRaw) raw.addEventListener('scroll', scheduleRender, { passive: true });
  const resize = new win.ResizeObserver(scheduleRender);
  resize.observe(viewport);
  if (virtualRaw) resize.observe(raw);
  media.addEventListener('change', applyTheme);
  applyTheme();
  setRaw(Boolean(parsed && !model));
  if (model) {
    root.dataset.parseMs = (parseEnd - start).toFixed(2);
    root.dataset.renderMs = (win.performance.now() - parseEnd).toFixed(2);
  }

  return {
    destroy() {
      resize.disconnect();
      media.removeEventListener('change', applyTheme);
      win.cancelAnimationFrame(frame);
      root.remove();
    },
  };
}
