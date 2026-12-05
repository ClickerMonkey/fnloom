/**
 * The resources module's tunables, an `@ayepi/env` slice. Sizes are bytes, durations milliseconds. Boot parses it with
 * the hub's other slices.
 */
import { env } from '@ayepi/env';
import { DEFAULT_CONTEXT_MIN_CHARS } from '@fnloom/core';
import { z } from 'zod';

/** Resource tunables. */
export const resourcesEnv = env({
  FNLOOM_CONTENT_AT: z.string().regex(/^[a-z][a-z0-9-]*$/).default('files').describe('Where raw content and forms are kept: `files` (under the data folder) or `database` (the hub\'s database); an extension can add another files store (for example S3-compatible storage).'),
  FNLOOM_IMPORT_MAX: z.number().int().min(1).default(200 * 1024 * 1024).describe('The largest raw content the hub accepts, in bytes.'),
  FNLOOM_SNAPSHOT_MAX: z.number().int().min(0).default(2 * 1024 * 1024 * 1024).describe('Bytes of system resources\' raw snapshots kept before the oldest are dropped (their forms are kept).'),
  FNLOOM_DRAFT_HOURS: z.number().int().min(0).max(8_760).default(24).describe('How many hours a draft picture (one a model showed while it worked) is kept once its run has ended; then the hub removes it in the background, without asking. Finished pictures are never removed. 0 keeps drafts.'),
  FNLOOM_TABLE_ROWS: z.number().int().min(10).default(5_000).describe('Rows kept per table in a `table` form; the real count is kept beside it.'),
  FNLOOM_DESCRIBE_ON_INDEX: z.boolean().default(false).describe('Describe and read text in images while indexing (else only when someone reads them).'),
  FNLOOM_READ_CHARS: z.number().int().min(100).max(200_000).default(20_000).describe('How many characters `hub/resource_read` gives when the caller doesn\'t say.'),
  FNLOOM_FORM_CONCURRENCY: z.number().int().min(1).default(2).describe('Forms made at once.'),
  FNLOOM_CONTEXT_METADATA_BATCH: z.number().int().min(1).max(100).default(4).describe('Context items the background job fills with metadata (and checks for duplicates) per pass.'),
  FNLOOM_CONTEXT_METADATA_INTERVAL: z.number().int().min(10_000).default(5 * 60_000).describe('How often the context metadata job looks for work besides when context changes, in ms.'),
  FNLOOM_CONTEXT_SPLIT_MAX: z.number().int().min(2).max(50).default(8).describe('The most items one context item is split into, one per question; an item answering more is kept whole.'),
  FNLOOM_CONTEXT_DUPLICATE_NEAREST: z.number().int().min(1).max(50).default(10).describe('How many nearest context items the duplicate and contradiction check compares a new item with.'),
  FNLOOM_CONTEXT_PROPOSAL_DAYS: z.number().int().min(1).max(3650).default(30).describe('How many days a context proposal (an edit, merge, split or move waiting for someone to accept it) stays open before it expires.'),
  FNLOOM_CONTEXT_TRACE_DAYS: z.number().int().min(1).max(3650).default(14).describe('How many days a saved context trace (a test from the Context page’s Search tab, or an agent’s context search or crawl in a chat) is kept before it is removed.'),
  FNLOOM_CONTEXT_SWEEP_NEAREST: z.number().int().min(1).max(20).default(6).describe('How many nearest context items a sweep compares each item with, when its options don\'t say.'),
  FNLOOM_CONTEXT_SWEEP_MAX: z.number().int().min(1).max(500).default(100).describe('The most context items one sweep starts from, when its options don\'t say (the rest wait for the next sweep).'),
  FNLOOM_CONTEXT_PIECE_TOKENS: z.number().int().min(50).default(600).describe('A section longer than this becomes a chain of context pieces (small-model friendly).'),
  FNLOOM_CONTEXT_MIN_CHARS: z.number().int().min(1).max(2_000).default(DEFAULT_CONTEXT_MIN_CHARS).describe('The least real text (characters beyond its title, headings and breadcrumb, spaces collapsed) a context item needs to be kept: a memory or edit with less is refused with the reason, a piece made from a resource with less joins its neighbour, and the sweep proposes merging kept ones into a neighbour.'),
  FNLOOM_SOURCE_MAX_FILES: z.number().int().min(1).max(10_000_000).default(100_000).describe('The most files one context source keeps in its ledger (a source can set a lower limit).'),
  FNLOOM_SOURCE_MAX_BYTES: z.number().int().min(1).default(200 * 1024 * 1024).describe('The largest file a context source imports, in bytes (a source can set a lower limit).'),
  FNLOOM_SOURCE_ZIP_MAX_BYTES: z.number().int().min(1).default(4 * 1024 ** 3).describe('The most one zip source upload may unpack to in all, in bytes: reading stops past it (each file also stops past the largest file a source imports).'),
  FNLOOM_SOURCE_IMPORTS: z.number().int().min(1).max(32).default(2).describe('Context source files converted and made into context at once on this hub.'),
  FNLOOM_FETCH_TIMEOUT: z.number().int().min(1_000).default(30_000).describe('How long a URL import waits when the web system isn\'t connected and the hub fetches itself.'),
  FNLOOM_FETCH_REDIRECTS: z.number().int().min(0).default(8).describe('The most redirects a URL import the hub fetches itself follows.'),
  FNLOOM_FETCH_PRIVATE: z.boolean().default(false).describe('Allow importing private and loopback addresses (off: the hub\'s own data can\'t be fetched by asking).'),
});

/** The parsed resource tunables. */
export type ResourcesEnv = ReturnType<typeof resourcesEnv.parse>;
