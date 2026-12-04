/**
 * The Storage panel's state: one instance's store (`systemStore`): what it holds, where it lives, its state, size,
 * tables, migrations, snapshots, backups and its move, and whether the hub is holding calls to it. While the store is
 * on its way (preparing, migrating, a move going on) it is read again every few seconds, so the panel follows it to
 * ready, done or failed.
 *
 * Moving it (`systemStoreMove`), answering a move waiting on runs still going (`systemStoreMoveAnswer`) and deleting
 * a backup (`systemStoreBackupDelete`) are tasks here; each reads the store again after.
 */
import type { InstanceName, StoreBackupId, StoreMove, StoreMoveAnswer, StorePlacementInput, StoreView, SystemName } from '@fnloom/core';
import { ref } from 'vue';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import type { AdminApi } from '../api.ts';

type StorageApi = Pick<AdminApi, 'systemStore' | 'systemStoreMove' | 'systemStoreMoveAnswer' | 'systemStoreBackupDelete'>;

/** How often a store on its way is read again. */
export const STORAGE_FOLLOW_MS = 2_000;

/** Whether a move is still going (not done or failed). */
export function moving(move: StoreMove | undefined): boolean {
  return move !== undefined && move.phase !== 'done' && move.phase !== 'failed';
}

/** Whether a store is still on its way to ready, done or failed (and so worth reading again soon). */
export function settling(view: StoreView | undefined): boolean {
  const state = view?.status?.state;
  return view?.holding === true || state === 'preparing' || state === 'migrating' || state === 'moving' || moving(view?.move);
}

/** One instance's store, for the Storage panel. */
export class StorageStore {
  readonly #api: StorageApi;
  readonly view = new Loaded<StoreView>();
  readonly moveTask = new Task();
  readonly answering = new Task();
  readonly deleting = new Task();
  /** What the last backup deleted left to say (an external one's tables are still in their schema). */
  readonly deletedNote = ref('');
  #target: { system: SystemName; instance: InstanceName | undefined } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(api: StorageApi) {
    this.#api = api;
  }

  /** Read the store of `system` (its default instance unless `instance`); `quiet` keeps the loading state off. */
  async open(system: SystemName, instance?: InstanceName, quiet = false): Promise<void> {
    const changed = this.#target?.system !== system || this.#target.instance !== instance;
    if (changed) { this.close(); }
    this.#target = { system, instance };
    await this.view.load(() => this.#api.systemStore.call({ system, ...(instance === undefined ? {} : { instance }) }), "Couldn't read its storage.", quiet && !changed);
    this.#follow();
  }

  /** Read it again now. */
  async refresh(): Promise<void> {
    if (this.#target !== undefined) { await this.open(this.#target.system, this.#target.instance, true); }
  }

  /** Start moving the store to `to`; the move then shows on the view, followed until it is done or failed. */
  async move(to: StorePlacementInput): Promise<Outcome<StoreMove>> {
    const target = this.#target;
    if (target === undefined) { return { ok: false, problem: 'No store is open.' }; }
    const result = await this.moveTask.run(() => this.#api.systemStoreMove.call({ ...this.#ref(), to }), "Couldn't start the move.");
    if (result.ok) { this.#withMove(result.value); }
    void this.refresh();
    return result;
  }

  /** Answer a move waiting on runs still going: cancel them, or keep waiting. */
  async answer(answer: StoreMoveAnswer): Promise<Outcome<StoreMove>> {
    const result = await this.answering.run(() => this.#api.systemStoreMoveAnswer.call({ ...this.#ref(), answer }), "Couldn't answer the move.");
    if (result.ok) { this.#withMove(result.value); }
    void this.refresh();
    return result;
  }

  /** Delete one backup; an external one only leaves the list, and `deletedNote` says so. */
  async deleteBackup(backup: StoreBackupId): Promise<boolean> {
    this.deletedNote.value = '';
    const result = await this.deleting.run(() => this.#api.systemStoreBackupDelete.call({ ...this.#ref(), backup }), "Couldn't delete that backup.");
    if (!result.ok) { return false; }
    this.deletedNote.value = result.value.note ?? '';
    const view = this.view.value.value;
    if (view !== undefined) { this.view.set({ ...view, backups: view.backups.filter((b) => b.id !== backup) }); }
    void this.refresh();
    return true;
  }

  /** Stop following it (the panel closed). */
  close(): void {
    if (this.#timer !== undefined) { clearTimeout(this.#timer); }
    this.#timer = undefined;
    this.#target = undefined;
    this.deletedNote.value = '';
    this.view.reset();
  }

  #ref(): { system: SystemName; instance?: InstanceName } {
    const target = this.#target;
    if (target === undefined) { throw new Error('no store is open'); }
    return { system: target.system, ...(target.instance === undefined ? {} : { instance: target.instance }) };
  }

  /** Show a move's latest state at once, before the store is read again. */
  #withMove(move: StoreMove): void {
    const view = this.view.value.value;
    if (view !== undefined) { this.view.set({ ...view, move }); }
    this.#follow();
  }

  #follow(): void {
    if (this.#timer !== undefined) { clearTimeout(this.#timer); }
    this.#timer = undefined;
    if (this.#target === undefined || !settling(this.view.value.value)) { return; }
    this.#timer = setTimeout(() => { void this.refresh(); }, STORAGE_FOLLOW_MS);
  }
}
