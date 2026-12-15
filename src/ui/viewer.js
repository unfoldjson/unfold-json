import { chooseMode, FREE_MAX_BYTES, maxTreeBytes, RAW_PREVIEW_BYTES } from '../core/limits.js';
import { createView } from '../core/model.js';
import { parseDocument } from '../core/parse.js';
import { copyValue, formatPath, pathOf } from '../core/path.js';
import { search } from '../core/search.js';
import { normalizeTheme, THEMES } from '../core/settings.js';
import { indexRaw, safeBoundary } from './raw.js';

const MIB = 1024 * 1024;
const RAW_VIRTUAL_THRESHOLD = 2 * MIB;
const ROW_HEIGHT = 20;
const OVERSCAN = 8;
const MAX_SPACER_HEIGHT = 30_000_000;
const STRING_PREVIEW_LENGTH = 10_000;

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

function rawPreview(text) {
  const firstNonAscii = text.slice(0, RAW_PREVIEW_BYTES).search(/[^\x00-\x7f]/);
  if (firstNonAscii === -1) return text.slice(0, RAW_PREVIEW_BYTES);
  let bytes = firstNonAscii;
  let end = firstNonAscii;
  while (end < text.length && bytes < RAW_PREVIEW_BYTES) {
    const code = text.codePointAt(end);
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > RAW_PREVIEW_BYTES) break;
    bytes += size;
    end += size === 4 ? 2 : 1;
  }
  return text.slice(0, end);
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

