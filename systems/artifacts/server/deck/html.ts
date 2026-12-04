/**
 * A deck as one self-contained HTML file: every slide a section of the slide's shape, scaled to the window, one shown
 * at a time (arrow keys, space, or a click to move; Home and End). Slides are written by the documents' own HTML
 * walker (text escaped, maths as MathML), diagrams and widgets as inline SVG, pictures as data URLs. Notes are left
 * out. It fetches nothing when opened.
 */
import type { Root, RootContent } from 'mdast';
import { escapeHtml, htmlBody, type HtmlAssets } from '../markdown/html.ts';
import type { Embeds } from '../pipeline.ts';
import type { MadeSlide } from './make.ts';
import type { DeckFront } from './parse.ts';
import { SLIDE_SIZES, THEMES, slideParts } from './typst.ts';

/** A slide's embeds for HTML: SVG inline, pictures as data URLs. */
export function htmlAssetsOf(embeds: Embeds): HtmlAssets {
  const fences: HtmlAssets['fences'] = new Map([...embeds.fences].map(([offset, drawn]) => [offset, 'problem' in drawn ? drawn : { svg: drawn.svg, ...(drawn.caption === undefined ? {} : { caption: drawn.caption }) }]));
  const images: HtmlAssets['images'] = new Map([...embeds.images].map(([url, read]) => [url, 'problem' in read ? read : { dataUrl: `data:${read.mime};base64,${Buffer.from(read.bytes).toString('base64')}` }]));
  return { fences, images };
}

/** Some nodes as HTML. */
function htmlOf(nodes: RootContent[], assets: HtmlAssets): string {
  const tree: Root = { type: 'root', children: nodes };
  return htmlBody(tree, assets);
}

/** One slide as a section. */
function slideSection(made: MadeSlide, index: number): string {
  const assets = htmlAssetsOf(made.embeds);
  const parts = slideParts(made.slide, made.doc);
  const title = parts.title === undefined ? '' : `<h1 class="slide-title">${htmlOf([{ type: 'paragraph', children: parts.title.children }], assets).replace(/^<p>|<\/p>$/g, '')}</h1>`;
  const columns = parts.columns.map((column) => htmlOf(column, assets));
  const body = made.slide.layout === 'two-column'
    ? `<div class="columns"><div>${columns[0] ?? ''}</div><div>${columns.slice(1).join('\n')}</div></div>`
    : `<div class="body">${columns.join('\n')}</div>`;
  return `<section class="slide layout-${made.slide.layout}" id="${escapeHtml(made.slide.id)}" data-index="${String(index + 1)}"${index === 0 ? '' : ' hidden'}>${title}${body}<span class="number">${String(index + 1)}</span></section>`;
}

/** The deck's style for its theme and size. */
function style(front: DeckFront): string {
  const look = THEMES[front.theme];
  const size = SLIDE_SIZES[front.size];
  const width = Math.round(size.width / 0.75);
  const height = Math.round(size.height / 0.75);
  const font = look.font === 'Inter' ? 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif' : 'Georgia, "Libertinus Serif", serif';
  return `
:root { color-scheme: ${front.theme === 'dark' ? 'dark' : 'light'}; }
html, body { margin: 0; height: 100%; background: #111; overflow: hidden; }
.stage { position: absolute; left: 50%; top: 50%; width: ${String(width)}px; height: ${String(height)}px; transform-origin: center; }
.slide { box-sizing: border-box; position: absolute; inset: 0; padding: 48px 64px 58px; background: ${look.background}; color: ${look.text}; font: 26px/1.4 ${font}; overflow: hidden; display: flex; flex-direction: column; }
.slide[hidden] { display: none; }
.slide-title { margin: 0 0 20px; font-size: 40px; line-height: 1.2; color: ${look.accent}; }
.body, .columns { flex: 1; min-height: 0; }
.columns { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; }
.layout-title, .layout-section, .layout-quote { justify-content: center; }
.layout-title { text-align: center; }
.layout-title .slide-title { font-size: 58px; color: ${look.text}; }
.layout-title .body { flex: 0; color: ${look.dim}; font-size: 32px; }
.layout-section .slide-title { font-size: 54px; color: ${look.text}; border-left: 8px solid ${look.accent}; padding-left: 24px; }
.layout-section .body { flex: 0; color: ${look.dim}; padding-left: 32px; }
.layout-quote .body { flex: 0; font-size: 36px; font-style: italic; text-align: center; }
.layout-image .body { display: flex; align-items: center; justify-content: center; }
h1, h2, h3 { margin: 0.6em 0 0.3em; line-height: 1.2; }
p { margin: 0 0 0.6em; }
a { color: ${look.accent}; }
code { font: 0.85em ui-monospace, Consolas, monospace; background: ${look.code}; padding: 0.1em 0.3em; border-radius: 4px; }
pre { background: ${look.code}; padding: 0.6em 0.8em; border-radius: 6px; overflow: hidden; }
pre code { background: none; padding: 0; }
blockquote { margin: 0.5em 0; padding: 0.1em 1em; border-left: 4px solid ${look.accent}; }
table { border-collapse: collapse; }
th, td { border: 1px solid ${look.rule}; padding: 0.25em 0.6em; }
figure { margin: 0; text-align: center; }
figure svg, figure img, p img { max-width: 100%; max-height: 380px; height: auto; }
figcaption { color: ${look.dim}; font-size: 0.6em; }
.missing { border: 1px dashed ${look.rule}; padding: 0.6em; color: ${look.dim}; }
.number { position: absolute; right: 24px; bottom: 16px; color: ${look.dim}; font-size: 16px; }
@media print { html, body { overflow: visible; background: none; } .stage { position: static; transform: none !important; } .slide, .slide[hidden] { display: flex; position: relative; width: ${String(width)}px; height: ${String(height)}px; page-break-after: always; } }
`;
}

/** The script that scales the stage to the window and moves between slides. */
const SCRIPT = `
(function () {
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var stage = document.querySelector('.stage');
  var at = 0;
  function show(n) { at = Math.max(0, Math.min(slides.length - 1, n)); slides.forEach(function (s, i) { s.hidden = i !== at; }); }
  function fit() { var s = Math.min(window.innerWidth / stage.offsetWidth, window.innerHeight / stage.offsetHeight); stage.style.transform = 'translate(-50%, -50%) scale(' + s + ')'; }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { show(at + 1); e.preventDefault(); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { show(at - 1); e.preventDefault(); }
    else if (e.key === 'Home') { show(0); } else if (e.key === 'End') { show(slides.length - 1); }
  });
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('a')) { return; } show(e.clientX < window.innerWidth / 3 ? at - 1 : at + 1); });
  window.addEventListener('resize', fit);
  fit();
})();
`;

/** A deck as one HTML file. */
export function deckHtml(front: DeckFront, title: string, made: readonly MadeSlide[]): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>${escapeHtml(title)}</title>
<style>${style(front)}</style>
</head>
<body>
<main class="stage">
${made.map((one, index) => slideSection(one, index)).join('\n')}
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
