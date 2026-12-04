/**
 * Marketplace sources: where systems are found to install. The public source, `public`, reads the public index (a
 * small fnloom index over npm packages and repositories, `FNLOOM_MARKETPLACE_URL`); an extension adds another
 * (`HubExtension.marketplaceSources`), such as a company's private marketplace. A source lists systems by a search;
 * each listing says where its package comes from (an npm spec, a git URL or a package URL), which the hub's installer
 * already installs. A source with a capability is left out while it is off.
 */
import type { CapabilityName } from '@fnloom/core';
import { z } from 'zod';

/** One system a source lists. */
export const MarketplaceListing = z.object({
  /** The system's name. */
  name: z.string().min(1),
  /** What it is, in a line. */
  description: z.string().default(''),
  /** Its latest version. */
  version: z.string().optional(),
  /** Where to install it from: an npm spec (`@scope/name@1.2.3`), a git URL, or a package (zip) URL. */
  install: z.string().min(1),
  /** Who published it, as the source says. */
  publisher: z.string().optional(),
  /** Whether the source's people reviewed it by hand. */
  reviewed: z.boolean().default(false),
  /** A page about it. */
  homepage: z.url().optional(),
});
export type MarketplaceListing = z.infer<typeof MarketplaceListing>;

/** A listing with the source it came from. */
export interface SourcedListing extends MarketplaceListing {
  readonly source: string;
}

/** A place systems are found. */
export interface MarketplaceSource {
  /** Its name, unique: `public`, `company`. */
  readonly name: string;
  /** The capability it needs (`marketplace.public`, `marketplace.private`); left out while off. */
  readonly capability: CapabilityName;
  /** Systems matching the words (every system when empty), at most `limit`. */
  search(query: { readonly text: string; readonly limit: number }, signal?: AbortSignal): Promise<readonly MarketplaceListing[]>;
}

/** The public index's shape: `{ systems: [listing] }`. */
const PublicIndex = z.object({ systems: z.array(MarketplaceListing) });

/** The public index at a URL, read when searched and kept for `ttl` ms. */
export function publicIndexSource(options: { readonly url: string; readonly fetch?: typeof fetch; readonly clock?: () => number; readonly ttl?: number }): MarketplaceSource {
  const clock = options.clock ?? Date.now;
  const ttl = options.ttl ?? 10 * 60_000;
  let kept: { readonly at: number; readonly systems: readonly MarketplaceListing[] } | undefined;
  return {
    name: 'public',
    capability: 'marketplace.public',
    async search(query, signal) {
      if (kept === undefined || clock() - kept.at > ttl) {
        const response = await (options.fetch ?? fetch)(options.url, { ...(signal === undefined ? {} : { signal }), headers: { accept: 'application/json' } });
        if (!response.ok) throw new Error(`the public index answered ${response.status}`);
        kept = { at: clock(), systems: PublicIndex.parse(await response.json()).systems };
      }
      const words = query.text.toLowerCase().split(/\s+/).filter((word) => word !== '');
      return kept.systems.filter((one) => words.every((word) => `${one.name} ${one.description}`.toLowerCase().includes(word))).slice(0, query.limit);
    },
  };
}

/** The marketplace sources, in the order they were added. */
export class Marketplace {
  readonly #sources: MarketplaceSource[] = [];
  readonly #has: (capability: CapabilityName) => boolean;

  constructor(sources: readonly MarketplaceSource[] = [], has: (capability: CapabilityName) => boolean = () => true) {
    this.#has = has;
    for (const source of sources) this.add(source);
  }

  /** Add a source; refused for a taken name. */
  add(source: MarketplaceSource): void {
    if (this.#sources.some((one) => one.name === source.name)) throw new Error(`a marketplace source named ${source.name} is already registered`);
    this.#sources.push(source);
  }

  /** The sources that are on. */
  sources(): readonly MarketplaceSource[] {
    return this.#sources.filter((one) => this.#has(one.capability));
  }

  /** Search every source that is on; a source that fails is left out of the answer, with its problem. */
  async search(query: { readonly text: string; readonly limit: number }, signal?: AbortSignal): Promise<{ readonly listings: readonly SourcedListing[]; readonly problems: ReadonlyArray<{ readonly source: string; readonly problem: string }> }> {
    const answers = await Promise.all(this.sources().map(async (source) => {
      try {
        return { listings: (await source.search(query, signal)).map((one) => ({ ...one, source: source.name })) };
      } catch (error) {
        return { listings: [], problem: { source: source.name, problem: error instanceof Error ? error.message : String(error) } };
      }
    }));
    return { listings: answers.flatMap((one) => one.listings), problems: answers.flatMap((one) => (one.problem === undefined ? [] : [one.problem])) };
  }
}
