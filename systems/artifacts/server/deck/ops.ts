/**
 * Changing a deck by slide id: read, replace, insert, move and remove a slide, its notes, and the deck's look. Every
 * op first gives each slide its id (`normalizeDeck`), then changes only the text it must, so the rest of the source
 * stays as it was. A slide's new text is written as directives (id, layout unless `content`, notes) and its Markdown.
 * A failure says exactly what to do instead (an unknown id lists the ids there are).
 */
import { parseDocument } from 'yaml';
import { DECK_LAYOUTS, DECK_SIZES, DECK_THEMES, SLIDE_ID, directivesOf, normalizeDeck, parseDeck, slugOf, splitDeck, tidy, type DeckLayout, type Slide } from './parse.ts';

/** An op's answer: the new source, or what went wrong. */
export type DeckEdit<T extends object = object> = ({ ok: true; source: string } & T) | { ok: false; problem: string };

/** What a slide is made of when written. */
export interface SlideParts {
  readonly markdown?: string | undefined;
  /** One of DECK_LAYOUTS; anything else is refused with the list. */
  readonly layout?: string | undefined;
  readonly notes?: string | undefined;
}

/** Why an id names no slide: the ids there are. */
function unknown(id: string, slides: readonly Slide[]): string {
  const ids = slides.map((slide) => slide.id);
  return `There is no slide "${id}". The slides are: ${ids.slice(0, 40).join(', ')}${ids.length > 40 ? ', …' : ''} (artifacts/deck_outline lists them).`;
}

/** The slide with an id. */
function find(slides: readonly Slide[], id: string): Slide | undefined {
  const wanted = id.trim();
  return slides.find((slide) => slide.id === wanted);
}

/** Notes made safe inside a comment. */
function safeNotes(notes: string): string {
  return notes.trim().replace(/-->/g, '- ->');
}

/**
 * Read a slide's new Markdown: one slide only (no `---` line), its own layout and notes directives taken out (args win),
 * a slide directive dropped (ids don't change).
 */
function readNew(markdown: string): { body: string; layout?: string; notes?: string } | { problem: string } {
  const split = splitDeck(`\n${markdown}`);
  if (split.parts.length > 1) { return { problem: 'The markdown is more than one slide: it has a line that is only ---. Give one slide at a time (artifacts/deck_insert_slide for each new one).' }; }
  const directives = directivesOf(markdown);
  const layout = directives.find((one) => one.kind === 'layout')?.value.trim();
  const notes = directives.filter((one) => one.kind === 'notes').map((one) => one.value.trim()).join('\n\n');
  let body = markdown;
  for (const one of [...directives].filter((d) => d.kind !== 'column').sort((a, b) => b.start - a.start)) { body = body.slice(0, one.start) + body.slice(one.end); }
  return { body: tidy(body), ...(layout === undefined ? {} : { layout }), ...(notes === '' ? {} : { notes }) };
}

/** A layout name, or why it isn't one. */
function layoutOf(text: string | undefined): DeckLayout | { problem: string } | undefined {
  if (text === undefined) { return undefined; }
  const found = DECK_LAYOUTS.find((one) => one === text.trim());
  return found ?? { problem: `"${text}" is not a layout: use one of ${DECK_LAYOUTS.join(', ')}.` };
}

/** A slide's text as written: its directives, a blank line, its Markdown, and its notes. Ends with a line break. */
export function slideText(id: string, layout: DeckLayout, markdown: string, notes: string): string {
  const lines = [`<!-- slide: ${id} -->`, ...(layout === 'content' ? [] : [`<!-- layout: ${layout} -->`]), ''];
  const body = tidy(markdown);
  if (body !== '') { lines.push(body); }
  if (notes.trim() !== '') { lines.push('', `<!-- notes: ${safeNotes(notes)} -->`); }
  return `${lines.join('\n')}\n`;
}

