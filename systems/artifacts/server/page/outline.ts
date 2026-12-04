/**
 * What a page says and how it is built, read cheaply: its visible text (what search reads: the title, headings and
 * body text, never its scripts or styles), and an outline a model reads before changing elements (its title, size,
 * scripts and styles, the web addresses it reaches, and its headings, landmarks and every element with an id, each
 * with its line).
 */
import { externalRefs } from './check.ts';
import { attr, elements, isElement, isText, lineOf, parsePage, textOf, walk, type Element, type Node } from './tree.ts';

/** Elements whose text is never shown. */
const HIDDEN = new Set(['script', 'style', 'template', 'noscript', 'head']);

/** The page's visible text: its title, then its body text, whitespace collapsed, with pictures' alt text. */
export function pageText(source: string): string {
  const { document } = parsePage(source);
  const parts: string[] = [];
  const title = [...elements(document)].find((element) => element.tagName === 'title');
  if (title !== undefined) { parts.push(textOf(title)); }
  const visit = (node: Node): void => {
    if (isElement(node)) {
      if (HIDDEN.has(node.tagName)) { return; }
      const alt = node.tagName === 'img' ? attr(node, 'alt') : undefined;
      if (alt !== undefined) { parts.push(alt); }
      for (const child of node.childNodes) { visit(child); }
      return;
    }
    if (isText(node)) { parts.push(node.value); return; }
    if ('childNodes' in node) { for (const child of node.childNodes) { visit(child); } }
  };
  visit(document);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** Elements the outline lists by their tag. */
const OUTLINED = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'nav', 'main', 'section', 'article', 'aside', 'footer', 'form', 'canvas', 'svg', 'table', 'dialog']);

/** One element of the outline. */
export interface OutlineElement {
  readonly tag: string;
  readonly id?: string;
  readonly classes: string[];
  readonly line?: number;
  /** Its text, short. */
  readonly text: string;
}

/** A page's outline. */
export interface PageOutline {
  readonly title?: string;
  readonly bytes: number;
  readonly lines: number;
  readonly scripts: number;
  readonly styles: number;
  readonly external: string[];
  readonly elements: OutlineElement[];
}

/** An element's text in at most 80 characters. */
function short(element: Element): string {
  const text = [...walk(element)].filter(isText).map((node) => node.value).join(' ').replace(/\s+/g, ' ').trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** A page's outline, at most `limit` elements. */
export function pageOutline(source: string, limit = 200): PageOutline {
  const { document } = parsePage(source);
  const all = [...elements(document)];
  const title = all.find((element) => element.tagName === 'title');
  const listed: OutlineElement[] = [];
  for (const element of all) {
    const id = attr(element, 'id');
    if (!OUTLINED.has(element.tagName) && (id === undefined || id === '')) { continue; }
    if (listed.length >= limit) { break; }
    const line = lineOf(element);
    listed.push({
      tag: element.tagName, ...(id === undefined || id === '' ? {} : { id }),
      classes: (attr(element, 'class') ?? '').split(/\s+/).filter((name) => name !== ''),
      ...(line === undefined ? {} : { line }), text: element.tagName === 'svg' || element.tagName === 'canvas' ? '' : short(element),
    });
  }
  const titleText = title === undefined ? '' : textOf(title).replace(/\s+/g, ' ').trim();
  return {
    ...(titleText === '' ? {} : { title: titleText }),
    bytes: new TextEncoder().encode(source).byteLength,
    lines: source.split('\n').length,
    scripts: all.filter((element) => element.tagName === 'script').length,
    styles: all.filter((element) => element.tagName === 'style' || (element.tagName === 'link' && /\bstylesheet\b/i.test(attr(element, 'rel') ?? ''))).length,
    external: [...new Set(externalRefs(source).map((ref) => ref.url))],
    elements: listed,
  };
}
