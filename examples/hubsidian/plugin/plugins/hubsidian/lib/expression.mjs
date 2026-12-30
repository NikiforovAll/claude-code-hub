// The language of the filters in a base. A text becomes a tree here, and base.mjs runs it: nothing is given to JavaScript to run.
const MAX_LENGTH = 2000;
const MAX_DEPTH = 60;
const TOKEN = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|([\p{L}_$][\p{L}\p{M}\p{N}_$]*)|(\|\||&&|[=!<>]=|[-+*/%!<>()[\].,]))/uy;
const LEVELS = [['||'], ['&&'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
const CONSTANTS = new Map([['true', true], ['false', false], ['null', null]]);
const ESCAPES = { n: '\n', t: '\t', r: '\r' };

// The text of such an error is for the reader.
export class BaseError extends Error {}
export const fail = (text) => {
  throw new BaseError(text);
};

function tokensOf(text) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  const end = text.trimEnd().length;
  while (TOKEN.lastIndex < end) {
    const from = TOKEN.lastIndex;
    const found = TOKEN.exec(text);
    if (!found) fail(`it cannot read “${text.slice(from).trim().slice(0, 40)}”`);
    const [, number, quoted, name, sign] = found;
    const canEnd = tokens.length && (tokens.at(-1).sign === undefined || [')', ']'].includes(tokens.at(-1).sign));
    if (sign === '/' && !canEnd) fail('it does not know regular expressions');
    if (number !== undefined) tokens.push({ value: Number(number) });
    else if (quoted) tokens.push({ value: quoted.slice(1, -1).replace(/\\(.)/gsu, (_, c) => ESCAPES[c] ?? c) });
    else tokens.push(name ? { name } : { sign });
  }
  return tokens;
}

// Gives a tree of {type: 'value', value}, {type: 'list', items}, {type: 'name', name}, {type: 'call', name, args}, {type: 'method', of, name, args},
// {type: 'field', of, name}, {type: 'at', of, key}, {type: 'not' | 'minus', of} and {type: 'both', sign, a, b}.
export function parseExpression(text) {
  if (text.length > MAX_LENGTH) fail(`it is longer than ${MAX_LENGTH} characters`);
  const tokens = tokensOf(text);
  let at = 0;
  let depth = 0;
  const isNext = (sign) => tokens[at]?.sign === sign;
  const take = (sign) => isNext(sign) && !!++at;
  const need = (sign) => take(sign) || fail(`“${sign}” is missing`);

  function listUntil(end) {
    const items = [];
    if (take(end)) return items;
    do items.push(level(0));
    while (take(','));
    need(end);
    return items;
  }
  function primary() {
    const token = tokens[at++];
    if (!token) fail('it is not complete');
    if ('value' in token) return { type: 'value', value: token.value };
    if (token.name) {
      if (CONSTANTS.has(token.name)) return { type: 'value', value: CONSTANTS.get(token.name) };
      return take('(') ? { type: 'call', name: token.name, args: listUntil(')') } : { type: 'name', name: token.name };
    }
    if (token.sign === '[') return { type: 'list', items: listUntil(']') };
    if (token.sign !== '(') fail(`“${token.sign}” is not expected there`);
    const inner = level(0);
    need(')');
    return inner;
  }
  function postfix() {
    let of = primary();
    for (;;) {
      if (take('.')) {
        const { name } = tokens[at++] ?? {};
        if (!name) fail('a name is missing after “.”');
        of = take('(') ? { type: 'method', of, name, args: listUntil(')') } : { type: 'field', of, name };
      } else if (take('[')) {
        of = { type: 'at', of, key: level(0) };
        need(']');
      } else return of;
    }
  }
  function unary() {
    if (++depth > MAX_DEPTH) fail('it has too many levels');
    const type = take('!') ? 'not' : take('-') ? 'minus' : null;
    const node = type ? { type, of: unary() } : postfix();
    depth--;
    return node;
  }
  function level(n) {
    if (n === LEVELS.length) return unary();
    let a = level(n + 1);
    while (LEVELS[n].includes(tokens[at]?.sign)) a = { type: 'both', sign: tokens[at++].sign, a, b: level(n + 1) };
    return a;
  }

  const tree = level(0);
  if (at < tokens.length) fail(`“${tokens[at].sign ?? tokens[at].name ?? tokens[at].value}” is not expected there`);
  return tree;
}
