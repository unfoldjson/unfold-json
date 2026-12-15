import { ARRAY, BOOLEAN, NULL, NUMBER, OBJECT, STRING, scanJson } from './json-scanner.js';

const types = ['object', 'array', 'string', 'number', 'boolean', 'null'];
const typeCodes = { object: OBJECT, string: STRING, number: NUMBER, boolean: BOOLEAN };

export function buildModel(value) {
  let metadata = new Int32Array(4096);
  let codes = new Uint8Array(metadata.length / 4);
  const keys = [];
  const values = [];
  let size = 0;

  // Each record stores the parent, depth, immediate child count and subtree end.
  // Traversal keeps a stack only for the current ancestor chain.
  const stack = [];
  let key = null;
  let parent = -1;
  while (true) {
    const id = size++;
    if (id === codes.length) {
      metadata = grow(metadata);
      codes = grow(codes);
    }

    const code = value === null ? NULL : Array.isArray(value) ? ARRAY : typeCodes[typeof value];
    const objectKeys = code === OBJECT ? Object.keys(value) : null;
    const count = code === ARRAY ? value.length : objectKeys?.length ?? 0;
    const offset = id * 4;
    metadata[offset] = parent;
    metadata[offset + 1] = stack.length;
    metadata[offset + 2] = count;
    codes[id] = code;
    keys.push(key);
    values.push(code < STRING ? undefined : value);

    if (count) {
      stack.push({ id, value, objectKeys, count, next: 0 });
    } else {
      metadata[offset + 3] = size;
    }

    while (stack.length && stack.at(-1).next === stack.at(-1).count) {
      metadata[stack.pop().id * 4 + 3] = size;
    }
    if (!stack.length) break;

    const frame = stack.at(-1);
    const index = frame.next++;
    parent = frame.id;
    key = frame.objectKeys ? frame.objectKeys[index] : index;
    value = frame.value[key];
  }

  return makeModel(size, metadata, codes, id => keys[id], id => values[id]);
}

export function buildModelFromText(text, startOffset = Number(text.charCodeAt(0) === 0xfeff)) {
  let metadata = new Int32Array(4096);
  let codes = new Uint8Array(metadata.length / 4);
  // String and number values and object member names reference the input.
  // Array indices share the key start slot and have no end offset.
  let spans = new Int32Array(codes.length * 2);
  let keySpans = new Int32Array(codes.length * 2);
  const decodedKeys = new Map();
  const decodedStrings = new Map();
  let size = 0;
  let parent = -1;
  let depth = 0;

  function addNode(code, keyStart, keyEnd, start, end) {
    const id = size++;
    if (id === codes.length) {
      metadata = grow(metadata);
      codes = grow(codes);
      spans = grow(spans);
      keySpans = grow(keySpans);
    }

    const offset = id * 4;
    metadata[offset] = parent;
    metadata[offset + 1] = depth;
    codes[id] = code;
    if (parent >= 0) {
      const index = metadata[parent * 4 + 2]++;
      keySpans[id * 2] = codes[parent] === ARRAY ? index : keyStart;
      keySpans[id * 2 + 1] = keyEnd;
    }

    if (code < STRING) {
      parent = id;
      depth++;
    } else {
      metadata[offset + 3] = size;
      spans[id * 2] = start;
      spans[id * 2 + 1] = end;
    }
  }

  function closeContainer() {
    const offset = parent * 4;
    metadata[offset + 3] = size;
    parent = metadata[offset];
    depth--;
  }

  function decodeString(start, end) {
    return start < 0 ? JSON.parse(text.slice(~start, end)) : text.slice(start + 1, end - 1);
  }

  function numberText(id) {
    if (codes[id] === NUMBER) return text.slice(spans[id * 2], spans[id * 2 + 1]);
  }

  function key(id) {
    if (id === 0) return null;
    const start = keySpans[id * 2];
    const end = keySpans[id * 2 + 1];
    if (!end) return start; // Array index
    if (start >= 0) return text.slice(start + 1, end - 1);
    if (!decodedKeys.has(id)) decodedKeys.set(id, decodeString(start, end));
    return decodedKeys.get(id);
  }

  function value(id) {
    const code = codes[id];
    const start = spans[id * 2];
    if (code === STRING) {
      if (start >= 0) return text.slice(start + 1, spans[id * 2 + 1] - 1);
      if (!decodedStrings.has(id)) decodedStrings.set(id, decodeString(start, spans[id * 2 + 1]));
      return decodedStrings.get(id);
    }
    if (code === NUMBER) return Number(numberText(id));
    if (code === BOOLEAN) return text.charCodeAt(start) === 116;
    if (code === NULL) return null;
  }

  scanJson(text, addNode, closeContainer, startOffset);
  const model = makeModel(size, metadata, codes, key, value);
  model.numberText = numberText;
  return model;
}

function grow(table) {
  const larger = new table.constructor(table.length * 2);
  larger.set(table);
  return larger;
}

function makeModel(size, metadata, codes, key, value) {
  const subtreeEnd = id => metadata[id * 4 + 3];
  return {
    size,
    type: id => types[codes[id]],
    key,
    parent: id => metadata[id * 4],
    depth: id => metadata[id * 4 + 1],
    childCount: id => metadata[id * 4 + 2],
    children(id) {
      const result = [];
      if (metadata[id * 4 + 2]) {
        const end = subtreeEnd(id);
        for (let child = id + 1; child < end; child = subtreeEnd(child)) result.push(child);
      }
      return result;
    },
    value,
    subtreeEnd,
  };
}

export function createView(model, { expandDepth = Infinity } = {}) {
  const expanded = new Uint8Array(model.size);
  const rows = new Int32Array(model.size * 2);
  const indices = new Int32Array(model.size);
  const ancestors = new Int32Array(model.size);
  let count = 0;
  let dirty = true;

  for (let id = 0; id < model.size; id++) {
    expanded[id] = Number(model.childCount(id) > 0 && model.depth(id) < expandDepth);
  }

  function rebuild() {
    if (!dirty) return;
    dirty = false;
    count = 0;
    let depth = 0;
    indices.fill(-1);

    for (let id = 0; id < model.size;) {
      indices[id] = count;
      rows[count++] = id;
      if (expanded[id] && model.childCount(id)) {
        ancestors[depth++] = id++;
      } else {
        id = model.subtreeEnd(id);
      }
      while (depth && id === model.subtreeEnd(ancestors[depth - 1])) {
        rows[count++] = ~ancestors[--depth];
      }
    }
  }

  function set(id, state) {
    if (model.childCount(id) && expanded[id] !== state) {
      expanded[id] = state;
      dirty = true;
    }
  }

  return {
    rowCount() { rebuild(); return count; },
    rowAt(i) {
      rebuild();
      const closing = rows[i] < 0;
      const nodeId = closing ? ~rows[i] : rows[i];
      return { nodeId, depth: model.depth(nodeId), closing };
    },
    isExpanded: id => Boolean(expanded[id] && model.childCount(id)),
    toggle: id => set(id, Number(!expanded[id])),
    expand: id => set(id, 1),
    collapse: id => set(id, 0),
    expandAll() { expanded.fill(1); dirty = true; },
    collapseAll() { expanded.fill(0); dirty = true; },
    expandTo(id) {
      for (let parent = model.parent(id); parent >= 0; parent = model.parent(parent)) set(parent, 1);
    },
    indexOfNode(id) { rebuild(); return indices[id]; },
  };
}
