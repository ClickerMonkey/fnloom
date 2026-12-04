/**
 * The images system's tunables, an `@ayepi/env` slice.
 */
import { env } from '@ayepi/env';
import { systemFields, systemState } from '@fnloom/sdk/server';
import { z } from 'zod';

export const imagesEnv = env({
  ...systemFields(),
  /** The largest picture sent to an image model, in bytes; larger ones are shrunk first (decision `privacy`). */
  IMAGES_MAX_INPUT: z.number().int().min(100_000).max(100_000_000).default(20_000_000),
  /** The largest picture the system reads or keeps, in bytes. */
  IMAGES_MAX_FILE: z.number().int().min(1_000_000).max(500_000_000).default(60_000_000),
  /** The most pixels on a picture's longer side after a resize or transform. */
  IMAGES_MAX_SIDE: z.number().int().min(256).max(20_000).default(12_000),
}).add(systemState('images'));

/** The images system's settings, resolved. */
export type ImagesSettings = ReturnType<typeof imagesEnv.parse>;
