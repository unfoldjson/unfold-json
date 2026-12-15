const identifier = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;

export function pathOf(model, id) {
  const keys = [];
  for (; id > 0; id = model.parent(id)) keys.push(model.key(id));
  return keys.reverse();
}

export function formatPath(keys) {
  return keys.map((key, index) => {
    if (typeof key === 'number') return `[${key}]`;
    if (identifier.test(key)) return index ? `.${key}` : key;
    return `[${JSON.stringify(key)}]`;
  }).join('');
}

export function copyText(model, id) {
  return copyValue(model, id).text;
}

const MAX_INDENT_CHARS = 4 * 1024 * 1024;

export function copyValue(model, id) {
  const number = model.numberText?.(id);
  if (number !== undefined) return { text: number, compact: false };
  const value = model.value(id);
  if (value !== undefined) return { text: String(value), compact: false };

  const end = model.subtreeEnd(id);
  const baseDepth = model.depth(id);
  let indent = 0;
  for (let node = id + 1; node < end && indent <= MAX_INDENT_CHARS; node++) {
    const spaces = 2 * (model.depth(node) - baseDepth);
    indent += model.childCount(node) ? 2 * spaces : spaces;
  }
  const compact = indent > MAX_INDENT_CHARS;
  const parts = [];
  const stack = [];
  for (let node = id; node < end; node++) {
    const depth = model.depth(node) - baseDepth;
    if (node !== id) {
      const frame = stack.at(-1);
      if (!frame.first) parts.push(',');
      if (!compact) parts.push('\n', '  '.repeat(depth));
      frame.first = false;
      const key = model.key(node);
      if (typeof key === 'string') parts.push(JSON.stringify(key), compact ? ':' : ': ');
    }

    const type = model.type(node);
    if (type === 'object' || type === 'array') {
      const object = type === 'object';
      const close = object ? '}' : ']';
      parts.push(object ? '{' : '[');
      if (model.childCount(node)) stack.push({ node, close, first: true });
      else parts.push(close);
    } else {
      parts.push(model.numberText?.(node) ?? JSON.stringify(model.value(node)));
    }

    while (stack.length && model.subtreeEnd(stack.at(-1).node) === node + 1) {
      const frame = stack.pop();
      if (!compact) parts.push('\n', '  '.repeat(stack.length));
      parts.push(frame.close);
    }
  }
  return { text: parts.join(''), compact };
}
