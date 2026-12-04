/**
 * The Context list's advanced search options (`ContextListSearch`, plus rows per page), kept in the URL's `search`
 * key in one written line (`match:semantic over:content scopes:user,everyone niches:developer names:fs/guide judge:on per:100`)
 * so a link, a refresh and Back restore them with the rest of the list's state; and how each found row's scores read
 * (`scoreView`): the combined rank, the words' place and score, the meaning's similarity and place, a niche weight,
 * and the search decision's verdict, with what each means.
 */
import {
  ContextListSearch, MEMORY_SCOPE_KINDS, NICHES, QualifiedName, SearchMatch, SemanticOver,
  type HitDecision, type ListQuery, type MemoryScope, type Niche, type SearchFound,
} from '@fnloom/core';

/** Rows a page of the list may hold, as offered. */
export const PER_PAGE = [25, 50, 100] as const;
export type PerPage = (typeof PER_PAGE)[number];

/** The advanced options: how the text is searched, and rows per page. */
export interface ContextSearchOptions extends ContextListSearch {
  readonly per?: PerPage | undefined;
}

/** Each way to match, in words. */
export const MATCH_WORDS = {
  hybrid: { label: 'Words and meaning', about: 'Both indexes, merged by rank (the default).' },
  text: { label: 'Words only', about: 'The full-text index alone.' },
  semantic: { label: 'Meaning only', about: 'The vector index alone; needs a search model.' },
} as const satisfies Record<SearchMatch, { readonly label: string; readonly about: string }>;

/** What meaning compares the text with, in words. */
export const OVER_WORDS = {
  question: { label: 'Questions', about: 'Each item\'s question (its content when it has none). The default.' },
  content: { label: 'Content', about: 'Each item\'s text itself, for a phrase you expect inside it.' },
} as const satisfies Record<SemanticOver, { readonly label: string; readonly about: string }>;

/** Each memory scope, in words, for the scope filter. */
export const SCOPE_WORDS = { session: 'One chat', user: 'One person', everyone: 'Everyone' } as const satisfies Record<MemoryScope['to'], string>;

/** Each niche, in words. */
export const NICHE_WORDS = { developer: 'Developer', admin: 'Admin', reference: 'Reference' } as const satisfies Record<Niche, string>;

/** The memory scopes and niches as the pickers list them. */
export const SCOPES: readonly MemoryScope['to'][] = MEMORY_SCOPE_KINDS;
export const NICHE_LIST: readonly Niche[] = NICHES;

/** Rows per page from its written value, or undefined when it isn't one offered. */
export function perOf(value: string): PerPage | undefined {
  return PER_PAGE.find((per) => String(per) === value);
}

/** Names as typed or picked, each read as a qualified name; what isn't one is left out. */
export function namesOf(values: readonly string[]): QualifiedName[] {
  return values.flatMap((name) => { const parsed = QualifiedName.safeParse(name); return parsed.success ? [parsed.data] : []; });
}

/** The options with some changed, normalized as the URL keeps them (defaults and empty lists left out). */
export function withOptions(options: ContextSearchOptions, patch: ContextSearchOptions): ContextSearchOptions {
  return readSearchOptions(writeSearchOptions({ ...options, ...patch }));
}

/** A comma list's items, trimmed, blanks left out. */
function listOf(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter((item) => item !== '');
}

/** The options read from the URL's written line; a part that doesn't parse is left out. */
export function readSearchOptions(written: string): ContextSearchOptions {
  const out: { -readonly [K in keyof ContextSearchOptions]: ContextSearchOptions[K] } = {};
  for (const part of written.split(/\s+/)) {
    const at = part.indexOf(':');
    if (at <= 0) { continue; }
    const key = part.slice(0, at);
    const value = part.slice(at + 1);
    switch (key) {
      case 'match': { const match = SearchMatch.safeParse(value); if (match.success) { out.match = match.data; } break; }
      case 'over': { const over = SemanticOver.safeParse(value); if (over.success) { out.semanticOver = over.data; } break; }
      case 'scopes': { const scopes = ContextListSearch.shape.scopes.safeParse(listOf(value)); if (scopes.success && scopes.data !== undefined) { out.scopes = scopes.data; } break; }
      case 'niches': { const niches = ContextListSearch.shape.niches.safeParse(listOf(value)); if (niches.success && niches.data !== undefined) { out.niches = niches.data; } break; }
      case 'names': {
        const names = namesOf(listOf(value));
        if (names.length > 0) { out.names = names.slice(0, 100); }
        break;
      }
      case 'judge': { if (value === 'on') { out.decide = true; } break; }
      case 'per': { const per = perOf(value); if (per !== undefined) { out.per = per; } break; }
      default: break;
    }
  }
  return out;
}

