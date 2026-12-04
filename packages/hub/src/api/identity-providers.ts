/**
 * Identity providers: the ways people sign in and are provisioned, registered in one place. The public one is
 * `password` (local sign-in, the web API's `signIn`, with the break-glass rule). An extension adds others
 * (`HubExtension.identityProviders`): OpenID Connect, SAML, a directory's provisioning (SCIM). A provider:
 *
 * - answers its own HTTP routes (a start and a callback, a SAML assertion consumer, SCIM endpoints);
 * - signs a person in through the authenticator's `signInWith` (it names the person in one store transaction; the hub
 *   opens the session, refusing anyone the hub's people rules keep out), then hands the session to the browser with
 *   `handoffs.issue` (the sign-in page swaps the one-time code for the tokens, `redeemSignIn`);
 * - offers buttons on the sign-in page (`options`), and may take over sign-in (`takesOverPasswords`): then only the
 *   hub's owner signs in with a password, as break-glass.
 *
 * Provisioning endpoints go in its routes or in an API slice (`HubExtension.apiSlices`). A provider with a capability
 * is left out while it is off.
 */
import type { Logger } from '@ayepi/log';
import type { Capabilities, CapabilityName, SignInOption } from '@fnloom/core';
import type { HubSettings } from '../boot/env.ts';
import type { HubStore } from '../store/index.ts';
import type { SignInHandoffs } from './handoff.ts';
import type { Authenticator } from './index.ts';
import type { FileRoute } from './serve.ts';

/** What a provider is made with. */
export interface IdentityContext {
  /** Signs the person a provider's link names in (`signInWith`). */
  readonly auth: Pick<Authenticator, 'signInWith'>;
  /** Hands a finished sign-in to the browser that started it. */
  readonly handoffs: Pick<SignInHandoffs, 'issue'>;
  readonly store: HubStore;
  readonly log: Logger;
  readonly clock: () => number;
  /** The hub's settings (`FNLOOM_URL` is where a provider sends people back to). */
  readonly settings: HubSettings;
  /** What this hub may do. */
  readonly capabilities: Capabilities;
  /** The extension's own settings, by slice name (empty for the hub's own providers). */
  readonly extensionSettings: Readonly<Record<string, object>>;
}

/** One way to sign in or be provisioned. */
export interface IdentityProvider {
  /** Its name, unique: `password`, `oidc`, `saml`. */
  readonly name: string;
  /** The capability it needs; left out while it is off. Absent: always on. */
  readonly capability?: CapabilityName;
  /** The HTTP routes it answers outside the web API (a start, a callback, provisioning). */
  readonly routes?: readonly FileRoute[];
  /** The buttons it puts on the sign-in page, read each time the page asks. */
  options?(): readonly SignInOption[];
  /** Whether it takes over sign-in now: then only the hub's owner signs in with a password (break-glass). */
  takesOverPasswords?(): boolean;
}

/** Makes a provider. */
export type IdentityProviderFactory = (context: IdentityContext) => IdentityProvider;

/** The local sign-in: email and password (`HubAuthenticator.signIn`, served by the web API's auth slice). */
export const passwordProvider: IdentityProvider = { name: 'password' };

/** The identity providers, in the order they were added. */
export class IdentityProviders {
  readonly #providers: IdentityProvider[] = [];
  readonly #has: (capability: CapabilityName) => boolean;

  constructor(providers: readonly IdentityProvider[] = [], has: (capability: CapabilityName) => boolean = () => true) {
    this.#has = has;
    for (const provider of providers) this.add(provider);
  }

  /** Add a provider; refused for a taken name. One whose capability is off is kept but not served. */
  add(provider: IdentityProvider): void {
    if (this.#providers.some((one) => one.name === provider.name)) throw new Error(`an identity provider named ${provider.name} is already registered`);
    this.#providers.push(provider);
  }

  /** The providers that are on. */
  list(): readonly IdentityProvider[] {
    return this.#providers.filter((one) => one.capability === undefined || this.#has(one.capability));
  }

  /** Every route of the providers that are on, in order. */
  routes(): readonly FileRoute[] {
    return this.list().flatMap((one) => one.routes ?? []);
  }

  /** The sign-in page's buttons, from the providers that are on, in order. */
  options(): SignInOption[] {
    return this.list().flatMap((one) => [...(one.options?.() ?? [])]);
  }

  /** Whether a provider that is on takes over sign-in. */
  takesOverPasswords(): boolean {
    return this.list().some((one) => one.takesOverPasswords?.() === true);
  }

  /** A provider's label for an account linked through it (the account page), else its id. */
  label(provider: string): string {
    return this.options().find((option) => option.id === provider)?.label ?? provider;
  }
}
