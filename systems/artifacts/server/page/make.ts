/**
 * Files of a page: the HTML file itself, and a PDF or a picture (PNG) of it drawn by the web system's headless browser
 * (`web/render`, which the caller wraps as a `PageRenderer`). The browser gets the page with the sandbox's policy in
 * its head, so it runs there as it runs in the app: with no network at all. When the web system isn't there, the
 * answer says so plainly rather than drawing something else.
 */
import { sandboxedSrcdoc } from '../../shared/sandbox.ts';
import type { Made } from '../pipeline.ts';

/** Draws a page in a headless browser; `undefined` when the web system isn't installed or connected. */
export interface PageRenderer {
  render(args: { html: string; width: number; height?: number; format: 'png' | 'pdf' }): Promise<{ bytes: Uint8Array; width: number; height: number; console: string[] } | { problem: string } | undefined>;
}

/** The formats a page is made in. */
export type PageFormat = 'html' | 'pdf' | 'png';

/** What a page file is made from. */
export interface PageInput {
  readonly title: string;
  readonly source: string;
  readonly format: PageFormat;
  /** The page's width in CSS pixels when drawn (default 1024). */
  readonly width?: number | undefined;
}

/** Why a page can't be drawn without the web system. */
export const NEEDS_WEB = 'Drawing an HTML page (PNG or PDF) needs the web system\'s headless browser, which is not installed or not connected: install the web system (Systems), or export the page as html.';

/** The height a page is drawn at before its full length is taken. */
export const PAGE_HEIGHT = 800;

const TYPES: Readonly<Record<PageFormat, { mime: string; ext: string }>> = {
  html: { mime: 'text/html', ext: 'html' },
  pdf: { mime: 'application/pdf', ext: 'pdf' },
  png: { mime: 'image/png', ext: 'png' },
};

/** Make a file of a page. */
export async function makePageFile(input: PageInput, renderer: PageRenderer): Promise<Made | { problem: string }> {
  const type = TYPES[input.format];
  if (input.format === 'html') { return { bytes: new TextEncoder().encode(input.source), ...type, notes: [] }; }
  const width = input.width ?? 1024;
  const drawn = await renderer.render({ html: sandboxedSrcdoc(input.source), width, height: PAGE_HEIGHT, format: input.format });
  if (drawn === undefined) { return { problem: NEEDS_WEB }; }
  if ('problem' in drawn) { return { problem: `The web system's browser couldn't draw the page: ${drawn.problem}` }; }
  const errors = drawn.console.filter((line) => line.trim() !== '');
  const notes = errors.length === 0 ? [] : [`The page wrote errors to its console: ${errors.slice(0, 5).join(' | ')}${errors.length > 5 ? ` (and ${String(errors.length - 5)} more)` : ''}`];
  return { bytes: drawn.bytes, ...type, pages: 1, width: drawn.width, height: drawn.height, notes };
}
