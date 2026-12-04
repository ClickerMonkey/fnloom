/**
 * The password sign-in's limits and the proxies in front of the hub (Settings › Hub, admins): how many tries the hub
 * takes per email and per address, and how many proxies say where a request comes from. Writes go through one `Task`,
 * and read the settings again.
 */
import type { ProxyTrust, SignInLimits } from '@fnloom/core';
import { Loaded, Task, type Outcome } from '../../state/loaded.ts';
import type { AdminApi } from '../api.ts';

/** The callers the card uses. */
export type SignInLimitsApi = Pick<AdminApi, 'signInLimits' | 'setSignInLimits' | 'setProxyTrust'>;

/** The limits and the proxy setting. */
export class SignInLimitsStore {
  readonly #api: SignInLimitsApi;
  readonly settings = new Loaded<{ readonly limits: SignInLimits; readonly proxy: ProxyTrust }>();
  readonly save = new Task();

  constructor(api: SignInLimitsApi) {
    this.#api = api;
  }

  /** Fetch them (quietly when shown already). */
  load(): Promise<void> {
    return this.settings.load(() => this.#api.signInLimits.call({}), 'Couldn’t load the sign-in limits.', this.settings.value.value !== undefined);
  }

  /** How many password sign-ins the hub takes. */
  async setLimits(limits: SignInLimits): Promise<Outcome<SignInLimits>> {
    const done = await this.save.run(() => this.#api.setSignInLimits.call(limits), 'Couldn’t save the sign-in limits.');
    if (done.ok) void this.load();
    return done;
  }

  /** How many proxies in front of the hub say where requests come from. */
  async setProxy(trust: ProxyTrust): Promise<Outcome<ProxyTrust>> {
    const done = await this.save.run(() => this.#api.setProxyTrust.call(trust), 'Couldn’t save the proxy setting.');
    if (done.ok) void this.load();
    return done;
  }
}
