/**
 * The first part of setting up local search, from Admin › Models › Search meaning: the Ollama system added to this hub
 * (an instance the hub runs from its bundled systems, managing an Ollama it installs only once an admin approves) and
 * approved to go live (the admin's approval of what it can do, as on its review page). Its own page does the rest.
 */
import { MAIN_INSTANCE, SystemName, type SystemReview } from '@fnloom/core';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import { Problem } from '../../state/problems.ts';
import type { AdminApi } from '../api.ts';
import { OLLAMA_SETUP_CONFIG, OLLAMA_SYSTEM_NAME, ollamaStage, type OllamaStage } from '../logic/embedders.ts';

type LocalSearchApi = Pick<AdminApi, 'system' | 'systemReview' | 'addInstance' | 'goLive'>;

/** Where the Ollama system is, and its review once it has paired. */
export interface OllamaSystemState {
  readonly stage: OllamaStage;
  readonly review: SystemReview | undefined;
}

const SYSTEM = SystemName.parse(OLLAMA_SYSTEM_NAME);

/** The Ollama system's way onto the hub. */
export class LocalSearchStore {
  readonly #api: LocalSearchApi;
  readonly state = new Loaded<OllamaSystemState>();
  readonly acting = new Task();

  constructor(api: LocalSearchApi) {
    this.#api = api;
  }

  /** Read where it is (a system the hub doesn't know, or not paired yet, is refused: absent, or no review). */
  async load(quiet = false): Promise<void> {
    await this.state.load(async () => {
      const system = await this.#api.system.call({ system: SYSTEM }).catch(() => undefined);
      const review = system === undefined ? undefined : await this.#api.systemReview.call({ system: SYSTEM }).catch(() => undefined);
      return { stage: ollamaStage(system?.status, review?.stage), review };
    }, "Couldn't read the Ollama system.", quiet);
  }

  /** Add it: the hub installs it from its bundled systems and starts it (it installs nothing itself yet). */
  async add(): Promise<Outcome<void>> {
    const result = await this.acting.run(async () => {
      await this.#api.addInstance.call({ system: SYSTEM, instance: MAIN_INSTANCE, description: 'Ollama on this machine, for local search', config: OLLAMA_SETUP_CONFIG });
    }, "Couldn't add the Ollama system.");
    await this.load(true);
    return result;
  }

  /** Approve it to go live with everything it declares, as reviewed (refused if its contract moved since). */
  async approve(): Promise<Outcome<void>> {
    const review = this.state.value.value?.review;
    const result = await this.acting.run(async () => {
      if (review === undefined) { throw new Problem('The Ollama system has not connected yet.'); }
      await this.#api.goLive.call({ system: SYSTEM, hash: review.manifest.hash, off: [] });
    }, "Couldn't approve the Ollama system.");
    await this.load(true);
    return result;
  }
}
