/**
 * Markdown (mdast) → Word (`docx`): headings as Word's own heading styles, paragraphs with bold, italic, strike, code
 * and links, bulleted and numbered lists (nested), tables, code blocks in a monospace style, quotes, footnotes, and
 * pictures: images as they are, diagrams, widgets and maths as PNGs the caller made (`DocxAssets`). Good, not
 * Word-perfect: no tracked changes, comments or fields.
 */
import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, FootnoteReferenceRun, HeadingLevel, ImageRun, LevelFormat, Packer, Paragraph,
  ShadingType, Table, TableCell, TableRow, TextRun, WidthType, type IRunOptions, type ParagraphChild,
} from 'docx';
import type { Definition, FootnoteDefinition, PhrasingContent, Root, RootContent, Table as MdTable } from 'mdast';
import { definitionsOf, isPhrasing, type FrontMatter } from './parse.ts';

/** A picture for Word: PNG or JPEG bytes and its size in pixels. */
export type DocxPicture = { readonly bytes: Uint8Array; readonly type: 'png' | 'jpg'; readonly width: number; readonly height: number; readonly caption?: string } | { readonly problem: string };

/** The pictures a document needs: fences by start offset, images by URL, maths by `display:tex` or `inline:tex`. */
export interface DocxAssets {
  readonly fences: ReadonlyMap<number, DocxPicture>;
  readonly images: ReadonlyMap<string, DocxPicture>;
  readonly maths: ReadonlyMap<string, DocxPicture>;
}

/** The key a maths picture is kept under. */
export function mathKey(tex: string, display: boolean): string {
  return `${display ? 'display' : 'inline'}:${tex.trim()}`;
}

/** The widest a picture is drawn, in pixels at 96 dpi (the text width of an A4 page with 2.5 cm margins). */
const MAX_WIDTH = 600;
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6] as const;
const MONO = 'Consolas';
const NUMBERED = 'numbered';

/** How a run looks, as it nests. */
interface Look {
  readonly strong?: boolean;
  readonly em?: boolean;
  readonly struck?: boolean;
  readonly link?: boolean;
}

/** The converter over one tree. */
class DocxWriter {
  readonly #defs: Map<string, Definition>;
  readonly #notes: Map<string, FootnoteDefinition>;
  readonly footnotes: Record<number, { children: Paragraph[] }> = {};
  readonly #noteIds = new Map<string, number>();
  readonly #assets: DocxAssets;
  /** One numbering instance per ordered list, so each restarts at its start. */
  #lists = 0;

  constructor(tree: Root, assets: DocxAssets) {
    this.#assets = assets;
    const found = definitionsOf(tree);
    this.#defs = found.defs;
    this.#notes = found.notes;
  }

