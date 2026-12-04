/**
 * Markdown (mdast) → Typst: our own converter, so we decide every mapping. Text is escaped for Typst markup; every
 * structure is written as a function call (`#heading`, `#list`, `#table`, `#raw`, `#link`), never as Typst's own
 * markup shorthands, so a character in the text can't start one. Maths goes LaTeX → Typst with `tex2typst`;
 * diagrams, widgets and images are pictures the caller has already made and mapped (`DocAssets`).
 */
import type { Root, RootContent, PhrasingContent, Table, List, FootnoteDefinition, Definition, AlignType } from 'mdast';
import { tex2typst } from 'tex2typst';
import { definitionsOf, isPhrasing, type FrontMatter } from './parse.ts';

/** A picture the caller made for a node: its mapped name and its size in points, or why there is none. */
export type Asset = { readonly name: string; readonly width: number; readonly height: number; readonly caption?: string } | { readonly problem: string };

/** The pictures for a document: fences by their start offset, images by their URL. */
export interface DocAssets {
  readonly fences: ReadonlyMap<number, Asset>;
  readonly images: ReadonlyMap<string, Asset>;
}

/** A Typst document and the maths that could not be read. */
export interface TypstDoc {
  readonly source: string;
  readonly problems: string[];
}

/** The page sizes and looks a document may pick in its front matter. */
const PAPERS = { a4: 'a4', letter: 'us-letter' } as const;

/** The preamble of a theme. */
export function preamble(front: FrontMatter): string {
  const paper = PAPERS[front.paper ?? 'a4'];
  const modern = front.theme === 'modern';
  const body = modern ? '"Inter"' : '"Libertinus Serif"';
  const lines = [
    `#set page(paper: "${paper}", margin: (x: 2.2cm, y: 2.4cm), numbering: "1")`,
    `#set text(font: ${body}, size: ${modern ? '10pt' : '11pt'}, lang: "en")`,
    `#set par(justify: ${modern ? 'false' : 'true'}, leading: 0.65em)`,
    '#set heading(numbering: none)',
    `#show heading: set text(font: "Inter", weight: "semibold")`,
    '#show raw: set text(font: "DejaVu Sans Mono", size: 0.9em)',
    '#show raw.where(block: true): block.with(fill: luma(246), inset: 8pt, radius: 3pt, width: 100%)',
    '#show link: set text(fill: rgb("#1d4ed8"))',
    '#set table(stroke: 0.5pt + luma(190), inset: 6pt)',
    '#show table.cell.where(y: 0): set text(weight: "semibold")',
    '#show quote.where(block: true): block.with(stroke: (left: 2pt + luma(200)), inset: (left: 10pt, y: 4pt))',
  ];
  return `${lines.join('\n')}\n`;
}

