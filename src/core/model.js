const types = ['object', 'array', 'string', 'number', 'boolean', 'null'];
const typeCodes = { object: 0, string: 2, number: 3, boolean: 4 };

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
      const next = new Int32Array(metadata.length * 2);
      next.set(metadata);
      metadata = next;
      const nextCodes = new Uint8Array(codes.length * 2);
      nextCodes.set(codes);
      codes = nextCodes;
    }

    const code = value === null ? 5 : Array.isArray(value) ? 1 : typeCodes[typeof value];
    const objectKeys = code === 0 ? Object.keys(value) : null;
    const count = code === 1 ? value.length : objectKeys?.length ?? 0;
    const offset = id * 4;
    metadata[offset] = parent;
    metadata[offset + 1] = stack.length;
    metadata[offset + 2] = count;
    codes[id] = code;
    keys.push(key);
    values.push(code < 2 ? undefined : value);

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

  const subtreeEnd = id => metadata[id * 4 + 3];
  return {
    size,
    type: id => types[codes[id]],
    key: id => keys[id],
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
    value: id => values[id],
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