/** The new slide's parts, from args and what its Markdown says, over what it was. */
function partsOf(parts: SlideParts, was?: Slide): { layout: DeckLayout; markdown: string; notes: string } | { problem: string } {
  let markdown = was?.markdown ?? '';
  let fromText: { layout?: string; notes?: string } = {};
  if (parts.markdown !== undefined) {
    const read = readNew(parts.markdown);
    if ('problem' in read) { return read; }
    markdown = read.body;
    fromText = read;
  }
  const layout = layoutOf(parts.layout ?? fromText.layout);
  if (layout !== undefined && typeof layout !== 'string') { return layout; }
  return { layout: layout ?? was?.layout ?? 'content', markdown, notes: parts.notes ?? fromText.notes ?? was?.notes ?? '' };
}

/** One slide's id, layout, notes and Markdown. */
export function readSlide(source: string, id: string): { ok: true; slide: Slide; index: number; count: number } | { ok: false; problem: string } {
  const deck = parseDeck(source);
  const slide = find(deck.slides, id);
  if (slide === undefined) { return { ok: false, problem: unknown(id, deck.slides) }; }
  return { ok: true, slide, index: slide.index + 1, count: deck.slides.length };
}

/** Replace a slide's Markdown, layout or notes (what isn't given stays). */
export function replaceSlide(source: string, id: string, parts: SlideParts): DeckEdit {
  const normal = normalizeDeck(source);
  const deck = parseDeck(normal);
  const slide = find(deck.slides, id);
  if (slide === undefined) { return { ok: false, problem: unknown(id, deck.slides) }; }
  const next = partsOf(parts, slide);
  if ('problem' in next) { return { ok: false, problem: next.problem }; }
  const lead = slide.start === 0 ? '' : '\n';
  const text = `${lead}${slideText(slide.id, next.layout, next.markdown, next.notes)}`;
  return { ok: true, source: normal.slice(0, slide.start) + text + normal.slice(slide.end) };
}

/** Set a slide's speaker notes (empty removes them). */
export function setSlideNotes(source: string, id: string, notes: string): DeckEdit {
  return replaceSlide(source, id, { notes });
}

/** Where text goes after a slide (or at the start or end): the offset and what goes there. */
function insertAt(source: string, slides: readonly Slide[], after: string, text: string): { at: number; text: string } | { problem: string } {
  const split = splitDeck(source);
  const where = after.trim();
  if (where === 'start') {
    const first = slides[0];
    const at = first === undefined ? split.frontEnd : first.start;
    const lead = at === 0 ? text.replace(/^\n/, '') : text;
    return { at, text: `${lead}---\n` };
  }
  const anchor = where === 'end' ? slides.at(-1) : find(slides, where);
  if (anchor === undefined) { return { problem: `"${after}" is not start, end or a slide id. ${unknown(after, slides)}` }; }
  if (anchor.end === source.length) {
    return { at: anchor.end, text: `${source.endsWith('\n') || source === '' ? '' : '\n'}---\n${text}` };
  }
  return { at: anchor.end, text: `---\n${text}` };
}

/** Insert a new slide at the start, the end or after a slide; gives its id. */
export function insertSlide(source: string, after: string, parts: SlideParts & { id?: string | undefined }): DeckEdit<{ id: string }> {
  const normal = normalizeDeck(source);
  const deck = parseDeck(normal);
  const next = partsOf(parts);
  if ('problem' in next) { return { ok: false, problem: next.problem }; }
  const taken = new Set(deck.slides.map((slide) => slide.id));
  let id = parts.id?.trim();
  if (id !== undefined) {
    if (!SLIDE_ID.test(id)) { return { ok: false, problem: `"${id}" can't be a slide id: use lowercase letters, digits and dashes (like "q3-results").` }; }
    if (taken.has(id)) { return { ok: false, problem: `There is already a slide "${id}": pick another id, or leave it out for one made from the title.` }; }
  } else {
    const title = parseDeck(`<!-- slide: x -->\n${next.markdown}`).slides[0]?.title ?? '';
    const base = slugOf(title) || `s${String(deck.slides.length + 1)}`;
    id = base;
    for (let n = 2; taken.has(id); n += 1) { id = `${base}-${String(n)}`; }
  }
  // a deck that is only an empty slide gets the new one in its place
  const only = deck.slides.length === 1 ? deck.slides[0] : undefined;
  if (only !== undefined && only.markdown === '' && only.notes === '') {
    const lead = only.start === 0 ? '' : '\n';
    return { ok: true, id, source: normal.slice(0, only.start) + lead + slideText(id, next.layout, next.markdown, next.notes) + normal.slice(only.end) };
  }
  const place = insertAt(normal, deck.slides, after, `\n${slideText(id, next.layout, next.markdown, next.notes)}`);
  if ('problem' in place) { return { ok: false, problem: place.problem }; }
  return { ok: true, id, source: normal.slice(0, place.at) + place.text + normal.slice(place.at) };
}

