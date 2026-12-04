/**
 * Markdown (mdast) → one self-contained HTML file: every text escaped, raw HTML dropped, maths as MathML (KaTeX, so
 * the file needs no fonts), diagrams and widgets as inline SVG, pictures as data URLs, and one small stylesheet. It
 * fetches nothing when opened.
 */
import katex from 'katex';
import type { Definition, FootnoteDefinition, PhrasingContent, Root, RootContent, Table } from 'mdast';
import { definitionsOf, isPhrasing, type FrontMatter } from './parse.ts';

/** What the HTML embeds: SVG for fences by start offset, data URLs for pictures by their URL. */
export interface HtmlAssets {
  readonly fences: ReadonlyMap<number, { readonly svg: string; readonly caption?: string } | { readonly problem: string }>;
  readonly images: ReadonlyMap<string, { readonly dataUrl: string } | { readonly problem: string }>;
}

/** HTML-escaped text. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

/** A link target that can't run script. */
function safeUrl(url: string): string {
  const trimmed = url.trim();
  return /^(?:javascript|vbscript|data):/i.test(trimmed) ? '#' : trimmed;
}

const STYLE = `
:root { color-scheme: light; }
body { font: 16px/1.6 Inter, system-ui, -apple-system, "Segoe UI", sans-serif; color: #1f2328; max-width: 46rem; margin: 2.5rem auto; padding: 0 1.25rem; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 0.5em; }
.title { text-align: center; margin-bottom: 0.2em; }
.byline { text-align: center; color: #59636e; margin-top: 0; }
a { color: #1d4ed8; }
code { font: 0.9em ui-monospace, "SFMono-Regular", Consolas, monospace; background: #f3f4f6; padding: 0.1em 0.3em; border-radius: 4px; }
pre { background: #f6f8fa; padding: 0.9rem 1rem; border-radius: 6px; overflow: auto; }
pre code { background: none; padding: 0; }
blockquote { margin: 1em 0; padding: 0.1em 1em; border-left: 3px solid #d0d7de; color: #424a53; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid #d0d7de; padding: 0.35em 0.7em; }
th { background: #f3f4f6; }
figure { margin: 1.5em 0; text-align: center; }
figure svg, figure img, p img { max-width: 100%; height: auto; }
figcaption { color: #59636e; font-size: 0.85em; }
.missing { border: 1px dashed #d0d7de; padding: 0.8em; color: #59636e; }
hr { border: 0; border-top: 1px solid #d0d7de; margin: 2em 0; }
.footnotes { font-size: 0.9em; color: #424a53; }
`;

/** The converter over one tree. */
class HtmlWriter {
  readonly #defs: Map<string, Definition>;
  readonly #notes: Map<string, FootnoteDefinition>;
  readonly #used: string[] = [];
  readonly #assets: HtmlAssets;

  constructor(tree: Root, assets: HtmlAssets) {
    this.#assets = assets;
    const found = definitionsOf(tree);
    this.#defs = found.defs;
    this.#notes = found.notes;
  }

  blocks(nodes: readonly RootContent[]): string {
    return nodes.map((node) => this.block(node)).filter((text) => text !== '').join('\n');
  }

  block(node: RootContent): string {
    if (isPhrasing(node)) { return node.type === 'html' ? '' : `<p>${this.phrase(node)}</p>`; }
    switch (node.type) {
      case 'heading': return `<h${String(node.depth)}>${this.inline(node.children)}</h${String(node.depth)}>`;
      case 'paragraph': return `<p>${this.inline(node.children)}</p>`;
      case 'thematicBreak': return '<hr>';
      case 'blockquote': return `<blockquote>${this.blocks(node.children)}</blockquote>`;
      case 'list': {
        const tag = node.ordered === true ? 'ol' : 'ul';
        const start = node.ordered === true && node.start !== null && node.start !== undefined && node.start !== 1 ? ` start="${String(node.start)}"` : '';
        const items = node.children.map((item) => {
          const box = item.checked === true ? '<input type="checkbox" checked disabled> ' : item.checked === false ? '<input type="checkbox" disabled> ' : '';
          const body = item.children.map((child) => (child.type === 'paragraph' && node.spread !== true ? this.inline(child.children) : this.block(child))).join('\n');
          return `<li>${box}${body}</li>`;
        });
        return `<${tag}${start}>${items.join('')}</${tag}>`;
      }
      case 'code': return this.code(node.lang ?? undefined, node.value, node.position?.start.offset ?? -1);
      case 'math': return `<p>${this.math(node.value, true)}</p>`;
      case 'table': return this.table(node);
      case 'yaml': case 'definition': case 'footnoteDefinition': case 'listItem': case 'tableRow': case 'tableCell': return '';
    }
  }

