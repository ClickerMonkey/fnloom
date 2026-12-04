/**
 * The libraries `web/render` can put into a page from this system's own copy, so a page draws with them without
 * fetching anything: Mermaid's browser build, read once.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { RenderScriptValue } from '../shared/index.ts';

const loaded = new Map<RenderScriptValue, Promise<string>>();

/** A library's script text. */
export function scriptOf(name: RenderScriptValue): Promise<string> {
  let script = loaded.get(name);
  if (script === undefined) {
    script = readFile(createRequire(import.meta.url).resolve('mermaid/dist/mermaid.min.js'), 'utf8');
    loaded.set(name, script);
  }
  return script;
}

/** The page with these libraries' scripts first in its head (or at its start), each closed off so it can't end early. */
export async function withScripts(html: string, names: readonly RenderScriptValue[], read: (name: RenderScriptValue) => Promise<string> = scriptOf): Promise<string> {
  if (names.length === 0) { return html; }
  const scripts = (await Promise.all([...new Set(names)].map(read))).map((text) => `<script>${text.replace(/<\/script/gi, '<\\/script')}</script>`).join('');
  const head = /<head[^>]*>/i.exec(html);
  if (head !== null) { return html.slice(0, head.index + head[0].length) + scripts + html.slice(head.index + head[0].length); }
  return `<!doctype html><html><head><meta charset="utf-8">${scripts}</head><body>${html}</body></html>`;
}
