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
  const value = model.value(id);
  if (value !== undefined) return String(value);

  const parts = [];
  const end = model.subtreeEnd(id);
  const baseDepth = model.depth(id);
  const stack = [];
  for (let node = id; node < end; node++) {
    const depth = model.depth(node) - baseDepth;
    if (node !== id) {
      const frame = stack.at(-1);
      parts.push(frame.first ? '\n' : ',\n', '  '.repeat(depth));
      frame.first = false;
      const key = model.key(node);
      if (typeof key === 'string') parts.push(JSON.stringify(key), ': ');
    }

    const type = model.type(node);
    if (type === 'object' || type === 'array') {
      const object = type === 'object';
      const close = object ? '}' : ']';
      parts.push(object ? '{' : '[');
      if (model.childCount(node)) stack.push({ node, close, first: true });
      else parts.push(close);
    } else {
      parts.push(JSON.stringify(model.value(node)));
    }

    while (stack.length && model.subtreeEnd(stack.at(-1).node) === node + 1) {
      const frame = stack.pop();
      parts.push('\n', '  '.repeat(stack.length), frame.close);
    }
  }
  return parts.join('');
}
