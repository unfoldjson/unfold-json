const mediaType = contentType => contentType.split(';', 1)[0].trim().toLowerCase();
const lineTypes = new Set([
  'application/x-ndjson', 'application/ndjson', 'application/jsonl',
  'application/x-jsonlines', 'application/jsonlines',
]);

export function xssiPrefixEnd(text) {
  const prefix = /^\uFEFF?[ \t\r\n]*(?:\)\]\}',?\n|while\(1\);|for\(;;\);)/.exec(text);
  return prefix ? prefix[0].length : 0;
}

export function isJsonContentType(contentType) {
  const type = mediaType(contentType);
  return type === 'application/json' || type === 'text/json' || lineTypes.has(type)
    || /^[^/\s]+\/[^/\s]+\+json$/.test(type);
}

export function looksLikeJsonDocument({ contentType, bodyText, singleTextBody }) {
  const type = mediaType(contentType);
  if (isJsonContentType(type)) return bodyText.trimStart().length > 0;
  if ((type && type !== 'text/plain') || !singleTextBody) return false;
  const text = bodyText.slice(xssiPrefixEnd(bodyText)).trimStart();
  return text[0] === '{' || text[0] === '[';
}
