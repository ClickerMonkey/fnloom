/**
 * HTML pages: the sandbox's policy put first in the head; the check (parse problems with lines, what is missing,
 * every kind of network reference as an error with its line, storage and network calls as warnings, size); the text
 * search reads and the outline; element reads and edits by selector that leave every other byte as it was; and the
 * page's files through a renderer that is there, fails, or isn't installed.
 */
import { describe, expect, it } from 'vitest';
import { PAGE_CSP, PAGE_CSP_META, PAGE_SANDBOX, sandboxedSrcdoc } from '../../shared/sandbox.ts';
import { checkPage, editElements, escapeAttr, externalRefs, isRemote, makePageFile, NEEDS_WEB, pageOutline, pageText, readElements, type PageRenderer } from './index.ts';

const PAGE = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="utf-8">',
  '  <meta name="viewport" content="width=device-width, initial-scale=1">',
  '  <title>Tip calculator</title>',
  '  <style>body { font: 16px sans-serif; }</style>',
  '</head>',
  '<body>',
  '  <header id="top" class="bar dark"><h1>Tips</h1></header>',
  '  <main>',
  '    <section id="calc" class="card">',
  '      <p class="hint">Enter the bill.</p>',
  '      <input id="bill" type="number" value="10">',
  '      <p class="hint">Pick a tip.</p>',
  '      <div id="empty"></div>',
  '    </section>',
  '  </main>',
  '  <script>document.getElementById("bill").focus();</script>',
  '</body>',
  '</html>',
  '',
].join('\n');

/** Matchers for text, typed as what they stand in for. */
const containing = (text: string): unknown => expect.stringContaining(text);
const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);

/** The messages of a check. */
const messages = (source: string): string[] => checkPage(source).map((problem) => problem.message);

describe('the page sandbox', () => {
  it('allows scripts and nothing else, and its policy allows no network', () => {
    expect(PAGE_SANDBOX).toBe('allow-scripts');
    expect(PAGE_CSP).toContain('default-src \'none\'');
    expect(PAGE_CSP).toContain('connect-src \'none\'');
    expect(PAGE_CSP).not.toContain('unsafe-eval');
    expect(PAGE_CSP).not.toMatch(/https?:/);
  });

  it('puts the policy first in the head, before anything the page says', () => {
    const page = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><script>1</script></head><body>x</body></html>';
    const out = sandboxedSrcdoc(page);
    expect(out.indexOf(PAGE_CSP_META)).toBeLessThan(out.indexOf('default-src *'));
    expect(out.startsWith(`<!doctype html><html><head>${PAGE_CSP_META}`)).toBe(true);
    expect(sandboxedSrcdoc('<!-- hi --><HEAD lang="x"><title>t</title></HEAD>')).toBe(`<!-- hi --><HEAD lang="x">${PAGE_CSP_META}<title>t</title></HEAD>`);
  });

  it('makes a head after <html> when there is none, and around a bare fragment', () => {
    expect(sandboxedSrcdoc('<!DOCTYPE html>\n<html><body><p>a</p></body></html>')).toBe(`<!DOCTYPE html>\n<html><head>${PAGE_CSP_META}</head><body><p>a</p></body></html>`);
    expect(sandboxedSrcdoc('<h1>Hi</h1><script>x()</script>')).toBe(`<head>${PAGE_CSP_META}</head><h1>Hi</h1><script>x()</script>`);
    // a <head> after body content isn't trusted as the head
    expect(sandboxedSrcdoc('<p>first</p><head><script>x()</script></head>').startsWith(`<head>${PAGE_CSP_META}</head><p>first</p>`)).toBe(true);
    expect(sandboxedSrcdoc('<p>first</p><html><head></head>').startsWith(`<head>${PAGE_CSP_META}</head>`)).toBe(true);
  });
});

