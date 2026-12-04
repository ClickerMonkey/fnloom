/**
 * Compaction settings beyond one chat (`core/records/compaction.ts`): a person's own (Settings › Account) and the
 * admin's defaults (Settings › Hub). A chat's own are on the chat (`ThreadStore.setCompactionSettings`). Each is read
 * when its card shows, with what it resolves to under the levels below it.
 */
import type { CompactionSettings, HubCompactionView, MyCompactionView } from '@fnloom/core';
import { shallowRef } from 'vue';
import type { ChatApi } from '../api.ts';
import { Task, type Outcome } from '../../state/loaded.ts';

/** The callers the settings use. */
export type CompactionSettingsApi = Pick<ChatApi, 'myCompaction' | 'setMyCompaction' | 'hubCompaction' | 'setHubCompaction'>;

/** A person's own compaction settings and the admin's defaults. */
export class CompactionSettingsStore {
  readonly #api: CompactionSettingsApi;
  /** Yours, with what they resolve to; undefined until read. */
  readonly mine = shallowRef<MyCompactionView | undefined>(undefined);
  /** The admin's, with the hub's defaults under them; undefined until read. */
  readonly hub = shallowRef<HubCompactionView | undefined>(undefined);
  readonly savingMine = new Task();
  readonly savingHub = new Task();

  constructor(api: CompactionSettingsApi) {
    this.#api = api;
  }

  /** Read yours (a failure leaves the card waiting). */
  async loadMine(): Promise<void> {
    try { this.mine.value = await this.#api.myCompaction.call({}); } catch { /* the card says it is loading */ }
  }

  /** Read the admin's. */
  async loadHub(): Promise<void> {
    try { this.hub.value = await this.#api.hubCompaction.call({}); } catch { /* the card says it is loading */ }
  }

  /** Save yours; `null` (or nothing set) goes back to the hub's. */
  async setMine(value: CompactionSettings | null): Promise<Outcome<MyCompactionView>> {
    const outcome = await this.savingMine.run(() => this.#api.setMyCompaction.call({ value: value ?? {} }), "Couldn't save your compaction settings.");
    if (outcome.ok) { this.mine.value = outcome.value; }
    return outcome;
  }

  /** Save the admin's (admins); `null` goes back to the hub's defaults. */
  async setHub(value: CompactionSettings | null): Promise<Outcome<HubCompactionView>> {
    const outcome = await this.savingHub.run(() => this.#api.setHubCompaction.call({ value: value ?? {} }), "Couldn't save the hub's compaction settings.");
    if (outcome.ok) { this.hub.value = outcome.value; }
    return outcome;
  }
}
