/**
 * The statement guard for stores the hub keeps: a system's statements run on its own file only, so anything that
 * could reach past that file, or take the file's transaction out of the hub's hands, is refused before it runs:
 * - `ATTACH` and `DETACH` (another file), `VACUUM` (`VACUUM INTO` writes a file anywhere; the hub snapshots itself);
 * - `load_extension` anywhere in a statement;
 * - transaction statements (`BEGIN`, `COMMIT`, `END`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`): transactions are leases
 *   (`storeBegin`), so the hub always knows whose transaction is open;
 * - `PRAGMA` outside a short list: reading a table's shape, checking the file, and the few settings a system's
 *   migrations need (foreign keys, `user_version`).
 *
 * One statement at a time: a string holding more than one is refused here (empty statements, a lone `;`, before or
 * after it are read over). Comments, strings and quoted names are read over, so a word inside them is never mistaken
 * for a statement.
 */

/** Pragmas a statement may read (`PRAGMA table_info(notes)`). */
const READ_PRAGMAS = new Set([
  'table_info', 'table_xinfo', 'table_list', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list', 'foreign_key_check',
  'integrity_check', 'quick_check', 'page_count', 'page_size', 'freelist_count', 'user_version', 'foreign_keys', 'defer_foreign_keys',
]);

/** Pragmas a statement may set (`PRAGMA foreign_keys = on`). */
const SET_PRAGMAS = new Set(['foreign_keys', 'defer_foreign_keys', 'user_version', 'recursive_triggers']);

/** The first words a statement may never start with. */
const REFUSED_STARTS = new Map<string, string>([
  ['attach', 'ATTACH reaches another database file'],
  ['detach', 'DETACH is for attached databases, which a store never has'],
  ['vacuum', 'VACUUM is the hub\'s to run (it snapshots the store itself)'],
  ['begin', 'transactions are leases: begin one with storeBegin'],
  ['commit', 'transactions are leases: end one with storeCommit'],
  ['end', 'transactions are leases: end one with storeCommit'],
  ['rollback', 'transactions are leases: end one with storeRollback'],
  ['savepoint', 'savepoints are not taken over the link'],
  ['release', 'savepoints are not taken over the link'],
]);

/** The words of a statement, lowercased, with comments, strings and quoted names left out. */
export function statementWords(text: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text[i] ?? '';
    const next = text[i + 1] ?? '';
    if (char === '-' && next === '-') {
      while (i < text.length && text[i] !== '\n') { i += 1; }
      continue;
    }
    if (char === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (char === '\'' || char === '"' || char === '`' || char === '[') {
      const close = char === '[' ? ']' : char;
      i += 1;
      while (i < text.length) {
        if (text[i] === close) {
          // a doubled quote is the quote itself, inside the string
          if (close !== ']' && text[i + 1] === close) { i += 2; continue; }
          break;
        }
        i += 1;
      }
      i += 1;
      words.push(char === '\'' ? '<string>' : '<name>');
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = i + 1;
      while (end < text.length && /[A-Za-z0-9_$]/.test(text[end] ?? '')) { end += 1; }
      words.push(text.slice(i, end).toLowerCase());
      i = end;
      continue;
    }
    if (!/\s/.test(char)) { words.push(char); }
    i += 1;
  }
  return words;
}

/** Why a pragma statement is refused, or `undefined` when it is on the list. */
function pragmaProblem(words: readonly string[]): string | undefined {
  // `pragma [schema.]name [= value | (value)]`
  let at = 1;
  if (words[at + 1] === '.') { at += 2; }
  const name = words[at] ?? '';
  const sets = words[at + 1] === '=' || (words[at + 1] === '(' && !READ_PRAGMAS.has(name));
  if (sets) { return SET_PRAGMAS.has(name) ? undefined : `PRAGMA ${name} can't be set on a store`; }
  return READ_PRAGMAS.has(name) || SET_PRAGMAS.has(name) ? undefined : `PRAGMA ${name} isn't one a store may run`;
}

/**
 * Why a statement is refused on a store the hub keeps, in plain words, or `undefined` when it may run. Read in
 * `statementWords`, so `select 'attach'` runs and `/* x *\/ attach 'f' as g` doesn't.
 */
export function statementProblem(text: string): string | undefined {
  const all = statementWords(text);
  if (all.includes('load_extension')) { return 'load_extension is never run on a store'; }
  // empty statements (`;`) before it are read over, so `;attach ...` is read as the ATTACH it is
  let lead = 0;
  while (all[lead] === ';') { lead += 1; }
  const words = all.slice(lead);
  // one statement only: a `;` with more after it would run (or hide) a second statement
  const end = words.indexOf(';');
  if (end >= 0 && words.slice(end).some((word) => word !== ';')) { return 'one statement at a time: the text holds more than one'; }
  let first = 0;
  // EXPLAIN [QUERY PLAN] runs nothing, but what it explains is checked like the statement itself
  if (words[first] === 'explain') { first += words[first + 1] === 'query' && words[first + 2] === 'plan' ? 3 : 1; }
  const start = words[first] ?? '';
  if (start === '') { return 'the statement is empty'; }
  const refused = REFUSED_STARTS.get(start);
  if (refused !== undefined) { return refused; }
  if (start === 'pragma') { return pragmaProblem(words.slice(first)); }
  return undefined;
}
