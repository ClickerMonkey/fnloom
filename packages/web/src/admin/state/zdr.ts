/**
 * Zero data retention (an admin setting for the whole hub): whether every model call must keep no data at its
 * provider, and the models the hub is set to use that can't (each with where it is used and the models page query
 * that opens it). Turning it on rebuilds the hub's AI, so the model lists are loaded again after.
 */
import type { ZdrSetting, ZdrView } from '@fnloom/core';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import type { AdminApi } from '../api.ts';

type ZdrApi = Pick<AdminApi, 'zdr' | 'setZdr'>;

/** The zero data retention setting. */
export class ZdrStore {
  readonly #api: ZdrApi;
  readonly setting = new Loaded<ZdrView>();
  readonly saving = new Task();

  constructor(api: ZdrApi) {
    this.#api = api;
  }

  async load(quiet = false): Promise<void> {
    await this.setting.load(() => this.#api.zdr.call({}), "Couldn't load the zero data retention setting.", quiet);
  }

  /** Save the setting; answers what was stored, with the models in use that can't keep it. */
  async save(value: ZdrSetting): Promise<Outcome<ZdrView>> {
    const result = await this.saving.run(() => this.#api.setZdr.call(value), "Couldn't save the zero data retention setting.");
    if (result.ok) { this.setting.set(result.value); }
    return result;
  }
}
