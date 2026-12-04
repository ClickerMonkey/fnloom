/**
 * A system store's backups, and what happens to a store when its instance is removed.
 *
 * - **Backups** are the old copies moves leave (`moves.ts`), and the stores of instances removed with "keep it". Each
 *   instance's are listed on its row (`InstanceStore.backups`), and stay until the admin deletes them:
 *   - on the hub: the file in `<stores>/<system>/backups/<instance>/` (or, for a kept store, the store's own file);
 *   - with the system: the file in `<data>/store/backups/` (or, for a kept store, the `<data>/store` folder), deleted
 *     by the system over its link, or by the hub itself when it installed the instance and knows its data folder;
 *   - external: the tables left in their schema. **The hub never drops an external database**: deleting one only
 *     takes it off the list, and the admin drops the tables themselves when they want them gone.
 * - **Removal** asks whether to keep the store (the default) or delete it:
 *   - keep: nothing is touched, and the store is listed as an orphaned backup. When the same system and instance is
 *     installed or paired again with the same placement, its store opens there and picks it up again (reattached,
 *     `SystemStores.report`); until then the admin can delete it;
 *   - delete: the hub's file (with its snapshots and backups) or the system's `store` folder goes. An external store's
 *     connection is forgotten and its tables are left where they are.
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { reject } from '@ayepi/core';
import type { Peer } from '@ayepi/core';
import type { Logger } from '@ayepi/log';
import { localStorePaths } from '@fnloom/sdk/server';
import {
  instanceLabel,
  type ActorId, type InstanceRecord, type InstanceRef, type Manifest, type StoreBackup, type StoreBackupId, type SystemLinkSpec, type SystemName,
} from '@fnloom/core';
import type { ConfigVault } from '../link/config-secrets.ts';
import type { SystemStoreHost } from './host.ts';
import { newestFirst, placementOf, shownPlacement } from './service.ts';

/** What the backups service is built from. */
export interface StoreBackupsOptions {
  readonly host: SystemStoreHost;
  readonly catalog: { manifest(system: SystemName): Promise<Pick<Manifest, 'store'> | undefined> };
  readonly instances: {
    get(ref: InstanceRef): Promise<InstanceRecord | undefined>;
    of(system: SystemName): Promise<readonly InstanceRecord[]>;
    sync(ref: InstanceRef, change: (record: InstanceRecord) => InstanceRecord): Promise<InstanceRecord>;
  };
  readonly links: { connection(system: SystemName, instance?: InstanceRecord['instance']): { readonly peer: Pick<Peer<SystemLinkSpec>, 'call'> } | undefined };
  readonly vault: () => Pick<ConfigVault, 'remove'>;
  readonly log: Logger;
  readonly clock: () => number;
}

/** What deleting a backup did, in plain words when there is something to say. */
export interface BackupDeleted {
  readonly deleted: true;
  /** For an external backup: its tables are still in their schema. */
  readonly note?: string;
}

/** The note an external store's tables get: the hub never drops them. */
function externalNote(backup: Pick<StoreBackup, 'where'>): string | undefined {
  return backup.where.placement === 'external'
    ? `The hub never drops an external database: the tables are still in schema ${backup.where.schema} of the ${backup.where.engine} database; drop them there when you want them gone.`
    : undefined;
}

/** A store's backups, and its fate when its instance is removed. */
export class StoreBackups {
  readonly #options: StoreBackupsOptions;

  constructor(options: StoreBackupsOptions) {
    this.#options = options;
  }

  /** One instance's backups, or every instance's of a system (removed ones too), newest first. */
  async list(system: SystemName, instance?: InstanceRecord['instance']): Promise<StoreBackup[]> {
    const { instances } = this.#options;
    const rows = instance === undefined ? await instances.of(system) : [await instances.get({ system, instance })].filter((r) => r !== undefined);
    if (instance !== undefined && rows.length === 0) { throw reject(404, 'NOT_FOUND', `no instance ${instanceLabel({ system, instance })}`); }
    return newestFirst(rows.flatMap((row) => row.store?.backups ?? []));
  }

