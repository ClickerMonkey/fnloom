/**
 * Reading and changing a page's elements by CSS selector, on the source text itself: the page is parsed with
 * htmlparser2 keeping where each element starts and ends, css-select finds the elements, and each change replaces only
 * that element's slice of the text (its whole markup, what is inside it, a spot before or after it, or its open tag),
 * so every other byte of the file stays as it was. A selector that matches nothing, or several elements without
 * `all`, changes nothing and says how many it matched.
 */
import { selectAll } from 'css-select';
import type { Document, Element } from 'domhandler';
import { parseDocument } from 'htmlparser2';

/** Elements that have no inside and no close tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** The page parsed with each element's start and end. */
function parseIndexed(source: string): Document {
  return parseDocument(source, { withStartIndices: true, withEndIndices: true, lowerCaseAttributeNames: true });
}

/** The elements a selector matches, or why it can't be used. */
function select(source: string, selector: string): { ok: true; matches: Element[] } | { ok: false; problem: string } {
  try {
    return { ok: true, matches: selectAll<Document | Element, Element>(selector, parseIndexed(source)) };
  } catch (error) {
    return { ok: false, problem: `"${selector}" is not a CSS selector this reads (${error instanceof Error ? error.message : String(error)}): use tags, #ids, .classes, [attributes], descendants (main p) and children (ul > li).` };
  }
}

/** The 1-based line of an offset. */
function lineAt(source: string, offset: number): number {
  return source.slice(0, offset).split('\n').length;
}

/** Where an element's text is: its start and end (exclusive), the end of its open tag, and the start of its close tag. */
interface Span {
  readonly start: number;
  readonly end: number;
  readonly openEnd: number;
  readonly closeStart: number;
}

/** The end of an open tag that starts at `start` (just past its `>`), quotes respected. */
function openTagEnd(source: string, start: number): number {
  let quote = '';
  for (let at = start + 1; at < source.length; at += 1) {
    const char = source[at];
    if (quote !== '') {
      if (char === quote) { quote = ''; }
    } else if (char === '"' || char === '\'') {
      quote = char;
    } else if (char === '>') {
      return at + 1;
    }
  }
  return source.length;
}

/** An element's span in the source. */
function spanOf(source: string, element: Element): Span {
  const start = element.startIndex ?? 0;
  const given = (element.endIndex ?? source.length - 1) + 1;
  const openEnd = Math.min(openTagEnd(source, start), given);
  const close = new RegExp(`</${element.name}\\s*>$`, 'i').exec(source.slice(openEnd, given));
  if (close !== null) { return { start, end: given, openEnd, closeStart: openEnd + close.index }; }
  // closed by the parser, not by a tag (<li>a<li>b): its end is its last child's, not the tag that closed it
  const last = element.children.at(-1)?.endIndex;
  const end = VOID.has(element.name) || last === undefined || last === null ? openEnd : last + 1;
  return { start, end, openEnd, closeStart: end };
}

/** What `readElements` gives. */
export type ReadElements = { ok: true; total: number; matches: Array<{ line: number; html: string }> } | { ok: false; problem: string };

/** The elements a selector matches, as their exact markup with their lines, at most `limit`. */
export function readElements(source: string, selector: string, limit = 10): ReadElements {
  const found = select(source, selector);
  if (!found.ok) { return found; }
  return {
    ok: true, total: found.matches.length,
    matches: found.matches.slice(0, limit).map((element) => {
      const span = spanOf(source, element);
      return { line: lineAt(source, span.start), html: source.slice(span.start, span.end) };
    }),
  };
}

/** The changes an element edit makes. */
export const ELEMENT_ACTIONS = ['replace', 'inner', 'append', 'prepend', 'before', 'after', 'remove', 'set-attr', 'remove-attr'] as const;
export type ElementAction = (typeof ELEMENT_ACTIONS)[number];

/** One element edit. */
export interface ElementEdit {
  readonly action: ElementAction;
  /** The markup that goes in (replace, inner, append, prepend, before, after). */
  readonly html?: string | undefined;
  /** The attribute (set-attr, remove-attr). */
  readonly name?: string | undefined;
  /** The attribute's new value (set-attr). */
  readonly value?: string | undefined;
  /** Change every element the selector matches, not just one. */
  readonly all?: boolean | undefined;
}

