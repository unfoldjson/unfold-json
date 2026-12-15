const mediaType = contentType => contentType.split(';', 1)[0].trim().toLowerCase();

export function isJsonContentType(contentType) {
  const type = mediaType(contentType);
  return type === 'application/json' || type === 'text/json' || /^[^/\s]+\/[^/\s]+\+json$/.test(type);
}

export function looksLikeJsonDocument({ contentType, bodyText, singleTextBody }) {
  const type = mediaType(contentType);
  const text = bodyText.trimStart();
  if (isJsonContentType(type)) return text.length > 0;
  return (!type || type === 'text/plain') && singleTextBody && (text[0] === '{' || text[0] === '[');
}
