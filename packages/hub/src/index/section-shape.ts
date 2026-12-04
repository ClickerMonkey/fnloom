/**
 * Shaping sections into useful pieces of context: no section that is just a title, none that lost
 * the titles giving it meaning, none uselessly small). The same rules as `@aeye/resources`' `splitMarkdownSections`
 * shaping, which is not published yet (it is on aeye's main): when the hub moves to an aeye release that has it,
 * `shapeMarkdown` becomes that call.
 *
 * - A heading with nothing of its own under it folds into its first subsection (which keeps its deeper path).
 * - A section with less real content than `minChars` (heading lines and whitespace not counted) merges into the
 *   neighbour it shares the most outline path with (a sibling or its parent before another branch), smallest first,
 *   never past `maxChars`. The merged section takes the path both share; a piece with no content never changes the
 *   other's path, and always merges.
 * - A markdown section longer than `maxChars` splits on paragraph breaks (never inside a code fence) into about-equal
 *   pieces that all keep its heading path.
 *
 * Offsets stay exact and the pieces still cover the text end to end, in order.
 */

/** How sections are shaped (`FNLOOM_SECTION_MIN_CHARS`, `FNLOOM_SECTION_MAX_CHARS`). */
export interface SectionShape {
  /** A section with less real content than this merges into a neighbour; 0 merges only sections with none. */
  readonly minChars: number;
  /** Merging never makes a section longer than this, and a longer markdown section splits on paragraphs. */
  readonly maxChars: number;
}

/** The shape when nothing says otherwise (the env defaults). */
export const DEFAULT_SECTION_SHAPE: SectionShape = { minChars: 200, maxChars: 4_000 };

/** Separates a breadcrumb's parts: `Guide > Setup > Install`. */
export const BREADCRUMB_SEPARATOR = ' > ';

/** A span being shaped: where it is, its outline path, and how much real content it has. */
export interface ShapePiece {
  readonly start: number;
  readonly end: number;
  readonly path: readonly string[];
  /** Characters of real content (not headings, not whitespace). */
  readonly content: number;
}

/** The longest path both paths start with. */
export function commonPath(a: readonly string[], b: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < Math.min(a.length, b.length) && a[i] === b[i]; i++) out.push(a[i] ?? '');
  return out;
}

/** Whether `path` starts with all of `prefix`. */
function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((part, i) => path[i] === part);
}

/**
 * Merges pieces with less than `minChars` of content into an adjacent piece, smallest first, preferring the neighbour
 * sharing the most path, then the shorter result, never past `maxChars` (a piece with no content merges anyway).
 */
export function mergeSmallPieces<T extends ShapePiece>(pieces: readonly T[], shape: SectionShape, merge: (first: T, second: T) => T): T[] {
  const out = [...pieces];
  const threshold = Math.max(shape.minChars, 1);
  for (;;) {
    const small = out.map((piece, index) => ({ piece, index })).filter(({ piece }) => piece.content < threshold)
      .sort((a, b) => a.piece.content - b.piece.content || a.index - b.index);
    let merged = false;
    for (const { piece, index } of small) {
      const best = [index - 1, index + 1].flatMap((at) => {
        const neighbour = out[at];
        if (neighbour === undefined) return [];
        const length = Math.max(piece.end, neighbour.end) - Math.min(piece.start, neighbour.start);
        return length <= shape.maxChars || piece.content === 0 ? [{ at, kin: commonPath(piece.path, neighbour.path).length, length }] : [];
      }).sort((a, b) => b.kin - a.kin || a.length - b.length)[0];
      if (best === undefined) continue;
      const first = Math.min(index, best.at);
      const one = out[first];
      const two = out[first + 1];
      if (one === undefined || two === undefined) continue;
      out.splice(first, 2, merge(one, two));
      merged = true;
      break;
    }
    if (!merged || out.length <= 1) return out;
  }
}

/** The path a merge of two pieces takes: the one with content's when the other has none, else the path both share. */
export function mergedPath(first: ShapePiece, second: ShapePiece): string[] {
  if (first.content === 0) return [...second.path];
  if (second.content === 0) return [...first.path];
  return commonPath(first.path, second.path);
}

/** A breadcrumb for a path, led by a title when it isn't already the path's first part: `Doc > Setup > Install`. */
export function breadcrumb(path: readonly string[], title?: string): string {
  const lead = title?.trim() ?? '';
  return (lead !== '' && path[0] !== lead ? [lead, ...path] : [...path]).join(BREADCRUMB_SEPARATOR);
}

/** Text led by its breadcrumb and a blank line, so it keeps the titles that give it meaning; the text alone without one. */
export function withBreadcrumb(text: string, path: readonly string[], title?: string): string {
  const crumb = breadcrumb(path, title);
  return crumb === '' ? text : `${crumb}\n\n${text}`;
}

/** Characters of real content in a text: no whitespace. */
export function contentChars(text: string): number {
  return text.replace(/\s+/g, '').length;
}

// ─── Markdown ────────────────────────────────────────────────────────────────

