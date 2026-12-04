/**
 * The check of an HTML page: whether it parses as a browser parses it (parse5's own errors, with their lines), what it
 * is missing (a doctype, a title, a viewport), and above all what it would fetch from the network. A page is shown in
 * the app in a sandboxed frame and drawn by the web system's headless browser, both with no network at all, so every
 * stylesheet, script, picture, font or request to the web is blocked: each one is an error saying to inline it. Use of
 * storage and cookies is a warning, since an opaque-origin frame throws on it.
 */
import { ErrorCodes } from 'parse5';
import type { Problem } from '../../shared/types.ts';
import { attr, describe, elements, isText, lineOf, parsePage, textOf, type Element } from './tree.ts';

/** A page bigger than this, in bytes, is warned about (it is slow to show and costly to read). */
export const PAGE_WARN_BYTES = 500_000;

/** An external reference a page makes: what it is, where, and the URL. */
export interface ExternalRef {
  readonly url: string;
  readonly what: string;
  readonly where: string;
  readonly line?: number;
}

const INLINE = 'inline it (a data: URL, or a <style> or <script> in the page): pages get no network.';

/** Whether a URL reaches the network: http(s), ws(s), or protocol-relative. */
export function isRemote(url: string): boolean {
  return /^\s*(?:(?:https?|wss?|ftp):)?\/\//i.test(url);
}

/** Attributes whose URL a browser fetches (or posts to), by name. */
const FETCHED = ['src', 'href', 'poster', 'action', 'formaction', 'data', 'background', 'xlink:href', 'manifest', 'ping'] as const;
/** Elements whose href is only a link the person may follow, not a fetch. */
const LINKS = new Set(['a', 'area']);

/** The URLs in a srcset (`a.png 1x, b.png 2x`). */
function srcsetUrls(value: string): string[] {
  return value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? '').filter((url) => url !== '');
}

/** The line inside an element's text where an offset into that text falls. */
function lineIn(element: Element, text: string, at: number): number | undefined {
  const first = element.childNodes.find(isText)?.sourceCodeLocation?.startLine ?? lineOf(element);
  return first === undefined ? undefined : first + (text.slice(0, at).match(/\n/g)?.length ?? 0);
}

