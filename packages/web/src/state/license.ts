/**
 * Settings › License: the license entered on this hub, what its issuer offers for it, and installing that. Loaded when
 * the section opens; while the hub starts again after an install, it asks again every few seconds.
 */
import type { HubLicenseView, LicenseReleasesView } from '@fnloom/core';
import { shallowRef } from 'vue';
import type { LicenseApi } from '../api/license.ts';
import { Task, type Outcome } from './loaded.ts';

/** The License section's state. */
export class LicenseStore {
  readonly #api: LicenseApi;
  readonly view = shallowRef<HubLicenseView | undefined>(undefined);
  readonly releases = shallowRef<LicenseReleasesView | undefined>(undefined);
  readonly loading = new Task();
  readonly acting = new Task();
  readonly finding = new Task();

  constructor(api: LicenseApi) {
    this.#api = api;
  }

  async load(): Promise<Outcome<HubLicenseView>> {
    const outcome = await this.loading.run(() => this.#api.hubLicense.call({}), "Couldn't read the license.");
    if (outcome.ok) this.view.value = outcome.value;
    return outcome;
  }

  async #act(call: () => Promise<HubLicenseView>, problem: string): Promise<Outcome<HubLicenseView>> {
    const outcome = await this.acting.run(call, problem);
    if (outcome.ok) this.view.value = outcome.value;
    return outcome;
  }

  enter(license: string): Promise<Outcome<HubLicenseView>> {
    this.releases.value = undefined;
    return this.#act(() => this.#api.enterHubLicense.call({ license }), "Couldn't enter the license.");
  }

  remove(): Promise<Outcome<HubLicenseView>> {
    this.releases.value = undefined;
    return this.#act(() => this.#api.removeHubLicense.call({}), "Couldn't remove the license.");
  }

  check(): Promise<Outcome<HubLicenseView>> { return this.#act(() => this.#api.checkHubLicense.call({}), "Couldn't check the license."); }
  install(version?: string): Promise<Outcome<HubLicenseView>> { return this.#act(() => this.#api.installHubExtension.call(version === undefined ? {} : { version }), "Couldn't install it."); }
  restart(): Promise<Outcome<HubLicenseView>> { return this.#act(() => this.#api.restartHub.call({}), "Couldn't start the hub again."); }

  async findReleases(): Promise<void> {
    const outcome = await this.finding.run(() => this.#api.hubLicenseReleases.call({}), "Couldn't ask the license's issuer.");
    if (outcome.ok) this.releases.value = outcome.value;
  }
}
