/**
 * Builds the vault module: the vault service over the hub store and the hub's secrets, the link's `vaultRead` (capability
 * `vault`, then the system's `grants.vault`, the run's person and the hosts, checked by the service), and the work it
 * does as the hub runs: at start every sealed value is opened and held in the guard (and values sealed with an earlier
 * hub key re-sealed), a saved fn's or a connected system's needs make their pending entries, and once a day the audit
 * is trimmed and values past `rotateEvery` are flagged.
 */
import { PeopleRules } from '../access/people.ts';
import { reject, spec } from '@ayepi/core';
import { plugin } from '@ayepi/plugin';
import { hubLinkSpec, instanceLabel, isSettled, type FnRecord } from '@fnloom/core';
import type { ModuleFactory } from '../boot/index.ts';
import { runIsOf } from '../execution/link-handlers.ts';
import { HUB_SYSTEM } from '../catalog/availability.ts';
import { VaultGuard } from './guard.ts';
import { VaultRefused } from './index.ts';
import { StoreVaultService } from './service.ts';

/** The slice of `hubLinkSpec` this module answers (capability `vault`). */
export const VAULT_LINK_SPEC = spec({ endpoints: { vaultRead: hubLinkSpec.endpoints.vaultRead } });

/** How often the vault trims its audit and looks for values due to be replaced. */
const SWEEP_EVERY = 86_400_000;

/** The vault module's factory. Other modules are read inside its methods, never while it is built. */
export const vaultModule: ModuleFactory<'vault'> = ({ hub, hubActor, vaultGuard }) => {
  const guard = vaultGuard ?? new VaultGuard({ minLength: hub.settings.vaultEnv.FNLOOM_VAULT_MIN_NEEDLE });
  const service = new StoreVaultService({
    store: hub.store, people: new PeopleRules({ store: hub.store, capabilities: hub.capabilities }), secrets: () => hub.api.secrets, guard, clock: () => hub.clock(), log: hub.log, bus: hub.bus, settings: hub.settings.vaultEnv, hubActor,
    check: (type, value) => hub.catalog.check(HUB_SYSTEM, type, value),
    notify: (input) => hub.chat.notifications.notify(input),
    resolveNotices: (key, outcome) => hub.chat.notifications.resolveKeyed('vault', key, outcome),
  });
  const stops: Array<() => void> = [];
  let sweeper: NodeJS.Timeout | undefined;
  /** A saved or declared fn's needs make their entries (pending), owned by whoever saved it. */
  const fnNeeds = async (fns: readonly FnRecord[]): Promise<void> => {
    for (const fn of fns) {
      const needs = fn.decl.needs ?? [];
      if (needs.length === 0) continue;
      await service.ensureNeeds(needs, { fn: fn.name, owner: fn.addedBy ?? hubActor });
    }
  };
  return {
    services: service,
    hooks: {
      work: {
        up: async () => {
          await service.load();
          // the fns stored before this start that need entries (a hub that had none, or entries removed meanwhile)
          for await (const fn of hub.catalog.eachFn({})) { if ((fn.decl.needs ?? []).length > 0) await fnNeeds([fn]); }
          stops.push(hub.bus.subscribe('catalog.changed', ({ fns, added }) => {
            const changed = new Set(added);
            fnNeeds(fns.filter((fn) => changed.has(fn.name))).catch((error: unknown) => { hub.log.error('vault.needs.failed', {}, error); });
          }));
          // a system's own needs (`Manifest.vault`) once it connects, owned by the hub (its admins)
          stops.push(hub.bus.subscribe('system.status', async ({ system, status }) => {
            if (status !== 'connected') return;
            const needs = (await hub.catalog.manifest(system))?.vault ?? [];
            if (needs.length > 0) await service.ensureNeeds(needs, { system, owner: hubActor });
          }));
          sweeper = setInterval(() => { service.sweep().catch((error: unknown) => { hub.log.warn('vault.sweep.failed', {}, error); }); }, SWEEP_EVERY);
          sweeper.unref();
        },
        pre: () => {
          for (const stop of stops.splice(0)) stop();
          clearInterval(sweeper);
          return Promise.resolve();
        },
      },
    },
    linkPlugins: [plugin({ name: 'vault', spec: VAULT_LINK_SPEC }).handlers(() => ({
      vaultRead: async ({ data, link }) => {
        if (data.run !== undefined) {
          const run = await hub.store.table('runs').get(data.run);
          if (run === undefined || !runIsOf(run, link)) throw reject(403, 'NOT_YOUR_RUN', `run ${data.run} is not ${instanceLabel(link)}'s`);
          if (isSettled(run.status)) throw reject(403, 'RUN_SETTLED', `run ${data.run} has settled`);
        }
        const grants = await hub.link.grants.grants(link.system);
        try {
          return await service.read({ system: link.system, grant: grants.vault ?? [], names: data.names, run: data.run, host: data.host });
        } catch (error) {
          if (error instanceof VaultRefused) throw reject(403, `VAULT_${error.code.toUpperCase().replace(/-/g, '_')}`, error.message);
          throw error;
        }
      },
    }))],
  };
};