/** A shaped markdown section. */
export interface MarkdownPiece {
  readonly start: number;
  readonly end: number;
  readonly path: string[];
  /** When a long section was split: which piece (1-based) of how many. */
  readonly part?: { readonly index: number; readonly count: number };
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

interface Shaped extends ShapePiece {
  readonly path: string[];
  readonly headings: ReadonlyArray<readonly [number, number]>;
  readonly breaks: readonly number[];
  readonly part?: { readonly index: number; readonly count: number };
}

/** One section per heading as written (fenced headings skipped), with heading lines and paragraph breaks noted. */
function rawSections(text: string): Array<{ start: number; end: number; path: string[]; headings: Array<[number, number]>; breaks: number[] }> {
  type Raw = { start: number; end: number; path: string[]; headings: Array<[number, number]>; breaks: number[] };
  const sections: Raw[] = [];
  const stack: Array<string | undefined> = []; // (a jump from `#` to `###` leaves a hole)
  let fence: { char: string; length: number } | undefined;
  let current: Raw = { start: 0, end: text.length, path: [], headings: [], breaks: [] };
  let offset = 0;
  let blank = false;
  for (const rawLine of text.split(/(?<=\n)/)) {
    const line = rawLine.replace(/\r?\n$/, '');
    const fenceMark = FENCE.exec(line)?.[1];
    const inFence = fence !== undefined;
    let heading = false;
    if (fence !== undefined) {
      if (fenceMark !== undefined && fenceMark[0] === fence.char && fenceMark.length >= fence.length && line.trim() === fenceMark) fence = undefined;
    } else if (fenceMark !== undefined) {
      fence = { char: fenceMark[0] ?? '`', length: fenceMark.length };
    } else {
      const found = HEADING.exec(line);
      const level = found?.[1]?.length;
      const title = found?.[2]?.trim();
      if (level !== undefined && title !== undefined) {
        heading = true;
        stack.length = Math.min(stack.length, level - 1);
        stack[level - 1] = title;
        if (offset > current.start) { current.end = offset; sections.push(current); }
        current = { start: offset, end: text.length, path: stack.filter((part): part is string => part !== undefined && part !== ''), headings: [[offset, offset + line.length]], breaks: [] };
      }
    }
    const isBlank = line.trim() === '';
    if (!heading && !isBlank && blank && !inFence && offset > current.start) current.breaks.push(offset);
    blank = isBlank;
    offset += rawLine.length;
  }
  if (current.end > current.start || sections.length === 0) sections.push(current);
  return sections;
}

/** Real content between two offsets: everything but heading lines and whitespace. */
function contentBetween(text: string, start: number, end: number, headings: ReadonlyArray<readonly [number, number]>): number {
  let count = 0;
  let at = start;
  for (const [from, to] of [...headings].filter(([from]) => from >= start && from < end).sort((a, b) => a[0] - b[0])) {
    count += contentChars(text.slice(at, from));
    at = Math.max(at, to);
  }
  return count + contentChars(text.slice(at, end));
}

/** A section longer than `maxChars` cut at paragraph breaks into about-equal pieces, each keeping its path. */
function splitLong(text: string, section: Shaped, maxChars: number): Shaped[] {
  const length = section.end - section.start;
  const breaks = section.breaks.filter((at) => at > section.start && at < section.end);
  if (length <= maxChars || breaks.length === 0) return [section];
  const count = Math.ceil(length / maxChars);
  const cuts: number[] = [];
  for (let i = 1; i < count; i++) {
    const target = section.start + (length * i) / count;
    const after = cuts.at(-1) ?? section.start;
    const best = breaks.filter((at) => at > after).sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    if (best !== undefined) cuts.push(best);
  }
  const bounds = [section.start, ...cuts, section.end];
  const pieces = bounds.slice(0, -1).map((start, i): Shaped => {
    const end = bounds[i + 1] ?? section.end;
    return { start, end, path: section.path, headings: section.headings, breaks: breaks.filter((at) => at > start && at < end), content: contentBetween(text, start, end, section.headings) };
  });
  return pieces.map((piece, i) => ({ ...piece, part: { index: i + 1, count: pieces.length } }));
}

/** Markdown cut at its headings and shaped (see the module). */
export function shapeMarkdown(text: string, shape: SectionShape = DEFAULT_SECTION_SHAPE): MarkdownPiece[] {
  const raw: Shaped[] = rawSections(text).map((section) => ({ ...section, content: contentBetween(text, section.start, section.end, section.headings) }));
  // a heading with nothing under it folds into its first subsection; blank text before the first heading into it
  const folded: Shaped[] = [];
  let carry: Shaped | undefined;
  raw.forEach((section, i) => {
    const next = raw[i + 1];
    if (section.content === 0 && next !== undefined && (section.path.length === 0 || (next.path.length > section.path.length && startsWithPath(next.path, section.path)))) {
      carry = carry === undefined ? section : { ...carry, end: section.end, headings: [...carry.headings, ...section.headings] };
      return;
    }
    folded.push(carry === undefined ? section : { ...section, start: carry.start, headings: [...carry.headings, ...section.headings], breaks: [...carry.breaks, ...section.breaks] });
    carry = undefined;
  });
  const merged = mergeSmallPieces(folded, shape, (first, second): Shaped => ({
    start: first.start, end: second.end, path: mergedPath(first, second), headings: [...first.headings, ...second.headings],
    breaks: [...first.breaks, second.start, ...second.breaks], content: first.content + second.content,
  }));
  return merged.flatMap((section) => splitLong(text, section, Math.max(1, shape.maxChars)))
    .map((section) => ({ start: section.start, end: section.end, path: [...section.path], ...(section.part === undefined ? {} : { part: section.part }) }));
}
