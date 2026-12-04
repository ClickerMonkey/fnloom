/**
 * A document's Markdown as one mdast tree (CommonMark + GFM + `$` maths + YAML front matter), its front matter, and
 * its sections: each heading with its structural key (the heading path joined with ` > `, numbered when repeated, the
 * same keys as the hub's sectioners), its level and where it starts and ends in the source. Every document op and
 * converter reads this one parse.
 */
import type { Definition, FootnoteDefinition, Heading, Nodes, PhrasingContent, Root, RootContent } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { mathFromMarkdown } from 'mdast-util-math';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfm } from 'micromark-extension-gfm';
import { math } from 'micromark-extension-math';
import { parse as parseYaml } from 'yaml';
import { sectionKeys } from '@fnloom/sdk';
import { z } from 'zod';

/** The key of the text before the first heading. */
export const ROOT_SECTION = '(root)';

/** What a document's front matter may set; anything else is kept and ignored. */
export interface FrontMatter {
  readonly title?: string;
  readonly author?: string;
  readonly date?: string;
  readonly paper?: 'a4' | 'letter';
  readonly theme?: 'classic' | 'modern';
}

/** One section: a heading and what follows it up to the next heading. */
export interface DocSection {
  readonly key: string;
  readonly level: number;
  readonly heading: string;
  /** Where the heading starts in the source. */
  readonly start: number;
  /** Where the heading line ends. */
  readonly headingEnd: number;
  /** Where its own text ends (the next heading of any level). */
  readonly ownEnd: number;
  /** Where it ends with its sub-sections (the next heading of its level or higher). */
  readonly end: number;
}

/** A parsed document. */
export interface ParsedDoc {
  readonly source: string;
  readonly tree: Root;
  readonly front: FrontMatter;
  /** Problems reading the front matter. */
  readonly frontProblems: readonly string[];
  /** Where the body starts (after the front matter). */
  readonly bodyStart: number;
  readonly sections: readonly DocSection[];
}

/** Parse Markdown into mdast with every extension we read. */
export function parseTree(source: string): Root {
  return fromMarkdown(source, {
    extensions: [gfm(), math(), frontmatter(['yaml'])],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown(), frontmatterFromMarkdown(['yaml'])],
  });
}

/** The plain text of a node (no markup), as headings and table cells read. */
export function plainText(node: Nodes): string {
  if ('value' in node && typeof node.value === 'string') {
    return node.type === 'yaml' || node.type === 'html' ? '' : node.value;
  }
  return childrenOf(node).map(plainText).join('');
}

/** A node's children, as plain nodes (none for a leaf). */
export function childrenOf(node: Nodes): Nodes[] {
  const out: Nodes[] = [];
  if ('children' in node) { for (const child of node.children) { out.push(child); } }
  return out;
}

/** Every node of a tree, depth first. */
export function* walkTree(node: Nodes): Generator<Nodes> {
  yield node;
  for (const child of childrenOf(node)) { yield* walkTree(child); }
}

/** The node types that are inline (phrasing) content. */
const PHRASING: ReadonlySet<string> = new Set(['text', 'emphasis', 'strong', 'delete', 'inlineCode', 'break', 'link', 'linkReference', 'image', 'imageReference', 'inlineMath', 'footnoteReference', 'html']);

/** Whether a node is inline content (text, emphasis, a link, a picture…). */
export function isPhrasing(node: RootContent): node is PhrasingContent {
  return PHRASING.has(node.type);
}

/** A tree's link definitions and footnote definitions, by identifier. */
export function definitionsOf(tree: Root): { defs: Map<string, Definition>; notes: Map<string, FootnoteDefinition> } {
  const defs = new Map<string, Definition>();
  const notes = new Map<string, FootnoteDefinition>();
  for (const node of walkTree(tree)) {
    if (node.type === 'definition') { defs.set(node.identifier, node); }
    if (node.type === 'footnoteDefinition') { notes.set(node.identifier, node); }
  }
  return { defs, notes };
}

const Fields = z.record(z.string(), z.unknown());

/** A string field of front matter, when it is one. */
function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') { return value.trim(); }
  if (value instanceof Date) { return value.toISOString().slice(0, 10); }
  if (typeof value === 'number') { return String(value); }
  return undefined;
}

/** Read the YAML front matter. */
function readFront(yamlText: string | undefined): { front: FrontMatter; problems: string[] } {
  if (yamlText === undefined) { return { front: {}, problems: [] }; }
  let data: unknown;
  try {
    data = parseYaml(yamlText);
  } catch (error) {
    return { front: {}, problems: [`The front matter is not valid YAML: ${error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error)}`] };
  }
  if (data === null || data === undefined) { return { front: {}, problems: [] }; }
  const parsed = Fields.safeParse(data);
  if (!parsed.success || Array.isArray(data)) { return { front: {}, problems: ['The front matter must be key: value lines (title, author, date, paper, theme).'] }; }
  const fields = parsed.data;
  const problems: string[] = [];
  const paper = fields['paper'];
  const theme = fields['theme'];
  if (paper !== undefined && paper !== 'a4' && paper !== 'letter') { problems.push('front matter `paper` must be a4 or letter.'); }
  if (theme !== undefined && theme !== 'classic' && theme !== 'modern') { problems.push('front matter `theme` must be classic or modern.'); }
  const title = textOf(fields['title']);
  const author = textOf(fields['author']);
  const date = textOf(fields['date']);
  return {
    front: {
      ...(title === undefined ? {} : { title }),
      ...(author === undefined ? {} : { author }),
      ...(date === undefined ? {} : { date }),
      ...(paper === 'a4' || paper === 'letter' ? { paper } : {}),
      ...(theme === 'classic' || theme === 'modern' ? { theme } : {}),
    },
    problems,
  };
}

/** Parse a document: its tree, front matter and sections. */
export function parseDoc(source: string): ParsedDoc {
  const tree = parseTree(source);
  const first = tree.children[0];
  const yamlNode = first?.type === 'yaml' ? first : undefined;
  const { front, problems } = readFront(yamlNode?.value);
  const bodyStart = yamlNode?.position?.end.offset ?? 0;
  const headings = tree.children.filter((node): node is Heading => node.type === 'heading');
  // each heading's path: the titles of the headings above it, by level
  const stack: Array<{ level: number; title: string }> = [];
  const paths: string[][] = [];
  for (const heading of headings) {
    const title = plainText(heading).trim() || '(untitled)';
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= heading.depth) { stack.pop(); }
    stack.push({ level: heading.depth, title });
    paths.push(stack.map((entry) => entry.title));
  }
  const keys = sectionKeys(paths);
  const sections = headings.map((heading, index): DocSection => {
    const start = heading.position?.start.offset ?? 0;
    const headingEnd = heading.position?.end.offset ?? start;
    const next = headings[index + 1];
    const ownEnd = next?.position?.start.offset ?? source.length;
    const closer = headings.slice(index + 1).find((later) => later.depth <= heading.depth);
    const end = closer?.position?.start.offset ?? source.length;
    return { key: keys[index] ?? '', level: heading.depth, heading: paths[index]?.at(-1) ?? '', start, headingEnd, ownEnd, end };
  });
  return { source, tree, front, frontProblems: problems, bodyStart, sections };
}

/** The top-level nodes inside a source range. */
export function nodesIn(doc: ParsedDoc, from: number, to: number): RootContent[] {
  return doc.tree.children.filter((node) => (node.position?.start.offset ?? 0) >= from && (node.position?.end.offset ?? 0) <= to);
}

/** How many words a text has. */
export function wordCount(text: string): number {
  const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return words === null ? 0 : words.length;
}
