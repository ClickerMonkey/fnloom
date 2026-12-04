/**
 * Workers (an admin page for the whole hub): whether heavy work goes to the launcher's workers, the workers connected
 * now, the work queue, and how responsive the hub has been. The page reloads it every few seconds while open.
 */
import type { WorkersSetting, WorkersView } from '@fnloom/core';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import type { AdminApi } from '../api.ts';

type WorkersApi = Pick<AdminApi, 'workers' | 'setWorkers'>;

/** The Workers page's state. */
export class WorkersStore {
  readonly #api: WorkersApi;
  readonly view = new Loaded<WorkersView>();
  readonly saving = new Task();

  constructor(api: WorkersApi) {
    this.#api = api;
  }

  async load(quiet = false): Promise<void> {
    await this.view.load(() => this.#api.workers.call({}), "Couldn't load the workers.", quiet);
  }

  /** Switch handing heavy work to workers on or off; answers the page as it stands after. */
  async save(value: WorkersSetting): Promise<Outcome<WorkersView>> {
    const result = await this.saving.run(() => this.#api.setWorkers.call(value), "Couldn't save the workers setting.");
    if (result.ok) { this.view.set(result.value); }
    return result;
  }
}
