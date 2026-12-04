/**
 * The Vault's callers (`vaultSlice`), made once from the one hub client: the entries the person may see, one entry,
 * declaring, the set form, clearing, rules and hosts, removing, the audit, the audited reveal, and how a fn's needs
 * stand. Every change invalidates the list. Stores receive only the callers they use, so tests hand them fakes.
 */
import type { Hub } from '../api/client.ts';

/** The cache tag of everything a vault change makes stale. */
export const VAULT_TAG = 'vault';

/** Make the vault callers. */
export function vaultApi(hub: Hub) {
  return {
    vaultList: hub.caller('vaultList', { cache: { ttl: 10_000, tags: [VAULT_TAG] }, dedupe: true, lastOnly: true }),
    vaultGet: hub.caller('vaultGet', { cache: { ttl: 10_000, tags: [VAULT_TAG] }, dedupe: true }),
    vaultDeclare: hub.caller('vaultDeclare', { invalidates: [VAULT_TAG] }),
    vaultSet: hub.caller('vaultSet', { invalidates: [VAULT_TAG] }),
    vaultClear: hub.caller('vaultClear', { invalidates: [VAULT_TAG] }),
    vaultShare: hub.caller('vaultShare', { invalidates: [VAULT_TAG] }),
    vaultHostDecide: hub.caller('vaultHostDecide', { invalidates: [VAULT_TAG] }),
    vaultRemove: hub.caller('vaultRemove', { invalidates: [VAULT_TAG] }),
    vaultUses: hub.caller('vaultUses', { dedupe: true }),
    vaultReveal: hub.caller('vaultReveal', { invalidates: [VAULT_TAG] }),
    vaultFnNeeds: hub.caller('vaultFnNeeds', { dedupe: true }),
  };
}

/** The vault callers. */
export type VaultApi = ReturnType<typeof vaultApi>;
