/**
 * The index's embedders (an admin setting for the whole hub): the document and query pair, read with every embedder,
 * the spaces and the pools, and saved after the hub's checks.
 */
import type { EmbedderChoice, EmbedderView } from '@fnloom/core';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import { Problem } from '../../state/problems.ts';
import type { AdminApi } from '../api.ts';

type EmbedderApi = Pick<AdminApi, 'embedder' | 'setEmbedder'>;

/** The embedder setting. */
export class EmbedderStore {
  readonly #api: EmbedderApi;
  readonly setting = new Loaded<EmbedderView>();
  readonly saving = new Task();

  constructor(api: EmbedderApi) {
    this.#api = api;
  }

  async load(quiet = false): Promise<void> {
    await this.setting.load(() => this.#api.embedder.call({}), "Couldn't load the search model.", quiet);
  }

  /** Save the pair; the hub's refusal (a pair that isn't one space, say) is the problem. */
  async save(value: EmbedderChoice): Promise<Outcome<EmbedderView>> {
    const result = await this.saving.run(async () => {
      const answer = await this.#api.setEmbedder.call(value);
      if (!('options' in answer)) { throw new Problem(answer.problem); }
      return answer;
    }, "Couldn't save the search model.");
    if (result.ok) { this.setting.set(result.value); }
    return result;
  }
}