/** Text escaped for Typst markup: every character that can start markup gets a backslash. */
export function escapeText(text: string): string {
  return text.replace(/[\\*_`#$@<>[\]~/=+\-"'^]/g, (char) => `\\${char}`);
}

/** A Typst string literal. */
export function str(text: string): string {
  return JSON.stringify(text);
}

/** Inline content in square brackets. */
function content(text: string): string {
  return `[${text}]`;
}

/** The converter over one tree. */
class Writer {
  readonly problems: string[] = [];
  readonly #defs: Map<string, Definition>;
  readonly #notes: Map<string, FootnoteDefinition>;
  readonly #assets: DocAssets;

  constructor(tree: Root, assets: DocAssets) {
    this.#assets = assets;
    const found = definitionsOf(tree);
    this.#defs = found.defs;
    this.#notes = found.notes;
  }

  blocks(nodes: readonly RootContent[]): string {
    return nodes.map((node) => this.block(node)).filter((text) => text !== '').join('\n\n');
  }

  block(node: RootContent): string {
    if (isPhrasing(node)) { return this.phrase(node); }
    switch (node.type) {
      case 'heading': return `#heading(level: ${String(node.depth)})${content(this.inline(node.children))}`;
      case 'paragraph': return this.paragraph(node.children);
      case 'thematicBreak': return '#line(length: 100%, stroke: 0.5pt + luma(180))';
      case 'blockquote': return `#quote(block: true)${content(this.blocks(node.children))}`;
      case 'list': return this.list(node);
      case 'code': return this.code(node.lang ?? undefined, node.value, node.position?.start.offset ?? -1);
      case 'math': return this.math(node.value, true);
      case 'table': return this.table(node);
      case 'yaml': case 'definition': case 'footnoteDefinition': case 'listItem': case 'tableRow': case 'tableCell': return '';
    }
  }

  paragraph(children: readonly PhrasingContent[]): string {
    // a paragraph that is only a picture is a centred figure
    const only = children.length === 1 ? children[0] : undefined;
    if (only !== undefined && (only.type === 'image' || only.type === 'imageReference')) {
      const url = only.type === 'image' ? only.url : this.#defs.get(only.identifier)?.url;
      return this.picture(url === undefined ? undefined : this.#assets.images.get(url), only.alt ?? '', true);
    }
    return this.inline(children);
  }

  list(node: List): string {
    const items = node.children.map((item) => {
      const mark = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : '';
      const body = item.children.map((child) => (child.type === 'paragraph' ? this.inline(child.children) : this.block(child))).filter((text) => text !== '').join(node.spread || item.spread ? '\n\n' : '\n');
      return content(`${mark === '' ? '' : escapeText(mark)}${body}`);
    });
    const tight = node.spread === true ? 'false' : 'true';
    if (node.ordered === true) { return `#enum(tight: ${tight}, start: ${String(node.start ?? 1)}, ${items.join(', ')})`; }
    return `#list(tight: ${tight}, ${items.join(', ')})`;
  }

  code(lang: string | undefined, value: string, offset: number): string {
    if (lang === 'mermaid' || lang === 'widget') {
      return this.picture(this.#assets.fences.get(offset), lang === 'mermaid' ? 'Diagram' : 'Widget', true);
    }
    return `#raw(block: true, ${lang === undefined || lang === '' ? '' : `lang: ${str(lang)}, `}${str(value)})`;
  }

  table(node: Table): string {
    const columns = Math.max(...node.children.map((row) => row.children.length), 1);
    const align = (node.align ?? []).concat(Array<AlignType>(columns).fill(null)).slice(0, columns).map((side) => side ?? 'left').join(', ');
    const cells = (cellsOf: Table['children'][number]) => {
      const row = cellsOf.children.map((cell) => content(this.inline(cell.children)));
      while (row.length < columns) { row.push('[]'); }
      return row.join(', ');
    };
    const [head, ...rows] = node.children;
    const header = head === undefined ? '' : `table.header(${cells(head)}),\n  `;
    return `#table(\n  columns: ${String(columns)},\n  align: (${align},),\n  fill: (_, y) => if y == 0 { luma(240) },\n  ${header}${rows.map(cells).join(',\n  ')}\n)`;
  }

  math(tex: string, display: boolean): string {
    try {
      const converted = tex2typst(tex.trim());
      return display ? `$ ${converted} $` : `$${converted}$`;
    } catch (error) {
      this.problems.push(`The maths "${tex.trim().slice(0, 60)}" can't be read: ${error instanceof Error ? error.message : String(error)}.`);
      return `#raw(${str(tex)})`;
    }
  }

  picture(asset: Asset | undefined, alt: string, block: boolean): string {
    if (asset === undefined || 'problem' in asset) {
      const why = asset === undefined ? `${alt}: not drawn` : asset.problem;
      return `#block(stroke: 0.5pt + luma(180), inset: 8pt, width: 100%)[#text(fill: luma(90))[${escapeText(why)}]]`;
    }
    // at most the text width, never larger than drawn
    const path = str(`/${asset.name}`);
    if (!block) { return `#box(image(${path}, height: 1.2em, alt: ${str(alt)}))`; }
    const image = `layout(size => image(${path}, width: calc.min(${String(asset.width)}pt, size.width), alt: ${str(alt)}))`;
    const caption = asset.caption === undefined ? '' : `\n#align(center)[#text(size: 0.85em, fill: luma(90))[${escapeText(asset.caption)}]]`;
    return `#align(center, ${image})${caption}`;
  }

  inline(nodes: readonly PhrasingContent[]): string {
    return nodes.map((node) => this.phrase(node)).join('');
  }

  phrase(node: PhrasingContent): string {
    switch (node.type) {
      case 'text': return escapeText(node.value);
      case 'emphasis': return `#emph${content(this.inline(node.children))}`;
      case 'strong': return `#strong${content(this.inline(node.children))}`;
      case 'delete': return `#strike${content(this.inline(node.children))}`;
      case 'inlineCode': return `#raw(${str(node.value)})`;
      case 'break': return '#linebreak()';
      case 'link': return `#link(${str(node.url)})${content(this.inline(node.children))}`;
      case 'linkReference': {
        const def = this.#defs.get(node.identifier);
        return def === undefined ? this.inline(node.children) : `#link(${str(def.url)})${content(this.inline(node.children))}`;
      }
      case 'image': return this.picture(this.#assets.images.get(node.url), node.alt ?? '', false);
      case 'imageReference': {
        const url = this.#defs.get(node.identifier)?.url;
        return this.picture(url === undefined ? undefined : this.#assets.images.get(url), node.alt ?? '', false);
      }
      case 'inlineMath': return this.math(node.value, false);
      case 'footnoteReference': {
        const note = this.#notes.get(node.identifier);
        return note === undefined ? '' : `#footnote${content(note.children.map((child) => (child.type === 'paragraph' ? this.inline(child.children) : this.block(child))).join(' '))}`;
      }
      case 'html': return '';
    }
  }
}

/** A title block from the front matter, when it has a title. */
function titleBlock(front: FrontMatter): string {
  if (front.title === undefined) { return ''; }
  const byline = [front.author, front.date].filter((part): part is string => part !== undefined).map(escapeText).join(' · ');
  return [
    `#align(center)[#text(font: "Inter", size: 20pt, weight: "bold")[${escapeText(front.title)}]]`,
    ...(byline === '' ? [] : [`#align(center)[#text(fill: luma(90))[${byline}]]`]),
    '#v(1em)',
  ].join('\n');
}

/** Write a parsed document as Typst. */
export function toTypst(tree: Root, front: FrontMatter, assets: DocAssets): TypstDoc {
  const writer = new Writer(tree, assets);
  const meta = front.title === undefined ? '' : `#set document(title: ${str(front.title)}${front.author === undefined ? '' : `, author: ${str(front.author)}`})\n`;
  const body = writer.blocks(tree.children);
  const title = titleBlock(front);
  return { source: `${preamble(front)}${meta}\n${title === '' ? '' : `${title}\n\n`}${body}\n`, problems: writer.problems };
}

/** Write a tree's blocks as Typst markup without the preamble or title block (a slide's body, a heading's text). */
export function typstBody(tree: Root, assets: DocAssets): TypstDoc {
  const writer = new Writer(tree, assets);
  return { source: writer.blocks(tree.children), problems: writer.problems };
}