  /** Delete one backup (see the module comment): an external one only leaves the list. */
  async remove(ref: InstanceRef, id: StoreBackupId, by: ActorId): Promise<BackupDeleted> {
    const record = await this.#options.instances.get(ref);
    const backup = record?.store?.backups?.find((b) => b.id === id);
    if (record === undefined || backup === undefined) { throw reject(404, 'NO_BACKUP', `${instanceLabel(ref)} has no backup ${id}`); }
    if (backup.orphaned) {
      await this.#deleteStore(record);
    } else if (backup.where.placement === 'hub') {
      await this.#options.host.deleteBackup(ref, backup.id);
    } else if (backup.where.placement === 'system') {
      await this.#deleteWithSystem(record, { what: 'backup', backup: backup.id });
    }
    await this.#options.instances.sync(ref, (row) => {
      const left = (row.store?.backups ?? []).filter((b) => b.id !== id);
      if (row.store === undefined) { return row; }
      return { ...row, store: { ...row.store, backups: left } };
    });
    this.#options.log.info('stores.backup-deleted', { system: ref.system, instance: ref.instance, backup: id, where: backup.where.placement, orphaned: backup.orphaned, by });
    const note = externalNote(backup);
    return note === undefined ? { deleted: true } : { deleted: true, note };
  }

  /**
   * What happens to an instance's store as it is removed: kept (listed as an orphaned backup, picked up again when the
   * instance comes back) or deleted. Run while the instance is still connected, so a store with the system can be
   * deleted by the system itself. Nothing happens for a system without a store.
   */
  async release(ref: InstanceRef, keep: boolean, by: ActorId): Promise<void> {
    if ((await this.#options.catalog.manifest(ref.system))?.store === undefined) { return; }
    const record = await this.#options.instances.get(ref);
    if (record === undefined) { return; }
    const placement = placementOf(record);
    if (keep) {
      const where = shownPlacement(placement);
      const at = this.#options.clock();
      const bytes = placement.placement === 'hub' ? (await this.#options.host.info(ref)).bytes : undefined;
      const kept: StoreBackup = {
        id: `kept-${at}`, system: ref.system, instance: ref.instance, where, at, reason: 'removed', orphaned: true, ...(bytes === undefined ? {} : { bytes }),
      };
      await this.#options.instances.sync(ref, (row) => ({
        ...row, store: { ...row.store, placement, backups: [...(row.store?.backups ?? []).filter((b) => !b.orphaned), kept] },
      }));
      this.#options.log.info('stores.kept', { system: ref.system, instance: ref.instance, placement: placement.placement, by });
      return;
    }
    await this.#deleteStore(record);
    // every copy of it goes too: the hub's backups went with its file, the system's with its store folder
    await this.#options.instances.sync(ref, (row) => ({ ...row, store: { placement: { placement: 'system' }, ...(row.store?.status === undefined ? {} : { status: row.store.status }) } }));
    this.#options.log.warn('stores.deleted', { system: ref.system, instance: ref.instance, placement: placement.placement, by });
  }

  /** Delete an instance's store where it is: the hub's file, the system's folder, or (external) forget its connection. */
  async #deleteStore(record: InstanceRecord): Promise<void> {
    const ref: InstanceRef = { system: record.system, instance: record.instance };
    const placement = placementOf(record);
    // the hub's copies go in every case: its file (if it kept one) with its snapshots and backups
    await this.#options.host.removeStore(ref);
    if (placement.placement === 'system') {
      await this.#deleteWithSystem(record, { what: 'store' });
    } else if ((record.store?.backups ?? []).some((b) => b.where.placement === 'system')) {
      // old copies a move left with the system go with its store folder; one out of reach is only logged, since the
      // store itself is gone
      await this.#deleteWithSystem(record, { what: 'store' }).catch((error: unknown) => {
        this.#options.log.warn('stores.system-backups-left', { system: ref.system, instance: ref.instance, error: error instanceof Error ? error.message : String(error) });
      });
    }
    if (placement.placement === 'external') { await this.#options.vault().remove(placement.connection.$secret).catch(() => undefined); }
  }

  /**
   * Delete a store's files with the system: by the system over its link when it is connected, else by the hub when it
   * installed the instance (it knows the data folder); otherwise refused, since only the system's machine has them.
   */
  async #deleteWithSystem(record: InstanceRecord, what: { what: 'store' } | { what: 'backup'; backup: StoreBackupId }): Promise<void> {
    const connection = this.#options.links.connection(record.system, record.instance);
    if (connection !== undefined) {
      await connection.peer.call('storeDiscard', what);
      return;
    }
    const data = record.dirs?.data;
    if (data === undefined) {
      throw reject(409, 'SYSTEM_OFFLINE', `${instanceLabel(record)} keeps its store on its own machine and isn't connected: connect it, then delete this again`);
    }
    const paths = localStorePaths(data);
    await rm(what.what === 'store' ? paths.dir : join(paths.backups, what.backup), { recursive: true, force: true });
  }
}
