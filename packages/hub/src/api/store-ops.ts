/**
 * A system store's admin operations, shared by the web endpoints (`systemStore`, `systemStoreMove`, ...) and the hub's
 * admin fns (`hub/system_store`, `hub/system_store_move`, ...): the store view, moving a store, the move's state and
 * the answer about runs still going, and the store's backups.
 *
 * An instance left out means the system's default instance, except for the backups list, which then lists every
 * instance's (removed ones too, since a removed instance's kept store is listed there).
 */
import { reject } from '@ayepi/core';
import {
  MAIN_INSTANCE,
  type ActorId, type InstanceName, type InstanceRef, type StoreBackup, type StoreBackupId, type StoreMove, type StoreMoveAnswer, type StoreMoveRuns,
  type StorePlacementInput, type StoreView, type SystemName,
} from '@fnloom/core';
import type { HubServices } from '../boot/index.ts';
import { defaultInstanceOf } from '../link/status.ts';
import { allRows } from '../store/rows.ts';
import type { BackupDeleted } from '../stores/backups.ts';

/** What the store operations use of the hub: its store, and the few calls they make of the stores, moves and backups. */
export interface StoreOpsHub {
  readonly store: HubServices['store'];
  readonly link: {
    readonly stores: Pick<HubServices['link']['stores'], 'view'>;
    readonly moves: Pick<HubServices['link']['moves'], 'start' | 'state' | 'answer'>;
    readonly storeBackups: Pick<HubServices['link']['storeBackups'], 'list' | 'remove'>;
  };
}

/** The instance asked for, else the system's default instance. */
export async function storeInstance(hub: Pick<HubServices, 'store'>, system: SystemName, instance: InstanceName | undefined): Promise<InstanceRef> {
  if (instance !== undefined) { return { system, instance }; }
  const [record, rows] = await Promise.all([hub.store.table('systems').get(system), allRows(hub.store.table('instances'), { where: { system } })]);
  if (record === undefined) { throw reject(404, 'NOT_FOUND', `no system ${system}`); }
  return { system, instance: defaultInstanceOf(record, rows) ?? MAIN_INSTANCE };
}

/** The store operations over the hub's services. */
export function storeOps(hub: StoreOpsHub) {
  const { stores, moves, storeBackups } = hub.link;
  return {
    /** One instance's store: what it holds, where, how it stands, its backups and its move. */
    view: async (data: { system: SystemName; instance?: InstanceName | undefined }): Promise<StoreView> => stores.view(await storeInstance(hub, data.system, data.instance)),
    /** Start moving one instance's store. */
    move: async (data: { system: SystemName; instance?: InstanceName | undefined; to: StorePlacementInput; runs?: StoreMoveRuns | undefined }, by: ActorId): Promise<StoreMove> =>
      moves.start(await storeInstance(hub, data.system, data.instance), data.to, data.runs ?? 'ask', by),
    /** The instance's current or last move. */
    moveState: async (data: { system: SystemName; instance?: InstanceName | undefined }): Promise<{ move?: StoreMove }> => {
      const move = moves.state(await storeInstance(hub, data.system, data.instance));
      return move === undefined ? {} : { move };
    },
    /** Answer a move waiting on runs still going. */
    answer: async (data: { system: SystemName; instance?: InstanceName | undefined; answer: StoreMoveAnswer }): Promise<StoreMove> =>
      moves.answer(await storeInstance(hub, data.system, data.instance), data.answer),
    /** One instance's backups, or every instance's of the system. */
    backups: (data: { system: SystemName; instance?: InstanceName | undefined }): Promise<StoreBackup[]> => storeBackups.list(data.system, data.instance),
    /** Delete one backup. */
    backupDelete: async (data: { system: SystemName; instance?: InstanceName | undefined; backup: StoreBackupId }, by: ActorId): Promise<BackupDeleted> =>
      storeBackups.remove(await storeInstance(hub, data.system, data.instance), data.backup, by),
  };
}
