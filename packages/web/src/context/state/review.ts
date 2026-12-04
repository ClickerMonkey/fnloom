/**
 * Context as questions on the Context page: how many items have each status and each asker
 * (the list's filter counts), statuses set in bulk (approve, hide, restore, confirm removal, with an optional reason),
 * the Review queue with its counts (what each person decides: a manager its groups, an owner their own items) and what they do there (merge, not a duplicate), and the admin's
 * setting for what new context from systems and resources starts as. Each change answers whether it worked and reloads
 * what it touched; `changed` (a live context event) reloads the counts and the queue quietly.
 */
import type {
  ContextMergeArgs, ContextMergeResult, ContextNotDuplicateArgs, ContextReviewPage, ContextStatusArgs, ContextStatusResult, NewContextStatus, NewContextStatusView,
} from '@fnloom/core';
import { ref } from 'vue';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import type { ContextApi } from '../api/context.ts';
import { countsOf } from '../logic/review.ts';

/** The callers Review uses. */
export type ReviewApi = Pick<ContextApi, 'values' | 'setStatus' | 'review' | 'merge' | 'notDuplicate' | 'newStatus' | 'setNewStatus'>;

/** The most entries Review shows at once. */
export const REVIEW_PAGE = 100;

/** The Context page's statuses, Review and setting. */
export class ContextReviewStore {
  readonly #api: ReviewApi;
  /** How many items the person may see have each status, by status. */
  readonly statusCounts = new Loaded<ReadonlyMap<string, number>>();
  /** How many have each asker, by asker. */
  readonly askerCounts = new Loaded<ReadonlyMap<string, number>>();
  /** The Review queue and its counts: what this person decides (a manager's groups, their own items). */
  readonly queue = new Loaded<ContextReviewPage>();
  readonly setting = new Loaded<NewContextStatusView>();
  readonly acting = new Task();
  readonly saving = new Task();
  /** The entry being acted on (its kind and item), so only its buttons spin. */
  readonly busyKey = ref('');
  /** The groups Review keeps to (the group shown and those under it); every group when undefined. */
  readonly groups = ref<readonly string[] | undefined>(undefined);

  constructor(api: ReviewApi) {
    this.#api = api;
  }

  /** Load what the page shows: the counts and Review (what the person decides) for everyone, and the setting for an admin. */
  async load(admin: boolean): Promise<void> {
    await Promise.all([this.loadCounts(false), this.loadQueue(false), ...(admin ? [this.setting.load(() => this.#api.newStatus.call({}), "Couldn't load the setting.")] : [])]);
  }

  /** The status and asker counts. */
  async loadCounts(quiet = true): Promise<void> {
    await Promise.all([
      this.statusCounts.load(async () => countsOf(await this.#api.values.call({ list: 'contexts', field: 'status', limit: 20 })), "Couldn't count the statuses.", quiet),
      this.askerCounts.load(async () => countsOf(await this.#api.values.call({ list: 'contexts', field: 'askedBy', limit: 20 })), "Couldn't count who asked.", quiet),
    ]);
  }

  /** The Review queue. */
  async loadQueue(quiet = true): Promise<void> {
    const groups = this.groups.value;
    await this.queue.load(() => this.#api.review.call({ limit: REVIEW_PAGE, ...(groups === undefined ? {} : { groups: [...groups] }) }), "Couldn't load Review.", quiet);
  }

  /** Something changed: the counts and Review again in the background. */
  changed(): void {
    void this.loadCounts();
    void this.loadQueue();
  }

  /** Approve, hide, restore or confirm the removal of items, with an optional reason. */
  async setStatus(args: ContextStatusArgs, key = ''): Promise<Outcome<ContextStatusResult>> {
    return this.#act(key, () => this.#api.setStatus.call(args), "Couldn't change those items.");
  }

  /** Keep one item of a duplicate pair; the other's links move to it and it is hidden. */
  async merge(args: ContextMergeArgs, key = ''): Promise<Outcome<ContextMergeResult>> {
    return this.#act(key, () => this.#api.merge.call(args), "Couldn't merge them.");
  }

  /** The two items are not duplicates: the flag goes, and the pair is never flagged again. */
  async notDuplicate(args: ContextNotDuplicateArgs, key = ''): Promise<Outcome<boolean>> {
    return this.#act(key, async () => (await this.#api.notDuplicate.call(args)).ok, "Couldn't clear that flag.");
  }

  /** Change what new context from systems and resources starts as. */
  async saveSetting(value: NewContextStatus): Promise<Outcome<NewContextStatusView>> {
    const result = await this.saving.run(() => this.#api.setNewStatus.call({ value }), "Couldn't change the setting.");
    if (result.ok) { this.setting.set(result.value); }
    return result;
  }

  async #act<R>(key: string, work: () => Promise<R>, failure: string): Promise<Outcome<R>> {
    this.busyKey.value = key;
    const result = await this.acting.run(work, failure);
    this.busyKey.value = '';
    if (result.ok) { await Promise.all([this.loadCounts(), this.loadQueue()]); }
    return result;
  }
}
