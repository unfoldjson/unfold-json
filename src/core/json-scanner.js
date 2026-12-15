export const OBJECT = 0;
export const ARRAY = 1;
export const STRING = 2;
export const NUMBER = 3;
export const BOOLEAN = 4;
export const NULL = 5;

export function isJsonWhitespace(code) {
  return code === 32 || code === 10 || code === 13 || code === 9;
}

const digit = code => code >= 48 && code <= 57;
const hex = code => digit(code) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);

export class JsonSyntaxError extends SyntaxError {
  constructor(message, position) {
    super(message);
    this.position = position;
  }
}

// Walk the grammar with a stack of closing delimiters. The optional callbacks
// receive source spans in preorder. A complemented string start marks escapes.
export function scanJson(text, addNode, closeContainer, startOffset = 0) {
  const { length } = text;
  const stack = [];
  // Short keys stay in the character loop. The regex skips long plain runs.
  const plainStringRun = /[^\x00-\x1f"\\]*/y;
  let i = startOffset;
  let close = 0;
  let afterComma = false;

  function fail(message) {
    if (i === length) message = 'Unexpected end of input. The JSON is incomplete.';
    else if (text[i] === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      message = 'JSON does not allow comments.';
    }
    throw new JsonSyntaxError(message, i);
  }

  function skipWhitespace() {
    while (isJsonWhitespace(text.charCodeAt(i))) i++;
  }

  function readString() {
    const start = i++;
    let escaped = false;
    let scanAt = i + 16;
    while (i < length) {
      if (i === scanAt) {
        plainStringRun.lastIndex = i;
        plainStringRun.test(text);
        i = plainStringRun.lastIndex;
        if (i === length) break;
      }
      const code = text.charCodeAt(i);
      if (code === 34) {
        i++;
        return escaped ? ~start : start;
      }
      if (code < 32) throw new JsonSyntaxError('Control characters inside strings must be escaped.', i);
      if (code === 92) {
        escaped = true;
        const escape = text[++i];
        if (escape === 'u') {
          for (let count = 0; count < 4; count++) {
            if (!hex(text.charCodeAt(++i))) {
              throw new JsonSyntaxError(i === length
                ? 'Unexpected end of input in a Unicode escape.'
                : 'A Unicode escape needs four hexadecimal digits.', i);
            }
          }
        } else if (i === length || !'"\\/bfnrt'.includes(escape)) {
          throw new JsonSyntaxError(i === length
            ? 'Unexpected end of input in a string escape.' : 'Invalid escape inside a JSON string.', i);
        }
        scanAt = i + 17;
      }
      i++;
    }
    fail();
  }

  function readNumber() {
    if (text.charCodeAt(i) === 45) {
      i++;
      if (!digit(text.charCodeAt(i))) fail('A JSON number needs a digit after the minus sign.');
    }
    if (text.charCodeAt(i) === 48) {
      i++;
      if (digit(text.charCodeAt(i))) fail('Leading zeroes are not allowed in JSON numbers.');
    } else {
      do { i++; } while (digit(text.charCodeAt(i)));
    }
    if (text.charCodeAt(i) === 46) {
      i++;
      if (!digit(text.charCodeAt(i))) fail('A decimal point must be followed by a digit.');
      do { i++; } while (digit(text.charCodeAt(i)));
    }
    const exponent = text.charCodeAt(i);
    if (exponent === 69 || exponent === 101) {
      i++;
      const sign = text.charCodeAt(i);
      if (sign === 43 || sign === 45) i++;
      if (!digit(text.charCodeAt(i))) fail('An exponent must contain a digit.');
      do { i++; } while (digit(text.charCodeAt(i)));
    }
  }

  skipWhitespace();
  if (i === length) throw new JsonSyntaxError('JSON input is empty.', i);
  while (true) {
    const code = text.charCodeAt(i);
    if (afterComma && code === close) fail('Remove the trailing comma before the closing delimiter.');
    if (!close || afterComma || code !== close) {
      let key = -1;
      let keyEnd = 0;
      if (close === 125) {
        if (code !== 34) fail('Put double quotes around the object key.');
        key = readString();
        keyEnd = i;
        skipWhitespace();
        if (text.charCodeAt(i) !== 58) fail('Expected a colon after the object key.');
        i++;
        skipWhitespace();
      }

      let start = i;
      const token = text.charCodeAt(i);
      let type;
      if (token === 123 || token === 91) {
        addNode?.(token === 123 ? OBJECT : ARRAY, key, keyEnd, start, i + 1);
        stack.push(close);
        close = token === 123 ? 125 : 93;
        afterComma = false;
        i++;
        skipWhitespace();
        continue;
      }
      if (token === 34) {
        type = STRING;
        start = readString();
      } else if (token === 45 || digit(token)) {
        type = NUMBER;
        readNumber();
      } else {
        const literal = token === 116 ? 'true' : token === 102 ? 'false' : token === 110 ? 'null' : '';
        if (!literal) {
          if (token === 39) fail('Use double quotes for JSON strings.');
          if (token === 78 || token === 73 || token === 117) {
            fail('NaN, Infinity, and undefined are not JSON values.');
          }
          fail('Expected a JSON value.');
        }
        for (let index = 0; index < literal.length; index++, i++) {
          if (text[i] !== literal[index]) fail(`Expected the JSON literal ${literal}.`);
        }
        type = token === 110 ? NULL : BOOLEAN;
      }
      addNode?.(type, key, keyEnd, start, i);
      skipWhitespace();
    }

    while (close && text.charCodeAt(i) === close) {
      closeContainer?.();
      close = stack.pop();
      i++;
      skipWhitespace();
    }
    if (!close) {
      if (i !== length) fail('Extra text after the JSON value.');
      return;
    }
    if (text.charCodeAt(i) !== 44) {
      fail(close === 125 ? 'Expected a comma or a closing brace.' : 'Expected a comma or a closing bracket.');
    }
    afterComma = true;
    i++;
    skipWhitespace();
  }
}