/** The remote URLs CSS text reaches: `url(…)` and `@import`. */
function cssRemotes(css: string): Array<{ url: string; at: number }> {
  const found: Array<{ url: string; at: number }> = [];
  for (const match of css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)|@import\s+(['"])([^'"]*)\3/gi)) {
    const url = match[2] ?? match[4] ?? '';
    if (isRemote(url)) { found.push({ url, at: match.index }); }
  }
  return found;
}

/** The network calls a script makes, and the remote URLs written in it. */
const NETWORK_API = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|sendBeacon|import)\s*\(|\bnew\s+(XMLHttpRequest|WebSocket|EventSource)\b/g;
const REMOTE_LITERAL = /(['"`])((?:https?|wss?):)?\/\/[^'"`\s]+\1/;
const STORAGE = /\b(localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/;

/** Every external reference a page makes, in document order. */
export function externalRefs(source: string): ExternalRef[] {
  const { document } = parsePage(source);
  const refs: ExternalRef[] = [];
  const add = (element: Element, url: string, what: string, line: number | undefined) => {
    refs.push({ url, what, where: describe(element), ...(line === undefined ? {} : { line }) });
  };
  for (const element of elements(document)) {
    const tag = element.tagName;
    // a <base> is refused on its own by the check
    if (tag === 'base') { continue; }
    for (const name of FETCHED) {
      const value = attr(element, name);
      if (value === undefined || (name === 'href' && LINKS.has(tag))) { continue; }
      if (isRemote(value)) { add(element, value, tag === 'link' ? `<link rel="${attr(element, 'rel') ?? ''}">` : `${tag} ${name}`, lineOf(element, name)); }
    }
    for (const name of ['srcset', 'imagesrcset']) {
      const value = attr(element, name);
      for (const url of value === undefined ? [] : srcsetUrls(value)) {
        if (isRemote(url)) { add(element, url, `${tag} ${name}`, lineOf(element, name)); }
      }
    }
    const style = attr(element, 'style');
    for (const found of style === undefined ? [] : cssRemotes(style)) { add(element, found.url, 'style attribute', lineOf(element, 'style')); }
    if (tag === 'style') {
      const css = textOf(element);
      for (const found of cssRemotes(css)) { add(element, found.url, 'stylesheet', lineIn(element, css, found.at)); }
    }
    if (tag === 'script' && attr(element, 'src') === undefined) {
      const code = textOf(element);
      for (const match of code.matchAll(NETWORK_API)) {
        const rest = code.slice(match.index, match.index + 300);
        const literal = REMOTE_LITERAL.exec(rest);
        if (literal !== null) { add(element, literal[0].slice(1, -1), `script ${match[1] ?? match[2] ?? 'call'}`, lineIn(element, code, match.index)); }
      }
    }
  }
  return refs;
}

/** Parse errors that leave the rest of the page swallowed (an unclosed tag, comment or script at the end). */
const BREAKING = /^eof-/;

/** The bytes of a text in UTF-8. */
function bytesOf(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** Check a page. */
export function checkPage(source: string, options: { warnBytes?: number } = {}): Problem[] {
  if (source.trim() === '') { return [{ severity: 'error', message: 'The page is empty: write a whole HTML file (<!doctype html>, <head> with a <title>, <body>).' }]; }
  if (!/<[a-z!]/i.test(source)) { return [{ severity: 'error', message: 'This isn\'t HTML: there is no tag in it. Write a whole HTML file (<!doctype html>, <head>, <body>).' }]; }
  const problems: Problem[] = [];
  const { document, errors } = parsePage(source);
  const seen = new Set<string>();
  for (const error of errors) {
    if (error.code === ErrorCodes.missingDoctype) { continue; }
    const code: string = error.code;
    const key = `${code}:${String(error.startLine)}`;
    if (seen.has(key) || seen.size >= 8) { continue; }
    seen.add(key);
    const breaking = BREAKING.test(code);
    problems.push({
      severity: breaking ? 'error' : 'warning',
      message: `HTML parse ${breaking ? 'error' : 'problem'} at column ${String(error.startCol)}: ${code.replace(/-/g, ' ')}${breaking ? ' (everything after it is swallowed)' : ''}.`,
      line: error.startLine,
    });
  }
  if (!/^(?:\s|<!--[\s\S]*?-->)*<!doctype html\s*>/i.test(source)) {
    problems.push({ severity: 'warning', message: 'The page has no <!doctype html> first, so browsers draw it in quirks mode: start the file with it.', line: 1 });
  }
  const all = [...elements(document)];
  const title = all.find((element) => element.tagName === 'title');
  if (title === undefined || textOf(title).trim() === '') { problems.push({ severity: 'warning', message: 'The page has no <title>: give it one in <head>.' }); }
  if (!all.some((element) => element.tagName === 'meta' && attr(element, 'name')?.toLowerCase() === 'viewport')) {
    problems.push({ severity: 'warning', message: 'The page has no <meta name="viewport" content="width=device-width, initial-scale=1">, so phones draw it zoomed out.' });
  }
  for (const element of all) {
    if (element.tagName === 'base') {
      problems.push({ severity: 'error', message: 'A <base> element changes where every link points, and pages may not set one: take it out.', where: describe(element), ...lineAt(element) });
    }
    if (element.tagName === 'script' && attr(element, 'src') === undefined) {
      const code = textOf(element);
      const storage = STORAGE.exec(code);
      if (storage !== null) {
        problems.push({ severity: 'warning', message: `The script uses ${storage[0]}, which throws in the sandboxed frame pages are shown in (it has no origin of its own): wrap it in try/catch and keep state in variables.`, where: describe(element), ...line(lineIn(element, code, storage.index)) });
      }
      for (const match of code.matchAll(NETWORK_API)) {
        if (REMOTE_LITERAL.test(code.slice(match.index, match.index + 300))) { continue; }
        problems.push({ severity: 'warning', message: `The script calls ${match[1] ?? match[2] ?? 'the network'}, but pages get no network, so the call fails: put the data in the page.`, where: describe(element), ...line(lineIn(element, code, match.index)) });
        break;
      }
    }
  }
  for (const ref of externalRefs(source)) {
    problems.push({ severity: 'error', message: `The ${ref.what} reaches the web (${ref.url.slice(0, 120)}), which is blocked: ${INLINE}`, where: ref.where, ...line(ref.line) });
  }
  const bytes = bytesOf(source);
  const limit = options.warnBytes ?? PAGE_WARN_BYTES;
  if (bytes > limit) {
    problems.push({ severity: 'warning', message: `The page is ${String(Math.round(bytes / 1000))} KB (over ${String(Math.round(limit / 1000))} KB): it is slow to show and costly to read. Shrink inlined pictures or data.` });
  }
  return problems;
}

/** A line as a problem's field, when known. */
function line(value: number | undefined): { line?: number } {
  return value === undefined ? {} : { line: value };
}

/** An element's line as a problem's field. */
function lineAt(element: Element): { line?: number } {
  return line(lineOf(element));
}