/** The options as the URL's written line ('' when none differ from the defaults). */
export function writeSearchOptions(options: ContextSearchOptions): string {
  const parts: string[] = [];
  if (options.match !== undefined && options.match !== 'hybrid') { parts.push(`match:${options.match}`); }
  if (options.semanticOver !== undefined && options.semanticOver !== 'question') { parts.push(`over:${options.semanticOver}`); }
  if (options.scopes !== undefined && options.scopes.length > 0) { parts.push(`scopes:${options.scopes.join(',')}`); }
  if (options.niches !== undefined && options.niches.length > 0) { parts.push(`niches:${options.niches.join(',')}`); }
  if (options.names !== undefined && options.names.length > 0) { parts.push(`names:${options.names.join(',')}`); }
  if (options.decide === true) { parts.push('judge:on'); }
  if (options.per !== undefined) { parts.push(`per:${String(options.per)}`); }
  return parts.join(' ');
}

/** How many options differ from the defaults (the Advanced button's count). */
export function optionCount(options: ContextSearchOptions): number {
  return writeSearchOptions(options).split(' ').filter((part) => part !== '').length;
}

/** The search options the hub takes (none when every one is its default). */
export function listSearchOf(options: ContextSearchOptions): ContextListSearch | undefined {
  const { per: _per, ...rest } = readSearchOptions(writeSearchOptions(options));
  return Object.keys(rest).length === 0 ? undefined : rest;
}

/** The list's query with the rows per page the options ask for. */
export function withPer(query: ListQuery, options: ContextSearchOptions): ListQuery {
  return options.per === undefined ? query : { ...query, limit: options.per };
}

/** Whether the options shape only a search by words (the scope, match, niche and judging options do nothing without text). */
export function textOnly(options: ContextSearchOptions): boolean {
  return options.match !== undefined || options.semanticOver !== undefined || options.scopes !== undefined || options.niches !== undefined || options.decide === true;
}

/** Who judges the search when judging is on, in words. */
export const JUDGE_WORDS = { decision: 'the decision model', llm: 'an LLM' } as const satisfies Record<'decision' | 'llm', string>;

/** One score of a found row, in words: a label, the figure, and what it means. */
export interface ScoreLine {
  readonly key: 'combined' | 'words' | 'meaning' | 'niche' | 'decision';
  readonly label: string;
  readonly value: string;
  readonly about: string;
}

/** What each score means, said once in the scores popover. */
export const SCORE_ABOUT = {
  combined: 'Where the row came in the merged order, as a share of the first (1 = first). It orders the rows; it says nothing about how well one fits.',
  words: 'Its place in the full-text list and its BM25 score there (higher is better). The score compares rows of this search only.',
  meaning: 'How close its meaning is to the text (cosine similarity, 0 to 1): the one measure of fit. Its place in the meaning list when that list found it.',
  niche: 'Developer, admin or reference material ranks lower unless the search names its niche; its rank was multiplied by this.',
  decision: 'The admin\'s search decision kept it: the decision model\'s probability that it fits, or the LLM\'s reason.',
} as const satisfies Record<ScoreLine['key'], string>;

/** A share as a percent, `82%`. */
const percent = (value: number): string => `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;

/** A number with at most `digits` decimals, `3.21`. */
const figure = (value: number, digits = 2): string => (Math.round(value * 10 ** digits) / 10 ** digits).toLocaleString();

/** How the search decision judged a row, in words. */
export function decisionText(decision: HitDecision): string {
  if (decision.by === 'decision') { return `Decision model: ${percent(decision.probability)} likely${decision.note === undefined ? '' : `, ${decision.note}`}`; }
  return decision.note === undefined ? 'Kept by the LLM' : `LLM: ${decision.note}`;
}

/** Each score of a found row, in the order the popover lists them; none when the row wasn't found by text. */
export function scoreLines(found: SearchFound | undefined): ScoreLine[] {
  if (found === undefined) { return []; }
  const lines: ScoreLine[] = [];
  const scores = found.scores;
  const combined = scores?.combined ?? found.rank;
  if (combined !== undefined) { lines.push({ key: 'combined', label: 'Combined rank', value: figure(combined, 3), about: SCORE_ABOUT.combined }); }
  if (scores?.words !== undefined) { lines.push({ key: 'words', label: 'Words', value: `#${String(scores.words.position)} · score ${figure(scores.words.score)}`, about: SCORE_ABOUT.words }); }
  const similarity = scores?.meaning?.similarity ?? found.similarity;
  if (similarity !== undefined) {
    const position = scores?.meaning?.position;
    lines.push({ key: 'meaning', label: 'Meaning', value: `${position === undefined ? '' : `#${String(position)} · `}${percent(similarity)} similar`, about: SCORE_ABOUT.meaning });
  }
  if (scores?.nicheWeight !== undefined) { lines.push({ key: 'niche', label: 'Niche weight', value: `× ${figure(scores.nicheWeight)}`, about: SCORE_ABOUT.niche }); }
  if (found.decision !== undefined) { lines.push({ key: 'decision', label: 'Search decision', value: decisionText(found.decision), about: SCORE_ABOUT.decision }); }
  return lines;
}