export function mountViewer(container, { text, sourceBytes, settings, onSettingsChange, registry }) {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  const start = win.performance.now();
  const bytes = sourceBytes ?? byteLength(text);
  const mode = chooseMode(bytes, registry);
  if (mode === 'pro-huge') {
    return registry.get('hugeFile')(container, { text, settings, onSettingsChange });
  }

  const parsed = mode === 'tree' ? parseDocument(text) : null;
  const parseEnd = win.performance.now();
  const model = parsed?.model;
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
  const formatNote = parsed?.note ?? '';
  const status = element('span', toolbar, { role: 'status', content: formatNote });
  status.setAttribute('role', 'status');
  const media = win.matchMedia('(prefers-color-scheme: dark)');
  let theme = normalizeTheme(settings?.theme);
  let selected = 0;
  let matches = [];
  let matchIndex = 0;
  let frame = 0;
  let renderedTreeScrollTop = 0;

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
    select(0);
    viewport.scrollTop = 0;
    render();
  });
  const copyPath = button(commands, 'copy-path', 'Copy path', () => copy('path'));
  copyPath.title = 'Copy the path of the selected row, for example data.items[2].name';
  const copyValueButton = button(commands, 'copy-value', 'Copy value', () => copy('value'));
  copyValueButton.title = 'Copy the value of the selected row';
  const tools = model || overCap ? registry?.get('tools') ?? [] : [];
  const toolButtons = tools.map(tool => {
    const control = button(commands, tool.action, tool.label,
      () => runAction(() => tool.run(toolContext(selected))), true);
    if (typeof tool.title === 'string') control.title = tool.title;
    return control;
  });
  const themeButton = button(commands, 'theme', '', () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    applyTheme();
    onSettingsChange?.({ theme });
  });
  themeButton.title = 'Switch between system, light and dark theme';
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
  const treeControls = [expandButton, collapseButton, copyPath, copyValueButton, input];

  if (parsed?.error) {
    const { message, line, column } = parsed.error;
    element('div', root, { role: 'error', content: `Invalid JSON at line ${line}, column ${column}. ${message}` });
  } else if (overCap) {
    find.hidden = true;
    for (const control of [rawButton, ...treeControls, counter, previous, next]) control.hidden = true;
    const panel = element('div', root, { className: 'uj-message' });
    const size = (bytes / MIB).toFixed(1);
    const limit = maxTreeBytes(registry);
    element('div', panel, {
      role: 'limit-message',
      content: limit > FREE_MAX_BYTES
        ? `This file is ${size} MB. Unfold JSON Pro opens files up to ${limit / MIB} MB here.`
        : `This file is ${size} MB. Free opens files up to ${FREE_MAX_BYTES / MIB} MB; Unfold JSON Pro opens larger files.`,
    });
    const actions = element('div', panel, { className: 'uj-controls' });
    const offer = registry?.get('proOffer');
    if (offer) {
      const getPro = button(actions, 'get-pro', 'Get Pro', () => runAction(() => offer.buy()));
      getPro.classList.add('uj-primary');
      button(actions, 'enter-key', 'I have a key', () => runAction(() => offer.enterKey()));
    }
    button(actions, 'show-preview', 'Show first 1 MB as text', () => setRaw(true));
  }

  const viewport = element('div', root, { role: 'viewport' });
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'tree');
  viewport.setAttribute('aria-label', 'JSON tree');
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
    for (const control of treeControls) control.disabled = show || !view;
    updateTools();
    previous.disabled = next.disabled = show || !matches.length;
    if (show && rawText === undefined) {
      rawText = overCap ? rawPreview(text) : text;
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
    status.textContent = formatNote;
    try {
      const { text: value, compact } = kind === 'path'
        ? { text: formatPath(pathOf(model, selected)) } : copyValue(model, selected);
      await writeClipboard(root, value);
      status.textContent = compact ? 'Copied value as compact JSON' : `Copied ${kind}`;
    } catch {
      status.textContent = `Could not copy ${kind}`;
    }
  }

  async function runAction(action) {
    status.textContent = formatNote;
    try {
      await action();
    } catch (error) {
      status.textContent = error?.message ?? String(error);
    }
  }

  function download(filename, mimeType, text) {
    const link = doc.createElement('a');
    const url = win.URL.createObjectURL(new win.Blob([text], { type: mimeType }));
    try {
      link.href = url;
      link.download = filename;
      link.hidden = true;
      root.append(link);
      link.click();
    } finally {
      link.remove();
      win.setTimeout(() => win.URL.revokeObjectURL(url), 0);
    }
  }

  function toolContext(id) {
    const type = model.type(id);
    return {
      path: formatPath(pathOf(model, id)),
      json: () => type === 'string' ? JSON.stringify(model.value(id)) : copyValue(model, id).text,
      isArray: type === 'array',
      isObject: type === 'object',
      childCount: model.childCount(id),
      document: doc,
      download,
    };
  }

  function updateTools() {
    if (!toolButtons.length) return;
    const tree = root.dataset.view === 'tree';
    const ctx = tree ? toolContext(selected) : undefined;
    for (const [index, control] of toolButtons.entries()) {
      control.hidden = !tree;
      control.disabled = true;
      if (!tree) continue;
      try {
        control.disabled = tools[index].available(ctx) !== true;
      } catch (error) {
        status.textContent = error?.message ?? String(error);
      }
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
      row.setAttribute('aria-hidden', 'true');
      element('span', row, { className: 'uj-gutter' });
      row.append(close);
      return row;
    }

    row.id = `uj-tree-node-${nodeId}`;
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(depth + 1));
    row.setAttribute('aria-selected', String(nodeId === selected));
    row.dataset.path = formatPath(pathOf(model, nodeId));
    row.classList.toggle('uj-selected', nodeId === selected);
    row.classList.toggle('uj-current-match', nodeId === matches[matchIndex]);
    if (container) {
      const expanded = view.isExpanded(nodeId);
      row.setAttribute('aria-expanded', String(expanded));
      const toggle = element('button', row, { className: 'uj-toggle', content: expanded ? '▾' : '▸' });
      toggle.type = 'button';
      toggle.tabIndex = -1;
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
      const value = model.numberText?.(nodeId) ?? model.value(nodeId);
      const label = element('span', row, { className: `uj-value uj-${type}` });
      if (type !== 'string') label.textContent = String(value);
      else if (value.length > STRING_PREVIEW_LENGTH) {
        const preview = JSON.stringify(value.slice(0, safeBoundary(value, STRING_PREVIEW_LENGTH)));
        label.classList.add('uj-truncated');
        const cut = Math.min(preview.length - 1, STRING_PREVIEW_LENGTH);
        element('span', label, {
          className: 'uj-string-preview', content: preview.slice(0, safeBoundary(preview, cut)),
        });
        label.append(`…" (${value.length} characters)`);
      } else {
        label.textContent = JSON.stringify(value);
      }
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
      renderedTreeScrollTop = viewport.scrollTop;
      updateActiveRow();
    }
  }

  function updateActiveRow() {
    const active = layer.querySelector('.uj-selected');
    if (active) viewport.setAttribute('aria-activedescendant', active.id);
    else viewport.removeAttribute('aria-activedescendant');
  }

  function select(id) {
    const previousRow = layer.querySelector('.uj-selected');
    previousRow?.classList.remove('uj-selected');
    previousRow?.setAttribute('aria-selected', 'false');
    selected = id;
    const nextRow = layer.querySelector(`#uj-tree-node-${id}`);
    nextRow?.classList.add('uj-selected');
    nextRow?.setAttribute('aria-selected', 'true');
    updateActiveRow();
    status.textContent = formatNote;
    updateTools();
  }

  function scrollToNode(id) {
    const { height, scale } = geometry(view.rowCount(), viewport, spacer);
    const top = view.indexOfNode(id) * ROW_HEIGHT;
    const visibleTop = viewport.scrollTop * scale;
    if (top < visibleTop || top + ROW_HEIGHT > visibleTop + height) {
      viewport.scrollTop = Math.max(0, top - Math.floor(height / 2)) / scale;
    }
  }

  function revealMatch() {
    counter.textContent = matches.length ? `${matchIndex + 1} / ${matches.length}` : input.value ? '0 results' : '';
    previous.disabled = next.disabled = !matches.length;
    if (matches.length) {
      const id = matches[matchIndex];
      view.expandTo(id);
      scrollToNode(id);
    }
    render();
  }

  function moveMatch(step) {
    if (!matches.length) return;
    matchIndex = (matchIndex + step + matches.length) % matches.length;
    revealMatch();
  }

  function updateSearch() {
    matches = search(model, input.value);
    matchIndex = 0;
    revealMatch();
  }

  input.addEventListener('input', updateSearch);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      moveMatch(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.value = '';
      updateSearch();
    }
  });

  function openingNode(index, step) {
    const count = view.rowCount();
    for (; index >= 0 && index < count; index += step) {
      const row = view.rowAt(index);
      if (!row.closing) return row.nodeId;
    }
    return selected;
  }

  viewport.addEventListener('keydown', event => {
    let node = selected;
    switch (event.key) {
      case 'ArrowDown':
        node = openingNode(view.indexOfNode(node) + 1, 1);
        break;
      case 'ArrowUp':
        node = openingNode(view.indexOfNode(node) - 1, -1);
        break;
      case 'ArrowRight':
        if (view.isExpanded(node)) node++;
        else view.expand(node);
        break;
      case 'ArrowLeft':
        if (view.isExpanded(node)) view.collapse(node);
        else node = Math.max(0, model.parent(node));
        break;
      case 'Home':
        node = 0;
        break;
      case 'End':
        node = openingNode(view.rowCount() - 1, -1);
        break;
      case 'Enter':
      case ' ':
        view.toggle(node);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (node !== selected) select(node);
    scrollToNode(node);
    render();
  });

  layer.addEventListener('click', event => {
    const row = event.target.closest('.uj-row:not(.uj-closing)');
    if (!row) return;
    const id = Number(row.dataset.nodeId);
    select(id);
    if (event.target.closest('.uj-toggle')) {
      view.toggle(id);
      render();
    }
    viewport.focus({ preventScroll: true });
  });

  function scheduleRender() {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      render();
    });
  }

  viewport.addEventListener('scroll', () => {
    if (viewport.scrollTop !== renderedTreeScrollTop) scheduleRender();
  }, { passive: true });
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
