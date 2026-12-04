/**
 * The vault's tunables, an `@ayepi/env` slice. Boot parses it with the hub's other slices; the vault gets the parsed
 * values, never `process.env`.
 */
import { env } from '@ayepi/env';
import { z } from 'zod';

/** Vault tunables. */
export const vaultEnv = env({
  FNLOOM_VAULT_AUDIT_DAYS: z.number().int().min(1).max(3650).default(365).describe('How many days the vault keeps its audit rows (every use, refusal, reveal and change of an entry).'),
  FNLOOM_VAULT_MIN_NEEDLE: z.number().int().min(4).max(64).default(8).describe('The fewest characters a secret value (or a string inside a structured one) must have for the guard to mask it wherever it shows up; shorter ones would black out ordinary text and are reported as weak.'),
});

/** The parsed vault tunables. */
export type VaultEnv = ReturnType<typeof vaultEnv.parse>;
