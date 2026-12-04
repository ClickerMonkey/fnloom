/**
 * Remote state for a page, written once for the web app and the systems' pages alike:
 * - `Loaded<T>`: one thing fetched, with its loading and problem state; a newer load wins over an older one.
 * - `Task`: something done (a save, an approval), with busy and problem state, answering whether it worked.
 * Failures become one plain sentence (`problemText`).
 */
import { computed, ref, shallowRef, type Ref } from 'vue';
import { problemText } from './problems.ts';

/** What doing a task came to: its value, or why it failed in words. */
export type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/** A loaded thing, with its loading and problem state. */
export class Loaded<T> {
  readonly value = shallowRef<T | undefined>(undefined);
  readonly loading = ref(false);
  readonly problem = ref('');
  #generation = 0;

  /** Fetch it. `quiet` keeps the loading state off (a refresh in the background). */
  async load(fetch: () => Promise<T>, failure: string, quiet = false): Promise<void> {
    const generation = ++this.#generation;
    if (!quiet) { this.loading.value = true; }
    this.problem.value = '';
    try {
      const value = await fetch();
      if (generation === this.#generation) { this.value.value = value; }
    } catch (error) {
      if (generation === this.#generation) { this.problem.value = problemText(error, failure); }
    } finally {
      if (generation === this.#generation) { this.loading.value = false; }
    }
  }

  /** Change the value in place (a live update, or the answer of a save). */
  set(value: T): void {
    this.value.value = value;
  }

  reset(): void {
    this.#generation++;
    this.value.value = undefined;
    this.loading.value = false;
    this.problem.value = '';
  }
}

/** Something done, with busy and problem state. */
export class Task {
  readonly #running = ref(0);
  /** Whether it is running now. */
  readonly busy = computed(() => this.#running.value > 0);
  /** Why the last run failed; '' when it worked. */
  readonly problem: Ref<string> = ref('');

  async run<R>(work: () => Promise<R>, failure: string): Promise<Outcome<R>> {
    this.#running.value++;
    this.problem.value = '';
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      const problem = problemText(error, failure);
      this.problem.value = problem;
      return { ok: false, problem };
    } finally {
      this.#running.value--;
    }
  }
}