/** The source without one slide (and one separator next to it). */
function without(source: string, slide: Slide): string {
  const split = splitDeck(source);
  const after = split.seps[slide.index];
  if (after !== undefined) { return source.slice(0, slide.start) + source.slice(after.end); }
  const before = split.seps[slide.index - 1];
  return before === undefined ? source.slice(0, slide.start) + source.slice(slide.end) : source.slice(0, before.start) + source.slice(slide.end);
}

/** Remove a slide (a deck keeps at least one). */
export function removeSlide(source: string, id: string): DeckEdit {
  const normal = normalizeDeck(source);
  const deck = parseDeck(normal);
  const slide = find(deck.slides, id);
  if (slide === undefined) { return { ok: false, problem: unknown(id, deck.slides) }; }
  if (deck.slides.length === 1) { return { ok: false, problem: 'A deck keeps at least one slide: replace this one instead (artifacts/deck_replace_slide).' }; }
  return { ok: true, source: without(normal, slide) };
}

/** Move a slide to the start, the end or after another slide. */
export function moveSlide(source: string, id: string, after: string): DeckEdit {
  const normal = normalizeDeck(source);
  const deck = parseDeck(normal);
  const slide = find(deck.slides, id);
  if (slide === undefined) { return { ok: false, problem: unknown(id, deck.slides) }; }
  if (after.trim() === slide.id) { return { ok: false, problem: `A slide can't go after itself: give another slide's id, start or end.` }; }
  const where = after.trim();
  if (where !== 'start' && where !== 'end' && find(deck.slides, where) === undefined) { return { ok: false, problem: `"${after}" is not start, end or a slide id. ${unknown(after, deck.slides)}` }; }
  let text = normal.slice(slide.start, slide.end);
  if (!text.endsWith('\n')) { text = `${text}\n`; }
  if (!text.startsWith('\n')) { text = `\n${text}`; }
  const rest = without(normal, slide);
  const place = insertAt(rest, parseDeck(rest).slides, where, text);
  if ('problem' in place) { return { ok: false, problem: place.problem }; }
  return { ok: true, source: rest.slice(0, place.at) + place.text + rest.slice(place.at) };
}

/** Set the deck's title, theme or size in its front matter (made when there is none); other keys are kept. */
export function setDeckStyle(source: string, style: { title?: string | undefined; theme?: string | undefined; size?: string | undefined }): DeckEdit {
  if (style.theme !== undefined && !DECK_THEMES.some((one) => one === style.theme)) { return { ok: false, problem: `"${style.theme}" is not a theme: use ${DECK_THEMES.join(', ')}.` }; }
  if (style.size !== undefined && !DECK_SIZES.some((one) => one === style.size)) { return { ok: false, problem: `"${style.size}" is not a size: use 16:9 or 4:3.` }; }
  const split = splitDeck(source);
  const doc = parseDocument(split.yaml ?? '');
  if (doc.errors.length > 0) { return { ok: false, problem: `The front matter is not valid YAML (${doc.errors[0]?.message.split('\n')[0] ?? ''}): fix it with artifacts/edit first.` }; }
  if (style.title !== undefined) { doc.set('title', style.title.trim()); }
  if (style.theme !== undefined) { doc.set('theme', style.theme); }
  if (style.size !== undefined) { doc.set('size', style.size); }
  let yaml = doc.toString();
  if (!yaml.endsWith('\n')) { yaml = `${yaml}\n`; }
  if (split.yaml === undefined) { return { ok: true, source: `---\n${yaml}---\n\n${source.replace(/^\n+/, '')}` }; }
  return { ok: true, source: source.slice(0, split.yamlStart) + yaml + source.slice(split.yamlEnd) };
}
