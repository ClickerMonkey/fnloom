/**
 * Finishing a sign-in that happened somewhere else (an identity provider's redirect back to the hub), in the browser
 * that started it. The provider's route signs the person in (`Authenticator.signInWith`), then `issue` keeps the tokens
 * under a one-time code and answers where to send the browser: the sign-in page with the code in the URL fragment,
 * which never reaches a server, plus a signed httpOnly cookie on the redeem endpoint's path carrying the code's hash.
 * The page swaps the code for the tokens at once (`redeemSignIn`, `redeem` here): it works once, for `HANDOFF_TTL`, and
 * only with that cookie, so a code someone else got from their own sign-in can't sign this browser in as them (login
 * CSRF). Identity providers get this through their context (`IdentityContext.handoffs`).
 */
import { SIGN_IN_HANDOFF_COOKIE, SIGN_IN_HANDOFF_KEY, type Tokens } from '@fnloom/core';
import { z } from 'zod';
import { API_PREFIX } from './http.ts';
import { randomSecret, sameText, sha256Url, SignedPayloads } from './signed.ts';

/** How long the sign-in page has to swap a hand-off code for tokens. */
export const HANDOFF_TTL = 60_000;

/** The redeem endpoint's path (`redeemSignIn` under the web API), which the hand-off cookie is scoped to. */
export const SIGN_IN_REDEEM_PATH = `${API_PREFIX}/redeemSignIn`;

/** A cookie a route sets: httpOnly and `SameSite=Lax` always. */
export interface RouteCookie {
  readonly name: string;
  readonly value: string;
  readonly path: string;
  /** Seconds. */
  readonly maxAge: number;
  readonly secure: boolean;
}

/** A `Set-Cookie` value for a route's cookie. */
export function setCookie(cookie: RouteCookie): string {
  return `${cookie.name}=${encodeURIComponent(cookie.value)}; Path=${cookie.path}; Max-Age=${cookie.maxAge}; HttpOnly; SameSite=Lax${cookie.secure ? '; Secure' : ''}`;
}

/** A `Set-Cookie` value that clears a cookie on a path. */
export function clearCookie(name: string, path: string): string {
  return `${name}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Lax`;
}

/** A path in this app to go to after signing in, never another site. */
export function safeNext(next: string | undefined | null): string | undefined {
  return next !== undefined && next !== null && /^\/(?![/\\])/.test(next) ? next : undefined;
}

/** The sign-in page, with a problem to show and where to go after. */
export function signInPage(query: { readonly problem?: string | undefined; readonly next?: string | undefined }): string {
  const params = new URLSearchParams();
  const next = safeNext(query.next);
  if (next !== undefined) params.set('next', next);
  if (query.problem !== undefined) params.set('problem', query.problem);
  const written = params.toString();
  return written === '' ? '/sign-in' : `/sign-in?${written}`;
}

/** A hand-off cookie's payload: the hash of the code it lets this browser redeem. */
const Handoff = z.object({ h: z.string() });

/** Where a finished sign-in sends the browser, and the cookie that binds its code to it. */
export interface IssuedHandoff {
  readonly location: string;
  readonly cookie: RouteCookie;
}

/** The sign-ins waiting for their page to redeem them. */
export class SignInHandoffs {
  readonly #clock: () => number;
  readonly #signed: SignedPayloads;
  readonly #secure: boolean;
  /** Finished sign-ins waiting for their page to redeem them, by the code's hash. */
  readonly #waiting = new Map<string, { readonly tokens: Tokens; readonly until: number }>();

  /** `hubUrl` (`FNLOOM_URL`) says whether the cookie is `Secure`; `key` signs it (a fresh random one when not given). */
  constructor(options: { readonly clock: () => number; readonly hubUrl: string; readonly key?: Buffer }) {
    this.#clock = options.clock;
    this.#signed = new SignedPayloads(options.clock, options.key);
    this.#secure = options.hubUrl.startsWith('https:');
  }

  /** Keep a finished sign-in's tokens under a new one-time code: where to send the browser, and the cookie to set. */
  issue(tokens: Tokens, next?: string): IssuedHandoff {
    const code = randomSecret(32);
    const until = this.#clock() + HANDOFF_TTL;
    this.#prune();
    this.#waiting.set(sha256Url(code), { tokens, until });
    return {
      location: `${signInPage({ next })}#${new URLSearchParams({ [SIGN_IN_HANDOFF_KEY]: code }).toString()}`,
      cookie: { name: SIGN_IN_HANDOFF_COOKIE, value: this.#signed.sign({ h: sha256Url(code) }, until), path: SIGN_IN_REDEEM_PATH, maxAge: Math.ceil(HANDOFF_TTL / 1000), secure: this.#secure },
    };
  }

  /**
   * Swap a hand-off code for its sign-in's tokens, once, given the hand-off cookie set in this browser. Undefined for
   * a code that is unknown, spent, expired, or doesn't match the cookie (or there is none).
   */
  redeem(code: string, cookie: string | undefined): Tokens | undefined {
    this.#prune();
    const bound = this.#signed.read(Handoff, cookie);
    const hash = sha256Url(code);
    if (bound === undefined || !sameText(bound.h, hash)) return undefined;
    const kept = this.#waiting.get(hash);
    this.#waiting.delete(hash);
    return kept?.tokens;
  }

  /** Drop hand-offs no longer redeemable. */
  #prune(): void {
    const now = this.#clock();
    for (const [hash, kept] of this.#waiting) { if (kept.until <= now) this.#waiting.delete(hash); }
  }
}
