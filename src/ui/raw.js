const SEGMENT_LENGTH = 1024;

export function safeBoundary(text, offset) {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
    ? offset - 1 : offset;
}

export function indexRaw(text) {
  let offsets = new Uint32Array(1024);
  let count = 1;
  let cut = safeBoundary(text, SEGMENT_LENGTH);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const newline = code === 10 || code === 13;
    if (!newline && i !== cut) continue;

    if (count === offsets.length) {
      const larger = new Uint32Array(offsets.length * 2);
      larger.set(offsets);
      offsets = larger;
    }
    if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
    const start = newline ? i + 1 : i;
    offsets[count++] = start;
    cut = safeBoundary(text, start + SEGMENT_LENGTH);
  }

  return offsets.subarray(0, count);
}
