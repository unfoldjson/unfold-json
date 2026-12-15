import { xssiPrefixEnd } from './detect.js';
import { JsonSyntaxError, scanJson } from './json-scanner.js';
import { buildModelFromText } from './model.js';

function describeError(text, { message, position }, bom = 0) {
  let line = 1;
  let start = bom;
  for (let i = bom; i < position; i++) {
    const code = text.charCodeAt(i);
    if (code === 13 && text.charCodeAt(i + 1) === 10) i++;
    else if (code !== 10 && code !== 13) continue;
    if (i >= position) break;
    line++;
    start = i + 1;
  }
  return { message, position: position - bom, line, column: position - start + 1 };
}

export function parseJson(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (nativeError) {
    if (!(nativeError instanceof SyntaxError)) throw nativeError;
    try {
      scanJson(text);
    } catch (error) {
      if (!(error instanceof JsonSyntaxError)) throw error;
      return { ok: false, error: describeError(text, error) };
    }
    throw nativeError;
  }
}

export function parseDocument(text) {
  const bom = Number(text.charCodeAt(0) === 0xfeff);
  const prefixEnd = xssiPrefixEnd(text);
  const start = prefixEnd || bom;
  const prefixNote = prefixEnd ? 'Removed an XSSI prefix.' : '';
  try {
    return { model: buildModelFromText(text, start), note: prefixNote };
  } catch (error) {
    if (!(error instanceof JsonSyntaxError)) throw error;
    const fallback = parseLines(text, start, error);
    if (fallback.model) {
      const note = `JSON Lines · ${fallback.count} records.`;
      return { model: fallback.model, note: prefixNote ? `${prefixNote} ${note}` : note };
    }
    return { error: describeError(text, fallback.error, bom) };
  }
}

function parseLines(text, start, documentError) {
  const records = [];
  const lines = /[^\r\n]+/g;
  lines.lastIndex = start;
  for (let line; (line = lines.exec(text));) {
    const record = line[0];
    if (/^[ \t]*$/.test(record)) continue;
    try {
      scanJson(record);
    } catch (error) {
      if (!(error instanceof JsonSyntaxError)) throw error;
      // Once a complete first record establishes the line format, report
      // the malformed record rather than the beginning of the second line.
      if (records.length && line.index >= documentError.position) {
        return { error: new JsonSyntaxError(error.message, line.index + error.position) };
      }
      return { error: documentError };
    }
    records.push(record);
  }
  if (records.length < 2) return { error: documentError };
  return { model: buildModelFromText('[' + records.join(',') + ']'), count: records.length };
}