  get listCount(): number { return this.#lists; }

  blocks(nodes: readonly RootContent[], indent = 0): Array<Paragraph | Table> {
    return nodes.flatMap((node) => this.block(node, indent));
  }

  block(node: RootContent, indent: number): Array<Paragraph | Table> {
    if (isPhrasing(node)) { return node.type === 'html' ? [] : [new Paragraph({ children: this.phrase(node, {}) })]; }
    switch (node.type) {
      case 'heading': return [new Paragraph({ heading: HEADINGS[Math.min(node.depth, 6) - 1] ?? HeadingLevel.HEADING_6, children: this.inline(node.children, {}) })];
      case 'paragraph': return [this.paragraph(node.children, indent)];
      case 'thematicBreak': return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'BBBBBB', space: 1 } }, children: [] })];
      case 'blockquote': return node.children.flatMap((child) => (child.type === 'paragraph' ? [this.quoted(child.children)] : this.block(child, indent)));
      case 'list': return this.list(node, indent);
      case 'code': return this.code(node.lang ?? undefined, node.value, node.position?.start.offset ?? -1);
      case 'math': return [this.mathParagraph(node.value)];
      case 'table': return [this.table(node)];
      case 'yaml': case 'definition': case 'footnoteDefinition': case 'listItem': case 'tableRow': case 'tableCell': return [];
    }
  }

  /** A quoted paragraph: indented, with a bar on its left. */
  quoted(children: readonly PhrasingContent[]): Paragraph {
    return new Paragraph({ indent: { left: 480 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'CCCCCC', space: 8 } }, children: this.inline(children, { em: true }) });
  }

  paragraph(children: readonly PhrasingContent[], indent: number): Paragraph {
    return new Paragraph({ ...(indent > 0 ? { indent: { left: indent * 360 } } : {}), children: this.inline(children, {}) });
  }

  list(node: Extract<RootContent, { type: 'list' }>, level: number): Paragraph[] {
    const ordered = node.ordered === true;
    const instance = ordered ? ++this.#lists : 0;
    return node.children.flatMap((item) => item.children.flatMap((child, index): Paragraph[] => {
      if (child.type === 'list') { return this.list(child, level + 1); }
      if (child.type !== 'paragraph') { return this.block(child, level + 1).filter((part): part is Paragraph => part instanceof Paragraph); }
      const box = index === 0 && item.checked !== null && item.checked !== undefined ? [new TextRun(item.checked ? '☑ ' : '☐ ')] : [];
      const runs = [...box, ...this.inline(child.children, {})];
      if (index > 0) { return [new Paragraph({ indent: { left: (level + 1) * 360 }, children: runs })]; }
      return [ordered
        ? new Paragraph({ numbering: { reference: NUMBERED, level: Math.min(level, 8), instance }, children: runs })
        : new Paragraph({ bullet: { level: Math.min(level, 8) }, children: runs })];
    }));
  }

  code(lang: string | undefined, value: string, offset: number): Paragraph[] {
    if (lang === 'mermaid' || lang === 'widget') {
      return this.figure(this.#assets.fences.get(offset), lang === 'mermaid' ? 'Diagram' : 'Widget');
    }
    const lines = value.split('\n');
    return [new Paragraph({
      shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' },
      children: lines.flatMap((line, index) => [new TextRun({ text: line, font: MONO, size: 19, ...(index > 0 ? { break: 1 } : {}) })]),
    })];
  }

  figure(picture: DocxPicture | undefined, what: string): Paragraph[] {
    if (picture === undefined || 'problem' in picture) {
      return [new Paragraph({ children: [this.run(picture === undefined ? `${what}: not drawn` : picture.problem, { em: true }, { color: '666666' })] })];
    }
    const out = [new Paragraph({ alignment: AlignmentType.CENTER, children: [this.imageRun(picture)] })];
    if (picture.caption !== undefined) { out.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: picture.caption, size: 18, color: '666666' })] })); }
    return out;
  }

  imageRun(picture: Exclude<DocxPicture, { problem: string }>, height?: number): ImageRun {
    // shown at the size it was drawn for (pixels at 2×), never wider than the text, or at a line's height for inline maths
    let width = picture.width / 2;
    let tall = picture.height / 2;
    if (height !== undefined) { width = (picture.width / picture.height) * height; tall = height; }
    if (width > MAX_WIDTH) { tall = (tall * MAX_WIDTH) / width; width = MAX_WIDTH; }
    return new ImageRun({ type: picture.type, data: picture.bytes, transformation: { width: Math.round(width), height: Math.round(tall) } });
  }

  mathParagraph(tex: string): Paragraph {
    const picture = this.#assets.maths.get(mathKey(tex, true));
    if (picture === undefined || 'problem' in picture) { return new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: tex, font: MONO })] }); }
    return new Paragraph({ alignment: AlignmentType.CENTER, children: [this.imageRun(picture)] });
  }

  table(node: MdTable): Table {
    const columns = Math.max(...node.children.map((row) => row.children.length), 1);
    const align = node.align ?? [];
    const rows = node.children.map((row, rowIndex) => new TableRow({
      tableHeader: rowIndex === 0,
      children: Array.from({ length: columns }, (_unused, index) => {
        const cell = row.children[index];
        const side = align[index];
        return new TableCell({
          ...(rowIndex === 0 ? { shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' } } : {}),
          children: [new Paragraph({
            ...(side === 'center' ? { alignment: AlignmentType.CENTER } : side === 'right' ? { alignment: AlignmentType.RIGHT } : {}),
            children: cell === undefined ? [] : this.inline(cell.children, rowIndex === 0 ? { strong: true } : {}),
          })],
        });
      }),
    }));
    return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows });
  }

  inline(nodes: readonly PhrasingContent[], look: Look): ParagraphChild[] {
    return nodes.flatMap((node) => this.phrase(node, look));
  }

  run(text: string, look: Look, extra: IRunOptions = {}): TextRun {
    const style: IRunOptions = { ...(look.strong === true ? { bold: true } : {}), ...(look.em === true ? { italics: true } : {}), ...(look.struck === true ? { strike: true } : {}) };
    return new TextRun({ text, ...style, ...extra });
  }

  phrase(node: PhrasingContent, look: Look): ParagraphChild[] {
    switch (node.type) {
      case 'text': return [this.run(node.value, look, look.link === true ? { style: 'Hyperlink' } : {})];
      case 'emphasis': return this.inline(node.children, { ...look, em: true });
      case 'strong': return this.inline(node.children, { ...look, strong: true });
      case 'delete': return this.inline(node.children, { ...look, struck: true });
      case 'inlineCode': return [this.run(node.value, look, { font: MONO, shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' } })];
      case 'break': return [new TextRun({ text: '', break: 1 })];
      case 'link': return [new ExternalHyperlink({ link: node.url, children: this.linkRuns(node.children, { ...look, link: true }) })];
      case 'linkReference': {
        const def = this.#defs.get(node.identifier);
        return def === undefined ? this.inline(node.children, look) : [new ExternalHyperlink({ link: def.url, children: this.linkRuns(node.children, { ...look, link: true }) })];
      }
      case 'image': return this.inlineImage(node.url, node.alt ?? '');
      case 'imageReference': return this.inlineImage(this.#defs.get(node.identifier)?.url, node.alt ?? '');
      case 'inlineMath': {
        const picture = this.#assets.maths.get(mathKey(node.value, false));
        return picture === undefined || 'problem' in picture ? [this.run(node.value, look, { font: MONO })] : [this.imageRun(picture, 16)];
      }
      case 'footnoteReference': {
        const note = this.#notes.get(node.identifier);
        if (note === undefined) { return []; }
        let id = this.#noteIds.get(node.identifier);
        if (id === undefined) {
          id = this.#noteIds.size + 1;
          this.#noteIds.set(node.identifier, id);
          this.footnotes[id] = { children: note.children.flatMap((child) => (child.type === 'paragraph' ? [this.paragraph(child.children, 0)] : [])) };
        }
        return [new FootnoteReferenceRun(id)];
      }
      case 'html': return [];
    }
  }

  linkRuns(nodes: readonly PhrasingContent[], look: Look): TextRun[] {
    // a hyperlink holds runs only, underlined in the link colour
    return nodes.flatMap((node) => this.phrase(node, look)).filter((child): child is TextRun => child instanceof TextRun);
  }

  inlineImage(url: string | undefined, alt: string): ParagraphChild[] {
    const picture = url === undefined ? undefined : this.#assets.images.get(url);
    if (picture === undefined || 'problem' in picture) { return [this.run(`[${alt || 'picture'}]`, { em: true }, { color: '666666' })]; }
    return [this.imageRun(picture)];
  }
}

/** Write a parsed document as a Word file. */
export async function toDocx(tree: Root, front: FrontMatter, title: string, assets: DocxAssets): Promise<Uint8Array> {
  const writer = new DocxWriter(tree, assets);
  const titleBlock: Paragraph[] = front.title === undefined ? [] : [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(front.title)] }),
    ...([front.author, front.date].some((part) => part !== undefined)
      ? [new Paragraph({ children: [new TextRun({ text: [front.author, front.date].filter((part) => part !== undefined).join(' · '), color: '666666' })] })]
      : []),
  ];
  const body = writer.blocks(tree.children);
  const doc = new Document({
    title,
    ...(front.author === undefined ? {} : { creator: front.author }),
    styles: { default: { document: { run: { font: front.theme === 'modern' ? 'Inter' : 'Cambria', size: 22 } } } },
    numbering: {
      config: [{
        reference: NUMBERED,
        levels: Array.from({ length: 9 }, (_unused, level) => ({
          level, format: level % 2 === 0 ? LevelFormat.DECIMAL : LevelFormat.LOWER_LETTER, text: `%${String(level + 1)}.`, alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 260 } } },
        })),
      }],
    },
    footnotes: writer.footnotes,
    sections: [{ children: [...titleBlock, ...body] }],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}
