/**
 * The document ops, on the source text: read, replace, insert after, move and outline by section key. Each op
 * returns the new source or a problem in words for the caller (an unknown key lists the keys there are). Keys come
 * from structure, so a key a model read from the outline still names the same section after edits elsewhere.
 */
import { nodesIn, parseDoc, plainText, ROOT_SECTION, wordCount, type DocSection, type ParsedDoc } from './parse.ts';

/** An op's outcome: the new source, or why it can't be done. */
export type OpResult = { readonly ok: true; readonly source: string } | { readonly ok: false; readonly problem: string };

/** One line of the outline. */
export interface OutlineEntry {
  readonly key: string;
  readonly level: number;
  readonly heading: string;
  readonly words: number;
  /** The diagrams and widgets in its own text. */
  readonly embeds: number;
}

/** Where "start" and "end" insert. */
export const START = 'start';
export const END = 'end';

/** The keys there are, for a problem's words (the first 30). */
function keysLine(doc: ParsedDoc): string {
  const keys = doc.sections.map((section) => section.key);
  if (keys.length === 0) { return 'This document has no headings: use start, end or (root).'; }
  const shown = keys.slice(0, 30).map((key) => `"${key}"`).join(', ');
  return `Its sections are ${shown}${keys.length > 30 ? ` and ${String(keys.length - 30)} more (see artifacts/doc_outline)` : ''}.`;
}

/** A section by key, or the problem naming the keys there are. */
function findSection(doc: ParsedDoc, key: string): DocSection | string {
  const wanted = key.trim();
  const found = doc.sections.find((section) => section.key === wanted)
    // a key given without its path still finds a heading when only one has that title
    ?? (() => {
      const byTitle = doc.sections.filter((section) => section.heading === wanted);
      return byTitle.length === 1 ? byTitle[0] : undefined;
    })();
  return found ?? `There is no section "${key}". ${keysLine(doc)}`;
}

/** Text with exactly one blank line before what follows. */
function block(text: string): string {
  const trimmed = text.replace(/^\n+/, '').replace(/\s+$/, '');
  return trimmed === '' ? '' : `${trimmed}\n\n`;
}

/** Join a head and a tail so that one blank line separates them. */
function joinAt(head: string, middle: string, tail: string): string {
  const before = head.replace(/\s+$/, '');
  const after = tail.trim();
  const parts = [before, middle.replace(/\s+$/, ''), after].filter((part) => part !== '');
  return `${parts.join('\n\n')}\n`;
}

/** The document's outline: every heading with its key, level and size. */
export function outline(source: string): { title: string | undefined; words: number; sections: OutlineEntry[]; preamble: number } {
  const doc = parseDoc(source);
  const sections = doc.sections.map((section): OutlineEntry => {
    const own = nodesIn(doc, section.headingEnd, section.ownEnd);
    return {
      key: section.key, level: section.level, heading: section.heading,
      words: own.reduce((sum, node) => sum + wordCount(plainText(node)), 0),
      embeds: own.filter((node) => node.type === 'code' && (node.lang === 'mermaid' || node.lang === 'widget')).length,
    };
  });
  const firstHeading = doc.sections[0]?.start ?? source.length;
  const preamble = nodesIn(doc, doc.bodyStart, firstHeading).reduce((sum, node) => sum + wordCount(plainText(node)), 0);
  const words = doc.tree.children.reduce((sum, node) => sum + wordCount(plainText(node)), 0);
  const firstH1 = doc.sections.find((section) => section.level === 1)?.heading;
  return { title: doc.front.title ?? firstH1, words, sections, preamble };
}

/** One section's Markdown, with its sub-sections or not. */
export function readSection(source: string, key: string, children: boolean): { ok: true; markdown: string } | { ok: false; problem: string } {
  const doc = parseDoc(source);
  if (key.trim() === ROOT_SECTION) {
    return { ok: true, markdown: source.slice(doc.bodyStart, doc.sections[0]?.start ?? source.length).trim() };
  }
  const found = findSection(doc, key);
  if (typeof found === 'string') { return { ok: false, problem: found }; }
  return { ok: true, markdown: source.slice(found.start, children ? found.end : found.ownEnd).trim() };
}

/** Replace a section (with its sub-sections): its body under the same heading, or the whole of it. */
export function replaceSection(source: string, key: string, markdown: string, keepHeading: boolean): OpResult {
  const doc = parseDoc(source);
  if (key.trim() === ROOT_SECTION) {
    const end = doc.sections[0]?.start ?? source.length;
    return { ok: true, source: joinAt(source.slice(0, doc.bodyStart), markdown, source.slice(end)) };
  }
  const found = findSection(doc, key);
  if (typeof found === 'string') { return { ok: false, problem: found }; }
  const heading = keepHeading ? source.slice(found.start, found.headingEnd) : '';
  const middle = keepHeading ? `${heading}\n\n${block(markdown)}` : block(markdown);
  return { ok: true, source: joinAt(source.slice(0, found.start), middle, source.slice(found.end)) };
}

/** Where `after` points: an offset to insert at. */
function insertPoint(doc: ParsedDoc, after: string): number | string {
  const where = after.trim();
  if (where === START) { return doc.bodyStart; }
  if (where === END) { return doc.source.length; }
  if (where === ROOT_SECTION) { return doc.sections[0]?.start ?? doc.source.length; }
  const found = findSection(doc, where);
  return typeof found === 'string' ? found : found.end;
}

/** Insert Markdown at the start, the end, or after a section and its sub-sections. */
export function insertAfter(source: string, after: string, markdown: string): OpResult {
  if (markdown.trim() === '') { return { ok: false, problem: 'Give the Markdown to insert.' }; }
  const doc = parseDoc(source);
  const at = insertPoint(doc, after);
  if (typeof at === 'string') { return { ok: false, problem: at }; }
  return { ok: true, source: joinAt(source.slice(0, at), markdown, source.slice(at)) };
}

/** Move a section (with its sub-sections) to after another, or to the start or end. */
export function moveSection(source: string, key: string, after: string): OpResult {
  const doc = parseDoc(source);
  const found = findSection(doc, key);
  if (typeof found === 'string') { return { ok: false, problem: found }; }
  const target = insertPoint(doc, after);
  if (typeof target === 'string') { return { ok: false, problem: target }; }
  if (target > found.start && target < found.end) { return { ok: false, problem: `"${after}" is inside "${found.key}": a section can't move into itself.` }; }
  const moved = source.slice(found.start, found.end);
  const without = source.slice(0, found.start) + source.slice(found.end);
  const at = target >= found.end ? target - moved.length : target;
  return { ok: true, source: joinAt(without.slice(0, at), moved, without.slice(at)) };
}
