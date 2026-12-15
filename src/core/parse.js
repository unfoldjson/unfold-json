function lineBreaks(text) {
  return text.matchAll(/\r\n|\r|\n/g);
}

function errorPosition(text, message) {
  const offset = /\bat position (\d+)/.exec(message);
  if (offset) return Math.min(Number(offset[1]), text.length);

  const coordinates = /\(line (\d+) column (\d+)\)/.exec(message);
  if (coordinates) {
    let line = Number(coordinates[1]);
    let start = 0;
    for (const match of lineBreaks(text)) {
      if (line <= 1) break;
      start = match.index + match[0].length;
      line--;
    }
    return Math.min(start + Number(coordinates[2]) - 1, text.length);
  }

  if (/unexpected end/i.test(message)) return text.length;

  // Some V8 errors only quote the unexpected token. Find it outside strings.
  const token = /^Unexpected token '([^']+)'/.exec(message)?.[1];
  if (token) {
    let inString = false;
    for (let i = 0; i < text.length; i++) {
      const character = text[i];
      if (!inString && character === token[0] && text.startsWith(token, i)) return i;
      if (inString && character === '\\') i++;
      else if (character === '"') inString = !inString;
    }
  }
  return 0;
}

export function parseJson(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text.trim()) {
    return { ok: false, error: { message: 'JSON input is empty.', line: 1, column: 1, position: 0 } };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    const message = error.message;
    const position = errorPosition(text, message);
    let line = 1;
    let start = 0;
    for (const match of lineBreaks(text)) {
      const end = match.index + match[0].length;
      if (end > position) break;
      line++;
      start = end;
    }
    return { ok: false, error: { message, position, line, column: position - start + 1 } };
  }
}
