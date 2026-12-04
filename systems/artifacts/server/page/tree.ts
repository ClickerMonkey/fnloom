/**
 * A page parsed the way a browser parses it (parse5, with where each node is in the source), and a walk over its
 * elements: the check, the outline and the search text all read this tree.
 */
import { parse, type DefaultTreeAdapterTypes, type ParserError } from 'parse5';

export type Node = DefaultTreeAdapterTypes.Node;
export type Element = DefaultTreeAdapterTypes.Element;
export type TextNode = DefaultTreeAdapterTypes.TextNode;

/** A parsed page and the parse errors its tokenizer met. */
export interface ParsedPage {
  readonly document: DefaultTreeAdapterTypes.Document;
  readonly errors: ParserError[];
}

/** Parse a page with source locations, keeping the parse errors. */
export function parsePage(source: string): ParsedPage {
  const errors: ParserError[] = [];
  const document = parse(source, { sourceCodeLocationInfo: true, onParseError: (error) => { errors.push(error); } });
  return { document, errors };
}

/** Whether a node is an element. */
export function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

/** Whether a node is text. */
export function isText(node: Node): node is TextNode {
  return node.nodeName === '#text';
}

/** A node's children, a template's content included. */
function childrenOf(node: Node): readonly Node[] {
  if (node.nodeName === 'template' && 'content' in node) { return node.content.childNodes; }
  return 'childNodes' in node ? node.childNodes : [];
}

/** Every node under a node, in document order (the node itself first). */
export function* walk(node: Node): Generator<Node> {
  yield node;
  for (const child of childrenOf(node)) { yield* walk(child); }
}

/** Every element under a node, in document order. */
export function* elements(node: Node): Generator<Element> {
  for (const found of walk(node)) {
    if (isElement(found)) { yield found; }
  }
}

/** An attribute's value, when the element has it. */
export function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((item) => item.name === name)?.value;
}

/** An element's line in the source, or an attribute's when given and known. */
export function lineOf(element: Element, attribute?: string): number | undefined {
  const at = element.sourceCodeLocation;
  if (at === undefined || at === null) { return undefined; }
  return (attribute === undefined ? undefined : at.attrs?.[attribute]?.startLine) ?? at.startLine;
}

/** An element in a few characters, as a selector would name it: `img#logo.hero`. */
export function describe(element: Element): string {
  const id = attr(element, 'id');
  const first = attr(element, 'class')?.trim().split(/\s+/)[0];
  return `${element.tagName}${id === undefined || id === '' ? '' : `#${id}`}${first === undefined || first === '' ? '' : `.${first}`}`;
}

/** The text inside an element (its text nodes joined), as written. */
export function textOf(node: Node): string {
  let text = '';
  for (const found of walk(node)) {
    if (isText(found)) { text += found.value; }
  }
  return text;
}
