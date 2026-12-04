/**
 * A migration's checksum: what says, on every later start, that the migration that ran is still the one shipped. It
 * is a hash of the migration's code, read so that only a change to what it does changes it:
 * - whitespace and comments are left out, and so are semicolons and trailing commas (a formatter's choices);
 * - strings and template text count by their value, whatever quotes wrote them, and regular expressions by their text;
 * - numbers count by their value (`1_024` is `1024`);
 * - names count only after a dot (`db.schema.createTable`): a bundler renames free variables (`sql` → `sql$1`) as it
 *   joins modules, so a free name stands for "a name" and never changes the sum.
 *
 * So the same migration has the same checksum run from source, from a bundle, or rebuilt by a newer bundler, and a
 * changed statement, column, type or value changes it. A constant the migration reads from outside its body is not
 * part of it: keep what a migration does inside it.
 */
import { createHash } from 'node:crypto';

/** One token of a migration's code, as it counts toward the checksum. */
type Token = string;

/** Characters that may start or continue a name. */
const NAME_START = /[A-Za-z_$À-￿]/;
const NAME_PART = /[A-Za-z0-9_$À-￿]/;

/** Read a quoted string from `start` (at the quote); returns its value and where it ends. */
function readQuoted(code: string, start: number): { value: string; end: number } {
  const quote = code[start];
  let value = '';
  let i = start + 1;
  while (i < code.length && code[i] !== quote) {
    if (code[i] === '\\' && i + 1 < code.length) {
      value += code[i + 1] ?? '';
      i += 2;
      continue;
    }
    value += code[i] ?? '';
    i += 1;
  }
  return { value, end: i + 1 };
}

/**
 * Whether a `/` here starts a regular expression rather than dividing: it does unless the token before it ends a
 * value (a name, a number, a string, a closing bracket).
 */
function startsRegex(previous: Token | undefined): boolean {
  if (previous === undefined) { return true; }
  if (previous === 'name' || previous === ')' || previous === ']' || previous === '}') { return false; }
  return !/^(?:p:|n:|s:)/.test(previous);
}

/** Read a regular expression literal from `start` (at its `/`), with its flags; returns its text and where it ends. */
function readRegex(code: string, start: number): { value: string; end: number } {
  let i = start + 1;
  let inClass = false;
  while (i < code.length) {
    const c = code[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '[') { inClass = true; } else if (c === ']') { inClass = false; } else if (c === '/' && !inClass) { break; } else if (c === '\n') { break; }
    i += 1;
  }
  i += 1;
  while (i < code.length && /[a-z]/.test(code[i] ?? '')) { i += 1; }
  return { value: code.slice(start, i), end: i };
}

/** The tokens of `code` that count: see the module comment. */
export function checksumTokens(code: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < code.length) {
    const char = code[i] ?? '';
    const next = code[i + 1] ?? '';
    if (/\s/.test(char)) { i += 1; continue; }
    if (char === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') { i += 1; }
      continue;
    }
    if (char === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end < 0 ? code.length : end + 2;
      continue;
    }
    if (char === '/' && startsRegex(tokens[tokens.length - 1])) {
      // a regular expression counts by its text, so a quote inside it never starts a string
      const { value, end } = readRegex(code, i);
      tokens.push(`r:${value}`);
      i = end;
      continue;
    }
    if (char === '"' || char === "'") {
      const { value, end } = readQuoted(code, i);
      tokens.push(`s:${JSON.stringify(value)}`);
      i = end;
      continue;
    }
    if (char === '`') {
      // template text counts by its text; `${` and `}` count as themselves, the expressions inside as code
      let text = '';
      i += 1;
      let depth = 0;
      while (i < code.length) {
        const c = code[i] ?? '';
        if (depth === 0 && c === '`') { i += 1; break; }
        if (depth === 0 && c === '\\') { text += code[i + 1] ?? ''; i += 2; continue; }
        if (depth === 0 && c === '$' && code[i + 1] === '{') {
          tokens.push(`s:${JSON.stringify(text)}`, '${');
          text = '';
          depth = 1;
          i += 2;
          const start = i;
          while (i < code.length && depth > 0) {
            if (code[i] === '{') { depth += 1; }
            if (code[i] === '}') { depth -= 1; }
            if (depth > 0) { i += 1; }
          }
          tokens.push(...checksumTokens(code.slice(start, i)), '}');
          i += 1;
          continue;
        }
        text += c;
        i += 1;
      }
      tokens.push(`s:${JSON.stringify(text)}`);
      continue;
    }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(next))) {
      let end = i;
      while (end < code.length && /[0-9A-Za-z_.]/.test(code[end] ?? '')) { end += 1; }
      const literal = code.slice(i, end).replace(/_/g, '');
      const value = Number(literal.replace(/n$/, ''));
      tokens.push(`n:${Number.isNaN(value) ? literal : String(value)}`);
      i = end;
      continue;
    }
    if (NAME_START.test(char)) {
      let end = i + 1;
      while (end < code.length && NAME_PART.test(code[end] ?? '')) { end += 1; }
      const name = code.slice(i, end);
      const previous = tokens[tokens.length - 1];
      tokens.push(previous === '.' || previous === '?.' ? `p:${name}` : 'name');
      i = end;
      continue;
    }
    if (char === '?' && next === '.') { tokens.push('?.'); i += 2; continue; }
    if (char === ';') { i += 1; continue; }
    if (char === ',') {
      // a trailing comma (before a closing bracket) is a formatter's choice
      let j = i + 1;
      while (j < code.length && /\s/.test(code[j] ?? '')) { j += 1; }
      if (!/[)\]}]/.test(code[j] ?? '')) { tokens.push(','); }
      i += 1;
      continue;
    }
    tokens.push(char);
    i += 1;
  }
  return tokens;
}

/** A migration's checksum: sha-256 (hex) of the tokens of its code that count. */
export function migrationChecksum(up: { toString(): string }): string {
  return createHash('sha256').update(checksumTokens(up.toString()).join(' ')).digest('hex');
}
