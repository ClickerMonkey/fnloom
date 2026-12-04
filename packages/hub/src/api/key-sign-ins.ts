/**
 * Key sign-ins: how an extension lets automation call the hub's web API with a long-lived key instead of a person's
 * sign-in (`HubExtension.keySignIns`). A request whose `Authorization: Bearer <key>` starts with a key sign-in's
 * `prefix` is never read as a JWT: the key sign-in checks the key (`verify`) and answers who it is for and what it may
 * call, or nothing (refused, 401). The hub then runs the call as that account, as it runs a person's.
 *
 * What the hub promises: a key goes only to the key sign-in whose prefix it has, and only while that sign-in's
 * capability is on (off, the key is refused); a key is read only from the `Authorization` header, never from a URL;
 * a call outside the key's `scopes` is refused (403) before any handler runs, and so is any call of the sign-in slice
 * (signing in, refreshing, making the first admin, redeeming a sign-in: a key never makes sign-in tokens); the account
 * is read again from the hub's own records on every call, so one turned off (or kept out on a hub for one person) is
 * refused and a changed role applies at once; the client's address is passed in, for the key sign-in's own records. How keys are made, kept (hashed), shown once, revoked and counted is the extension's.
 */
import type { CapabilityName, UserView } from '@fnloom/core';

/** Who a key is for and what it may call. */
export interface KeyCredential {
  /** The account the calls run as. */
  readonly user: UserView;
  /**
   * The web API endpoints it may call, by name, with `*` for any part (`runs`, `audit*`, `*`). A call to any other is
   * refused before it runs.
   */
  readonly scopes: readonly string[];
  /** The key's id (never the key), for logs. */
  readonly key: string;
}

/** What a key sign-in is told about the request a key came with. */
export interface KeyRequest {
  /** The client's address. */
  readonly from?: string | undefined;
  /** The endpoint it calls. */
  readonly endpoint: string;
}

/** One way keys sign in. */
export interface KeySignIn {
  /** Its name, for logs. */
  readonly name: string;
  /** The keys it checks start with this (`fls_`): at least 3 characters, letters, digits and `_`, ending in `_`. */
  readonly prefix: string;
  /** Keys are taken only while this capability is on. */
  readonly capability: CapabilityName;
  /** Check a key: who it is for and what it may call, or undefined to refuse it. */
  verify(key: string, request: KeyRequest): Promise<KeyCredential | undefined>;
}

/** A key prefix: letters and digits ending in `_`, never starting with `ey` (every JWT does), so a JWT can never have one. */
export const KEY_PREFIX = /^(?![Ee][Yy])[A-Za-z][A-Za-z0-9]{1,15}_$/;

/** Whether an endpoint name is in a key's scopes. */
export function inScopes(scopes: readonly string[], endpoint: string): boolean {
  return scopes.some((scope) => {
    const pattern = scope.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${pattern}$`).test(endpoint);
  });
}

/** The key sign-ins extensions added, with the prefixes checked unique. */
export class KeySignIns {
  readonly #all: readonly KeySignIn[];
  readonly #has: (name: CapabilityName) => boolean;

  constructor(all: readonly KeySignIn[], has: (name: CapabilityName) => boolean) {
    for (const one of all) {
      if (!KEY_PREFIX.test(one.prefix)) throw new Error(`key sign-in ${one.name}: its prefix ${one.prefix} must be letters and digits ending in _`);
    }
    const prefixes = all.map((one) => one.prefix);
    const clash = prefixes.find((prefix, i) => prefixes.some((other, j) => j !== i && (other.startsWith(prefix) || prefix.startsWith(other))));
    if (clash !== undefined) throw new Error(`key sign-ins: two use the prefix ${clash}`);
    this.#all = all;
    this.#has = has;
  }

  /** The key sign-in a bearer token is for (by its prefix), or undefined for any other token (a JWT). */
  for(token: string): KeySignIn | undefined {
    return this.#all.find((one) => token.startsWith(one.prefix));
  }

  /** Whether that key sign-in may take keys now. */
  on(one: KeySignIn): boolean {
    return this.#has(one.capability);
  }

  /** How many there are. */
  get size(): number {
    return this.#all.length;
  }
}

/** No key sign-ins. */
export const NO_KEY_SIGN_INS = new KeySignIns([], () => false);
