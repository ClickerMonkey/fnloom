/** The store's tunables, as an `@ayepi/env` slice. Durations are milliseconds. */
import { env } from '@ayepi/env';
import { z } from 'zod';

export const storeEnv = env({
  FNLOOM_DB_BUSY_TIMEOUT: z.number().int().min(0).default(5_000).describe('How long a write waits for another process\'s write lock before failing.'),
  FNLOOM_SEARCH_RRF_K: z.number().int().min(1).default(60).describe('Hybrid search: the reciprocal-rank constant (higher flattens the gap between ranks).'),
  FNLOOM_SEARCH_DEPTH: z.number().int().min(1).default(4).describe('Hybrid search: each index is asked for `limit × depth` candidates before they are merged.'),
  FNLOOM_KV_SWEEP_EVERY: z.number().int().min(1).default(1_000).describe('Expired key/value rows are swept every this many writes.'),
});

/** The parsed store tunables. */
export type StoreTuning = ReturnType<typeof storeEnv.parse>;
