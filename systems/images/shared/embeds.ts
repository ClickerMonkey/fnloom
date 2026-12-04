/**
 * How other systems point at a library image, and how a run's draft pictures travel as progress.
 *
 * - `![caption](images:<id>)` in Markdown (artifacts documents and decks): the image's current picture, looked up when
 *   the document is drawn or exported, so it stays current with the image.
 * - A draft (a partial picture a model streams while it works) is kept as a hub resource beside the image's versions
 *   (`images/<folder>/draft-<run>-<n>.png`) and reported as the run's progress message `Draft 1 of 2 [<its uri>]`: the
 *   words for people, the bracket for the run's renderer to draw it. The hub removes drafts in the background a while
 *   after their run has ended (`FNLOOM_DRAFT_HOURS`, without asking); finished pictures are never drafts.
 */
import { draftResourceName } from '@fnloom/core';

/** A library image's link in Markdown: `images:<record id>`. */
export const IMAGE_LINK = /^images:(rec_[A-Za-z0-9]+)$/;
/** Every `![alt](images:<id>)` in a text. */
const IMAGE_EMBED = /!\[([^\]\n]*)\]\(\s*images:(rec_[A-Za-z0-9]+)\s*(?:"[^"\n]*")?\)/g;

/** One library image a text shows. */
export interface ImageEmbed {
  readonly id: string;
  readonly alt: string;
}

/** The library images a Markdown text shows, each once, in order. */
export function imageEmbeds(markdown: string): ImageEmbed[] {
  const seen = new Set<string>();
  const found: ImageEmbed[] = [];
  for (const match of markdown.matchAll(IMAGE_EMBED)) {
    const id = match[2] ?? '';
    if (seen.has(id)) { continue; }
    seen.add(id);
    found.push({ id, alt: match[1] ?? '' });
  }
  return found;
}

/** The text with each `images:<id>` link replaced by what `resolve` gives (left as it is when it gives undefined). */
export function resolveImageEmbeds(markdown: string, resolve: (id: string) => string | undefined): string {
  return markdown.replace(IMAGE_EMBED, (whole, alt: string, id: string) => {
    const uri = resolve(id);
    return uri === undefined ? whole : `![${alt}](${uri})`;
  });
}

/** Where a run keeps its draft pictures among the hub's resources: beside the image's versions. */
export function draftPath(folder: string): string {
  return `images/${folder}`;
}

/**
 * A draft's file name: the run and its number (the hub's draft name, `draftResourceName`), so the hub removes it in
 * the background once the run has ended and the draft is older than `FNLOOM_DRAFT_HOURS`.
 */
export function draftName(run: string, index: number): string {
  return draftResourceName(run, index);
}

/** The progress message for a draft: words for people, then the draft's hub resource in brackets. */
export function draftMessage(uri: string, index: number, count: number): string {
  return `Draft ${String(index + 1)}${count > 1 ? ` of ${String(count)}` : ''} [${uri}]`;
}

/** The hub resource of the draft a progress message carries, if it carries one. */
export function readDraft(message: string | undefined): string | undefined {
  return /\[(hub:\/\/resources\/images\/[^\]\s]+\/draft-[^\]\s]+)\]/.exec(message ?? '')?.[1];
}
