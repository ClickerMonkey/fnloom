/** The update system's tunables, as an `@ayepi/env` slice. Durations are milliseconds. */
import { env } from '@ayepi/env';
import { z } from 'zod';

export const updatesEnv = env({
  FNLOOM_BACKUPS: z.boolean().default(true).describe('Copy the hub\'s database into `<FNLOOM_DATA>/backups` before a new version changes it (SQLite). A Postgres database is backed up by the deployment instead.'),
  FNLOOM_BACKUP_KEEP: z.number().int().min(1).default(3).describe('How many of those copies to keep at least; older ones go once they are also past FNLOOM_BACKUP_DAYS.'),
  FNLOOM_BACKUP_DAYS: z.number().int().min(0).default(14).describe('Copies younger than this many days are kept even beyond FNLOOM_BACKUP_KEEP.'),
  FNLOOM_HANDOVER: z.enum(['active', 'standby']).default('active').describe('`standby` starts this hub beside another on the same data (an update): it serves, but takes no work and recovers no runs until its parent activates it, once the other hub has drained and stopped.'),
  FNLOOM_HUB_LEASE: z.number().int().min(3_000).default(30_000).describe('How long a hub counts as running after it last said so. Its runs are taken over by another hub on the same data only once it has been silent this long.'),
});

/** The parsed update tunables. */
export type UpdatesTuning = ReturnType<typeof updatesEnv.parse>;
