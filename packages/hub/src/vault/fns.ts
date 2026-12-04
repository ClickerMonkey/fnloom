/**
 * The vault's hub fns (`hub/vault_*`, `sdk/src/hub.ts`): each runs the vault service as the run's person, the same
 * operation the web's Vault pages run. None gives back a secret's value, and `hub/vault_set` never takes one: for a
 * secret it answers with the set form's link, so the value is typed there and sealed, never in a transcript. Revealing
 * is the web's alone (`vaultReveal`).
 */
import { hub } from '@fnloom/sdk';
import { VaultClearArgs, VaultDeclare, VaultListQuery, VaultName, VaultSetArgs, VaultShare, VaultUsesQuery, type VaultSetAnswer } from '@fnloom/core';
import { z } from 'zod';
import type { HubFnCtx, HubFns } from '../execution/executors.ts';
import type { VaultAsker, VaultService } from './index.ts';

/** What the vault fns use, looked up when a run arrives. */
export interface VaultFnDeps {
  readonly vault: () => VaultService;
}

/** The set form's path for an entry: the shared value, or the person's own. */
export function vaultFormPath(name: string, target: 'shared' | 'mine'): string {
  return `/vault/${name}?set=${target}`;
}

/** Register the vault fns. */
export function registerVaultFns(fns: HubFns, deps: VaultFnDeps): void {
  const { fns: refs } = hub;
  const asker = (ctx: HubFnCtx): Promise<VaultAsker> => deps.vault().asker(ctx.request.run.user.id);
  fns.register(refs.vault_list, async (given, ctx) => (await deps.vault().list(VaultListQuery.parse(given), await asker(ctx))));
  fns.register(refs.vault_declare, async (given, ctx) => {
    const input = VaultDeclare.parse(given);
    return (await deps.vault().declare(input, await asker(ctx)));
  });
  fns.register(refs.vault_set, async (given, ctx) => {
    const args = VaultSetArgs.parse(given);
    const vault = deps.vault();
    const who = await asker(ctx);
    const entry = await vault.get(args.name, who);
    const target = args.mine === true ? 'mine' : 'shared';
    if (entry.secret || args.value === undefined) {
      // a secret's value never comes through a model: the person types it on the set form, where it is sealed
      const form = vaultFormPath(args.name, target);
      const answer: VaultSetAnswer = {
        set: false, form,
        message: entry.secret
          ? `${args.name} is a secret: open ${form} and type its value there; it is sealed when saved and never shown in the chat. Never ask for it here.`
          : `Give the value to set ${args.name}, or open ${form}.`,
      };
      return answer;
    }
    await vault.set({ name: args.name, target, value: args.value }, who);
    const answer: VaultSetAnswer = { set: true, message: `${args.name} is set${target === 'mine' ? ' for you' : ''}.` };
    return answer;
  });
  fns.register(refs.vault_clear, async (given, ctx) => {
    const args = VaultClearArgs.parse(given);
    return (await deps.vault().clear({ name: args.name, target: args.mine === true ? 'mine' : 'shared' }, await asker(ctx)));
  });
  fns.register(refs.vault_share, async (given, ctx) => (await deps.vault().share(VaultShare.parse(given), await asker(ctx))));
  fns.register(refs.vault_remove, async (given, ctx) => {
    const args = z.object({ name: VaultName, force: z.boolean().optional() }).parse(given);
    return { removed: await deps.vault().remove(args.name, args.force === true, await asker(ctx)) };
  });
  fns.register(refs.vault_uses, async (given, ctx) => (await deps.vault().uses(VaultUsesQuery.parse(given), await asker(ctx))));
}
