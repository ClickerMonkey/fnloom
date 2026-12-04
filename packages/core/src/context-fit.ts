/**
 * Whether a piece of context is worth keeping as it is: no context that is just a title, none that
 * lost the titles giving it meaning, none uselessly small). One check for every way context comes in: a memory a person
 * or a model writes, an edit, an import, a split's parts, context made from a resource, and what the sweep finds
 * already kept. What fails is refused with the reason in words (written items), merged into a neighbour (pieces made
 * from a resource), or proposed for merging (the sweep); never silently stored.
 *
 * An item fits when:
 * - it has **real content**: text beyond its headings and its breadcrumb, of at least `minChars`
 *   characters (`FNLOOM_CONTEXT_MIN_CHARS`; spaces collapsed, so a short instruction like "Use pnpm." fits and a word or a heading doesn't);
 * - it **carries its context**: a title (or a question) saying what it is about, and where it came from (who wrote it,
 *   the resource and section it was made from, or the system that declares it).
 */

/** The least real content (characters) an item needs when nothing says otherwise (`FNLOOM_CONTEXT_MIN_CHARS`). */
export const DEFAULT_CONTEXT_MIN_CHARS = 8;

/** What can be wrong with a piece of context. */
export const CONTEXT_FIT_PROBLEMS = ['empty', 'title-only', 'too-small', 'no-title', 'no-source'] as const;
export type ContextFitProblem = (typeof CONTEXT_FIT_PROBLEMS)[number];

/** A piece of context as the check reads it. */
export interface ContextFitInput {
  /** Its title or description: what it is about. */
  readonly title?: string | undefined;
  /**
   * A title the hub made because none was given (a memory's first words): it counts as a title, but the text's lines
   * that match it are still content.
   */
  readonly autoTitle?: string | undefined;
  /** The question it answers, when it has one. */
  readonly question?: string | undefined;
  /** Its text. */
  readonly content?: string | undefined;
  /** Where it sits in what it came from (a resource's heading path): lines that only repeat it are not content. */
  readonly path?: readonly string[] | undefined;
  /** Where it came from, in words (`memory by …`, a resource URI and section, a system); empty or absent: unknown. */
  readonly source?: string | undefined;
}

/** The check's verdict: fits, or what is wrong and a sentence saying so (written for a person or a model to act on). */
export type ContextFit =
  | { readonly fits: true; readonly content: number }
  | { readonly fits: false; readonly content: number; readonly problems: readonly ContextFitProblem[]; readonly reason: string };

/** A line made plain for comparing: lower case, no markdown marks or punctuation, spaces collapsed. */
function plain(line: string): string {
  return line.toLowerCase().replace(/[#*_`>[\](){}|:;,.!?"'~-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Whether a line is a markdown heading, a rule, or a breadcrumb of the path (`Doc > Setup > Install`). A plain line that
 * reads like the title is content: a memory's title is often its own first words.
 */
function framing(line: string, path: readonly string[], title: string): boolean {
  const trimmed = line.trim();
  if (/^ {0,3}#{1,6}\s/.test(line) || /^(?:[-*_]\s*){3,}$/.test(trimmed)) return true;
  const flat = plain(trimmed);
  if (flat === '') return true;
  const parts = trimmed.split(/\s+>\s+/).map(plain);
  // the first part is what it came from (a document's name); the rest its path
  return parts.length > 1 && parts.slice(1).every((part) => part === plain(title) || path.some((one) => plain(one) === part));
}

/** The characters of real content in a text: its lines that aren't headings, rules or its breadcrumb, spaces collapsed. */
export function realContent(input: Pick<ContextFitInput, 'content' | 'path' | 'title'>): number {
  const path = input.path ?? [];
  const title = input.title ?? '';
  return (input.content ?? '').split(/\r?\n/).filter((line) => !framing(line, path, title)).join(' ').replace(/\s+/g, ' ').trim().length;
}

/** Whether a piece of context fits (see the module), and if not, why. */
export function contextFit(input: ContextFitInput, options: { readonly minChars?: number } = {}): ContextFit {
  const minChars = Math.max(1, options.minChars ?? DEFAULT_CONTEXT_MIN_CHARS);
  const text = (input.content ?? '').trim();
  const content = realContent(input);
  const problems: ContextFitProblem[] = [];
  if (text === '') problems.push('empty');
  else if (content === 0) problems.push('title-only');
  else if (content < minChars) problems.push('too-small');
  if ([input.title, input.autoTitle, input.question].every((one) => (one ?? '').trim() === '')) problems.push('no-title');
  if ((input.source ?? '').trim() === '') problems.push('no-source');
  if (problems.length === 0) return { fits: true, content };
  return { fits: false, content, problems, reason: fitReason(problems, content, minChars, input.title ?? input.autoTitle) };
}

/** What is wrong, in words someone can act on. */
function fitReason(problems: readonly ContextFitProblem[], content: number, minChars: number, title: string | undefined): string {
  const named = (title ?? '').trim() === '' ? 'It' : `"${(title ?? '').trim().slice(0, 80)}"`;
  const words: string[] = [];
  if (problems.includes('empty')) words.push(`${named} has no text: write what it should say.`);
  if (problems.includes('title-only')) words.push(`${named} is only a title or heading with nothing under it: write the facts, steps or answer it should hold.`);
  if (problems.includes('too-small')) words.push(`${named} has too little in it to be useful on its own (${content} characters of real text, at least ${minChars} needed): say the whole fact, or add it to a related item.`);
  if (problems.includes('no-title')) words.push('It has no title or question saying what it is about: add one.');
  if (problems.includes('no-source')) words.push('Where it came from is unknown: it needs its author, or the resource or system it was made from.');
  return words.join(' ');
}

/**
 * Pieces cut from one whole (a split's parts, sections of a resource) with each piece that doesn't fit joined to a
 * neighbour, so nothing is lost and nothing too small stands alone: to the piece before it, or (the first ones) to the
 * first piece after them that fits. `join(kept, thin, after)` gives `kept` with `thin` added (after it, or before it
 * when `after` is false). When nothing fits, everything is joined into the first piece.
 */
export function joinThinPieces<T>(pieces: readonly T[], fits: (piece: T) => boolean, join: (kept: T, thin: T, after: boolean) => T): T[] {
  const out: T[] = [];
  const waiting: T[] = [];
  for (const piece of pieces) {
    if (fits(piece)) {
      out.push(waiting.reduceRight((kept, thin) => join(kept, thin, false), piece));
      waiting.length = 0;
      continue;
    }
    const last = out.length - 1;
    const previous = out[last];
    if (previous === undefined) waiting.push(piece);
    else out[last] = join(previous, piece, true);
  }
  const [first, ...rest] = waiting;
  if (first !== undefined) out.push(rest.reduce((kept, thin) => join(kept, thin, true), first));
  return out;
}