describe('checkPage', () => {
  it('finds nothing wrong with a whole, self-contained page', () => {
    expect(checkPage(PAGE)).toEqual([]);
  });

  it('refuses an empty source and one that isn\'t HTML', () => {
    expect(checkPage('  ')).toEqual([{ severity: 'error', message: containing('empty') }]);
    expect(checkPage('just words')).toEqual([{ severity: 'error', message: containing('isn\'t HTML') }]);
  });

  it('warns about a missing doctype, title and viewport', () => {
    const found = checkPage('<p>Hello</p>');
    expect(found.map((problem) => problem.severity)).toEqual(['warning', 'warning', 'warning']);
    expect(found.map((problem) => problem.message).join(' ')).toMatch(/doctype[\s\S]*<title>[\s\S]*viewport/);
    expect(messages('<!doctype html><title> </title><meta name="viewport" content="x"><p>x</p>')).toEqual([expect.stringContaining('no <title>')]);
  });

  it('gives parse problems with their lines, and an unclosed tag at the end as an error', () => {
    const page = PAGE.replace('<p class="hint">Pick a tip.</p>', '<p class="a" class="b">Pick</p>');
    const found = checkPage(page);
    expect(found).toEqual([expect.objectContaining({ severity: 'warning', line: 15, message: containing('duplicate attribute') })]);
    const broken = checkPage(`${PAGE}<div class="x`);
    expect(broken.some((problem) => problem.severity === 'error' && /eof in tag/.test(problem.message))).toBe(true);
  });

  it('flags every kind of network reference as an error with its line', () => {
    const page = [
      '<!doctype html><html><head><title>t</title><meta name="viewport" content="w">', // 1
      '<link rel="stylesheet" href="https://cdn.example.com/a.css">', // 2
      '<script src="//cdn.example.com/lib.js"></script>', // 3
      '<style>', // 4
      '  @import "https://fonts.example.com/f.css";', // 5
      '  .hero { background: url(http://img.example.com/b.png); }', // 6
      '</style></head><body>', // 7
      '<img src="data:image/png;base64,AAA" srcset="https://img.example.com/c.png 2x">', // 8
      '<div style="background:url(\'https://img.example.com/d.png\')"></div>', // 9
      '<a href="https://example.com">a link is fine</a>', // 10
      '<iframe src="https://example.com/embed"></iframe>', // 11
      '<form action="https://example.com/post"></form>', // 12
      '<script>', // 13
      '  const x = 1;', // 14
      '  fetch("https://api.example.com/data").then(() => 1);', // 15
      '  new WebSocket("wss://live.example.com");', // 16
      '</script>', // 17
      '<base href="https://example.com/">', // 18
      '</body></html>',
    ].join('\n');
    const errors = checkPage(page).filter((problem) => problem.severity === 'error');
    expect(errors.map((problem) => problem.line)).toEqual([18, 2, 3, 5, 6, 8, 9, 11, 12, 15, 16]);
    expect(errors[1]).toMatchObject({ where: 'link', message: matching(/<link rel="stylesheet"> reaches the web \(https:\/\/cdn[\s\S]*inline it/) });
    expect(errors[0]?.message).toMatch(/<base>/);
    expect(externalRefs(page).map((ref) => ref.what)).toEqual(['<link rel="stylesheet">', 'script src', 'stylesheet', 'stylesheet', 'img srcset', 'style attribute', 'iframe src', 'form action', 'script fetch', 'script WebSocket']);
  });

  it('warns about storage and network calls without a web address, and a big page', () => {
    const page = PAGE.replace('document.getElementById("bill").focus();', 'try { localStorage.x = 1; } catch {}\n  fetch(url);');
    const found = checkPage(page);
    expect(found).toEqual([
      expect.objectContaining({ severity: 'warning', line: 19, where: 'script', message: containing('localStorage') }),
      expect.objectContaining({ severity: 'warning', line: 20, message: containing('calls fetch') }),
    ]);
    expect(messages(PAGE.replace('Enter the bill.', 'x'.repeat(2000)))).toEqual([]);
    expect(checkPage(PAGE, { warnBytes: 100 })).toEqual([expect.objectContaining({ severity: 'warning', message: containing('KB') })]);
  });

  it('tells remote addresses from local ones', () => {
    expect(['https://a', 'http://a', '//a', 'wss://a', ' https://a'].every(isRemote)).toBe(true);
    expect(['data:image/png;base64,x', '#top', 'a.png', '/x', 'javascript:void 0'].some(isRemote)).toBe(false);
  });
});

describe('the text and outline', () => {
  it('reads the visible text: the title, body text and alt text, never scripts or styles', () => {
    const text = pageText(PAGE.replace('<div id="empty"></div>', '<img alt="A chart" src="data:,"><template><p>hidden</p></template>'));
    expect(text).toBe('Tip calculator Tips Enter the bill. Pick a tip. A chart');
    expect(pageText('<p>a</p>')).toBe('a');
  });

  it('outlines the headings, landmarks and ids with their lines', () => {
    const outline = pageOutline(PAGE.replace('<div id="empty"></div>', '<link rel="stylesheet" href="https://x.example/a.css"><svg id="g"><text>no</text></svg>'));
    expect(outline).toMatchObject({ title: 'Tip calculator', lines: 22, scripts: 1, styles: 2, external: ['https://x.example/a.css'] });
    expect(outline.bytes).toBeGreaterThan(500);
    expect(outline.elements.map((element) => [element.tag, element.id ?? '', element.line])).toEqual([
      ['header', 'top', 10], ['h1', '', 10], ['main', '', 11], ['section', 'calc', 12], ['input', 'bill', 14], ['svg', 'g', 16],
    ]);
    expect(outline.elements[0]).toMatchObject({ classes: ['bar', 'dark'], text: 'Tips' });
    expect(outline.elements[5]?.text).toBe('');
    expect(pageOutline(PAGE, 2).elements).toHaveLength(2);
    expect(pageOutline('<p>x</p>').title).toBeUndefined();
    expect(pageOutline(`<h1>${'long words '.repeat(20)}</h1>`).elements[0]?.text).toMatch(/…$/);
  });
});

describe('element reads and edits', () => {
  it('reads elements by #id, .class, tag, descendant and attribute, as their exact markup', () => {
    expect(readElements(PAGE, '#bill')).toEqual({ ok: true, total: 1, matches: [{ line: 14, html: '<input id="bill" type="number" value="10">' }] });
    expect(readElements(PAGE, '.hint')).toMatchObject({ ok: true, total: 2, matches: [{ line: 13, html: '<p class="hint">Enter the bill.</p>' }, { line: 15 }] });
    expect(readElements(PAGE, 'main section p', 1)).toMatchObject({ total: 2, matches: [{ line: 13 }] });
    expect(readElements(PAGE, 'input[type=number]')).toMatchObject({ total: 1 });
    expect(readElements(PAGE, 'header')).toMatchObject({ matches: [{ html: '<header id="top" class="bar dark"><h1>Tips</h1></header>' }] });
    expect(readElements(PAGE, 'table')).toEqual({ ok: true, total: 0, matches: [] });
    expect(readElements(PAGE, 'div[')).toMatchObject({ ok: false, problem: containing('not a CSS selector') });
  });

  it('changes only the element\'s slice, leaving every other byte as it was', () => {
    const replaced = editElements(PAGE, '#top h1', { action: 'replace', html: '<h1>Tip it</h1>' });
    expect(replaced).toEqual({ ok: true, changed: 1, source: PAGE.replace('<h1>Tips</h1>', '<h1>Tip it</h1>') });
    expect(editElements(PAGE, '#calc', { action: 'inner', html: 'gone' })).toMatchObject({ source: containing('<section id="calc" class="card">gone</section>') });
    expect(editElements(PAGE, '#empty', { action: 'inner', html: '<b>x</b>' })).toMatchObject({ source: PAGE.replace('<div id="empty"></div>', '<div id="empty"><b>x</b></div>') });
    expect(editElements(PAGE, '#empty', { action: 'append', html: '1' })).toMatchObject({ source: PAGE.replace('<div id="empty"></div>', '<div id="empty">1</div>') });
    expect(editElements(PAGE, 'header', { action: 'prepend', html: '<nav></nav>' })).toMatchObject({ source: PAGE.replace('class="bar dark"><h1>', 'class="bar dark"><nav></nav><h1>') });
    expect(editElements(PAGE, '#bill', { action: 'before', html: '<label>Bill</label>' })).toMatchObject({ source: PAGE.replace('<input id="bill"', '<label>Bill</label><input id="bill"') });
    expect(editElements(PAGE, '#bill', { action: 'after', html: '!' })).toMatchObject({ source: PAGE.replace('value="10">', 'value="10">!') });
    expect(editElements(PAGE, '#bill', { action: 'remove' })).toMatchObject({ source: PAGE.replace('<input id="bill" type="number" value="10">', '') });
  });

  it('changes every match with all, an element inside a replaced one going with it', () => {
    expect(editElements(PAGE, '.hint', { action: 'replace', html: '<p>tip</p>', all: true })).toMatchObject({ changed: 2, source: PAGE.replace('<p class="hint">Enter the bill.</p>', '<p>tip</p>').replace('<p class="hint">Pick a tip.</p>', '<p>tip</p>') });
    const nested = '<div class="a"><div class="a">in</div></div><div class="a">b</div>';
    expect(editElements(nested, '.a', { action: 'replace', html: 'X', all: true })).toEqual({ ok: true, changed: 2, source: 'XX' });
    expect(editElements(nested, '.a', { action: 'set-attr', name: 'data-n', value: '1', all: true })).toMatchObject({ changed: 3 });
  });

  it('sets and removes attributes in the open tag only, escaping the value', () => {
    expect(editElements(PAGE, '#bill', { action: 'set-attr', name: 'value', value: '"20" & <more>' })).toMatchObject({ source: PAGE.replace('value="10"', 'value="&quot;20&quot; &amp; &lt;more&gt;"') });
    expect(editElements(PAGE, '#bill', { action: 'set-attr', name: 'placeholder', value: 'Bill' })).toMatchObject({ source: PAGE.replace('value="10">', 'value="10" placeholder="Bill">') });
    expect(editElements(PAGE, '#bill', { action: 'remove-attr', name: 'type' })).toMatchObject({ source: PAGE.replace(' type="number"', '') });
    expect(editElements(PAGE, '#bill', { action: 'remove-attr', name: 'nope' })).toMatchObject({ source: PAGE });
    expect(editElements('<br/>', 'br', { action: 'set-attr', name: 'class', value: 'x' })).toMatchObject({ source: '<br class="x"/>' });
    expect(editElements('<div data-x=\'a>b\' hidden>in</div>', 'div', { action: 'remove-attr', name: 'hidden' })).toMatchObject({ source: '<div data-x=\'a>b\'>in</div>' });
    expect(editElements(PAGE, '#bill', { action: 'set-attr', name: 'bad name', value: 'x' })).toMatchObject({ ok: false, problem: containing('attribute name') });
    expect(editElements(PAGE, '#bill', { action: 'set-attr', name: 'value' })).toMatchObject({ ok: false, problem: containing('needs `value`') });
    expect(escapeAttr('a"b')).toBe('a&quot;b');
  });

  it('changes nothing when the selector matches none, several without all, or a void element\'s inside', () => {
    expect(editElements(PAGE, '#nope', { action: 'remove' })).toMatchObject({ ok: false, problem: containing('matches no element') });
    expect(editElements(PAGE, 'p', { action: 'remove' })).toMatchObject({ ok: false, problem: containing('matches 2 elements') });
    expect(editElements(PAGE, 'div[', { action: 'remove' })).toMatchObject({ ok: false });
    for (const action of ['inner', 'append', 'prepend'] as const) {
      expect(editElements(PAGE, '#bill', { action, html: 'x' })).toMatchObject({ ok: false, problem: containing('<input> has no inside') });
    }
  });

  it('reads an element with no close tag to where the parser ends it', () => {
    expect(readElements('<ul><li>a<li>b</ul>', 'li')).toMatchObject({ total: 2, matches: [{ html: '<li>a' }, { html: '<li>b' }] });
    expect(editElements('<ul><li>a<li>b</ul>', 'li:last-child', { action: 'inner', html: 'c' })).toMatchObject({ source: '<ul><li>a<li>c</ul>' });
  });
});

describe('makePageFile', () => {
  const PNG = new Uint8Array([137, 80, 78, 71]);
  const seen: Array<{ html: string; width: number; height?: number; format: string }> = [];
  const renderer = (answer: Awaited<ReturnType<PageRenderer['render']>>): PageRenderer => ({
    render(args) { seen.push(args); return Promise.resolve(answer); },
  });

  it('gives the HTML as it is, without the browser', async () => {
    const made = await makePageFile({ title: 'T', source: PAGE, format: 'html' }, renderer(undefined));
    expect(made).toMatchObject({ mime: 'text/html', ext: 'html', notes: [] });
    expect('bytes' in made ? new TextDecoder().decode(made.bytes) : '').toBe(PAGE);
  });

  it('draws a PNG or PDF with the policy in the page, and the console errors as notes', async () => {
    const made = await makePageFile({ title: 'T', source: PAGE, format: 'png', width: 640 }, renderer({ bytes: PNG, width: 1280, height: 2000, console: ['Uncaught TypeError: x is null', ' '] }));
    expect(made).toMatchObject({ mime: 'image/png', ext: 'png', pages: 1, width: 1280, height: 2000, notes: ['The page wrote errors to its console: Uncaught TypeError: x is null'] });
    expect(seen.at(-1)).toMatchObject({ width: 640, height: 800, format: 'png', html: containing(PAGE_CSP_META) });
    const pdf = await makePageFile({ title: 'T', source: PAGE, format: 'pdf' }, renderer({ bytes: PNG, width: 1, height: 1, console: Array.from({ length: 7 }, (_, index) => `e${String(index)}`) }));
    expect(pdf).toMatchObject({ mime: 'application/pdf', notes: [expect.stringContaining('e4 (and 2 more)')] });
    expect(seen.at(-1)).toMatchObject({ width: 1024, format: 'pdf' });
  });

  it('says plainly when the web system isn\'t there, and when its browser fails', async () => {
    expect(await makePageFile({ title: 'T', source: PAGE, format: 'pdf' }, renderer(undefined))).toEqual({ problem: NEEDS_WEB });
    expect(NEEDS_WEB).toMatch(/needs the web system/);
    expect(await makePageFile({ title: 'T', source: PAGE, format: 'png' }, renderer({ problem: 'The page took too long.' }))).toEqual({ problem: 'The web system\'s browser couldn\'t draw the page: The page took too long.' });
  });
});