/** What `editElements` gives. */
export type EditedElements = { ok: true; source: string; changed: number } | { ok: false; problem: string };

/** An attribute value escaped for a double-quoted attribute. */
export function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The open tag with one attribute set (or added) or taken out. */
function retag(open: string, name: string, value: string | undefined): string {
  const attribute = new RegExp(`(\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'=<>\`]+))?(?=[\\s/>])`, 'i');
  const exists = attribute.exec(open);
  if (value === undefined) { return exists === null ? open : open.slice(0, exists.index) + open.slice(exists.index + exists[0].length); }
  const written = `${name}="${escapeAttr(value)}"`;
  if (exists !== null) { return `${open.slice(0, exists.index)}${exists[1] ?? ' '}${written}${open.slice(exists.index + exists[0].length)}`; }
  const close = /\s*\/?>$/.exec(open);
  const at = close === null ? open.length : close.index;
  return `${open.slice(0, at)} ${written}${open.slice(at)}`;
}

/** The text change one element edit makes: the slice it replaces and what goes there, or why it can't. */
function changeOf(source: string, element: Element, edit: ElementEdit): { from: number; to: number; text: string } | string {
  const span = spanOf(source, element);
  const html = edit.html ?? '';
  const inside = !VOID.has(element.name) && span.closeStart >= span.openEnd;
  switch (edit.action) {
    case 'replace': return { from: span.start, to: span.end, text: html };
    case 'remove': return { from: span.start, to: span.end, text: '' };
    case 'before': return { from: span.start, to: span.start, text: html };
    case 'after': return { from: span.end, to: span.end, text: html };
    case 'inner': return inside ? { from: span.openEnd, to: span.closeStart, text: html } : `<${element.name}> has no inside to change: use replace.`;
    case 'append': return inside ? { from: span.closeStart, to: span.closeStart, text: html } : `<${element.name}> has no inside to append to: use after.`;
    case 'prepend': return inside ? { from: span.openEnd, to: span.openEnd, text: html } : `<${element.name}> has no inside to prepend to: use before.`;
    case 'set-attr': case 'remove-attr': {
      const name = edit.name?.trim() ?? '';
      if (!/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(name)) { return `${edit.action} needs \`name\`, an attribute name (like class or data-state).`; }
      if (edit.action === 'set-attr' && edit.value === undefined) { return 'set-attr needs `value`, the attribute\'s new value.'; }
      return { from: span.start, to: span.openEnd, text: retag(source.slice(span.start, span.openEnd), name, edit.action === 'set-attr' ? edit.value : undefined) };
    }
  }
}

/** Change the elements a selector matches, on the source text. */
export function editElements(source: string, selector: string, edit: ElementEdit): EditedElements {
  const found = select(source, selector);
  if (!found.ok) { return found; }
  const count = found.matches.length;
  if (count === 0) { return { ok: false, problem: `"${selector}" matches no element: read the page's outline (ids, headings, landmarks) and use a selector that is there.` }; }
  if (count > 1 && edit.all !== true) { return { ok: false, problem: `"${selector}" matches ${String(count)} elements: make it match one (an #id, or :nth-of-type), or pass all: true to change every one.` }; }
  const changes: Array<{ from: number; to: number; text: string }> = [];
  for (const element of found.matches) {
    const change = changeOf(source, element, edit);
    if (typeof change === 'string') { return { ok: false, problem: change }; }
    changes.push(change);
  }
  // in order; a change inside one already kept (an element inside a replaced one) goes with it
  changes.sort((a, b) => a.from - b.from || b.to - a.to);
  const kept: Array<{ from: number; to: number; text: string }> = [];
  for (const change of changes) {
    const last = kept.at(-1);
    if (last === undefined || change.from >= last.to) { kept.push(change); }
  }
  let text = source;
  for (const change of kept.reverse()) { text = text.slice(0, change.from) + change.text + text.slice(change.to); }
  return { ok: true, source: text, changed: kept.length };
}
