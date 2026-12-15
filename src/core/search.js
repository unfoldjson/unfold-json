export function search(model, query, { caseSensitive = false } = {}) {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches = text => (caseSensitive ? text : text.toLowerCase()).includes(needle);
  const result = [];
  for (let id = 0; id < model.size; id++) {
    const key = model.key(id);
    if (typeof key === 'string' && matches(key)) {
      result.push(id);
      continue;
    }
    const value = model.numberText?.(id) ?? model.value(id);
    if (value !== undefined && matches(String(value))) {
      result.push(id);
    }
  }
  return result;
}