  code(lang: string | undefined, value: string, offset: number): string {
    if (lang === 'mermaid' || lang === 'widget') {
      const asset = this.#assets.fences.get(offset);
      if (asset === undefined || 'problem' in asset) {
        return `<div class="missing">${escapeHtml(asset === undefined ? `${lang === 'mermaid' ? 'Diagram' : 'Widget'}: not drawn` : asset.problem)}</div>`;
      }
      return `<figure>${asset.svg}${asset.caption === undefined ? '' : `<figcaption>${escapeHtml(asset.caption)}</figcaption>`}</figure>`;
    }
    const cls = lang === undefined || lang === '' ? '' : ` class="language-${escapeHtml(lang)}"`;
    return `<pre><code${cls}>${escapeHtml(value)}</code></pre>`;
  }

  table(node: Table): string {
    const align = node.align ?? [];
    const row = (cells: Table['children'][number], tag: 'th' | 'td') => `<tr>${cells.children.map((cell, index) => {
      const side = align[index];
      return `<${tag}${side === null || side === undefined ? '' : ` style="text-align:${side}"`}>${this.inline(cell.children)}</${tag}>`;
    }).join('')}</tr>`;
    const [head, ...rows] = node.children;
    return `<table>${head === undefined ? '' : `<thead>${row(head, 'th')}</thead>`}<tbody>${rows.map((one) => row(one, 'td')).join('')}</tbody></table>`;
  }

  math(tex: string, display: boolean): string {
    return katex.renderToString(tex, { displayMode: display, output: 'mathml', throwOnError: false });
  }

  image(url: string | undefined, alt: string): string {
    const asset = url === undefined ? undefined : this.#assets.images.get(url);
    if (asset === undefined || 'problem' in asset) { return `<span class="missing">${escapeHtml(asset === undefined ? `${alt || 'Picture'}: not included` : asset.problem)}</span>`; }
    return `<img src="${asset.dataUrl}" alt="${escapeHtml(alt)}">`;
  }

  inline(nodes: readonly PhrasingContent[]): string {
    return nodes.map((node) => this.phrase(node)).join('');
  }

  phrase(node: PhrasingContent): string {
    switch (node.type) {
      case 'text': return escapeHtml(node.value);
      case 'emphasis': return `<em>${this.inline(node.children)}</em>`;
      case 'strong': return `<strong>${this.inline(node.children)}</strong>`;
      case 'delete': return `<del>${this.inline(node.children)}</del>`;
      case 'inlineCode': return `<code>${escapeHtml(node.value)}</code>`;
      case 'break': return '<br>';
      case 'link': return `<a href="${escapeHtml(safeUrl(node.url))}">${this.inline(node.children)}</a>`;
      case 'linkReference': {
        const def = this.#defs.get(node.identifier);
        return def === undefined ? this.inline(node.children) : `<a href="${escapeHtml(safeUrl(def.url))}">${this.inline(node.children)}</a>`;
      }
      case 'image': return this.image(node.url, node.alt ?? '');
      case 'imageReference': return this.image(this.#defs.get(node.identifier)?.url, node.alt ?? '');
      case 'inlineMath': return this.math(node.value, false);
      case 'html': return '';
      case 'footnoteReference': {
        if (!this.#notes.has(node.identifier)) { return ''; }
        if (!this.#used.includes(node.identifier)) { this.#used.push(node.identifier); }
        const number = this.#used.indexOf(node.identifier) + 1;
        return `<sup><a href="#fn-${escapeHtml(node.identifier)}" id="ref-${escapeHtml(node.identifier)}">${String(number)}</a></sup>`;
      }
    }
  }

  footnotes(): string {
    if (this.#used.length === 0) { return ''; }
    const items = this.#used.map((id) => {
      const note = this.#notes.get(id);
      const body = note === undefined ? '' : note.children.map((child) => (child.type === 'paragraph' ? this.inline(child.children) : this.block(child))).join(' ');
      return `<li id="fn-${escapeHtml(id)}">${body} <a href="#ref-${escapeHtml(id)}">↩</a></li>`;
    });
    return `<hr><ol class="footnotes">${items.join('')}</ol>`;
  }
}

/** Write a parsed document as one HTML file. */
export function toHtml(tree: Root, front: FrontMatter, title: string, assets: HtmlAssets): string {
  const writer = new HtmlWriter(tree, assets);
  const body = writer.blocks(tree.children);
  const byline = [front.author, front.date].filter((part): part is string => part !== undefined).map(escapeHtml).join(' · ');
  const head = front.title === undefined ? '' : `<h1 class="title">${escapeHtml(front.title)}</h1>${byline === '' ? '' : `<p class="byline">${byline}</p>`}\n`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${head}${body}
${writer.footnotes()}
</body>
</html>
`;
}

/** A tree's blocks as HTML without the page around them (a slide's body), with its footnotes after. */
export function htmlBody(tree: Root, assets: HtmlAssets): string {
  const writer = new HtmlWriter(tree, assets);
  return `${writer.blocks(tree.children)}${writer.footnotes()}`;
}
