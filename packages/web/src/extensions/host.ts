/**
 * Loading extensions at start: the app asks the hub which extensions are active (`GET /api/extensions`), imports each
 * one's web bundle (an ES module the hub serves from the extension's package, on the hub's own address) and calls its
 * `register(api)`; what it registers joins the registry and its pages join the router.
 *
 * A hub without extensions answers 404 (or lists none): nothing loads and the capabilities are the public build's. A
 * bundle that fails (it won't import, has no `register`, throws, or clashes with a page) adds nothing: the failure is
 * logged and shown to admins, and the rest of the app carries on. A hub that wants a signed-in person for the list
 * (401) is asked again once someone signs in.
 */
import type { AppPartComponents, HubClient, SharedComponents } from '@fnloom/sdk';
import { extensionCaller } from './call.ts';
import { watch, type WatchSource } from 'vue';
import type { Router } from 'vue-router';
import { ROUTES } from '../app/routes.ts';
import type { Stores } from '../state/stores.ts';
import type { RegisterExtension } from './api.ts';
import { CapabilitySet, capabilitiesOf } from './capabilities.ts';
import type { Extensions } from './registry.ts';
import { ExtensionsResponse, HubCapabilities, readExtensions, type ExtensionListing } from './schema.ts';

/** Where the hub lists its extensions (anyone may read it). */
export const EXTENSIONS_PATH = '/api/extensions';

/** Where the hub says what it may do, with its notices for admins (signed in). */
export const CAPABILITIES_PATH = '/api/hubCapabilities';

/** What loading needs. */
export interface ExtensionsHostDeps {
  /** The page's origin; the list and the bundles must be on it. */
  readonly origin: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** The signed-in person's access token ('' when signed out). */
  readonly token: () => string;
  /** Import a bundle by its URL (`import(url)`). */
  readonly importer: (url: string) => Promise<unknown>;
  /** Share the app's Vue and SDK with bundles, before the first one loads. */
  readonly prepare: () => Promise<void>;
  /** What bundles get. */
  readonly stores: Stores;
  readonly hub: HubClient;
  /** Log a failure (to the console and the hub's log of the person). */
  readonly log: (error: unknown, where: string) => void;
}

/** How a load went: no extensions, loaded (some bundles may still have failed), the list wanted a signed-in person, or the list couldn't be read. */
export type LoadOutcome = 'none' | 'loaded' | 'unauthorized' | 'unavailable';

/** What the admin's notice calls the list itself when it can't be read. */
export const LIST_FAILURE = 'the extension list';

/** A bundle's `register`: its named export, or its default export when that is a function. */
function registerOf(loaded: unknown): RegisterExtension | undefined {
  if (typeof loaded !== 'object' || loaded === null) { return undefined; }
  const named: unknown = Reflect.get(loaded, 'register');
  const fallback: unknown = Reflect.get(loaded, 'default');
  const found = typeof named === 'function' ? named : typeof fallback === 'function' ? fallback : undefined;
  if (found === undefined) { return undefined; }
  return async (api) => { await Reflect.apply(found, loaded, [api]); };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Loads the hub's extensions into a registry and their pages into the router. */
export class ExtensionsHost {
  readonly #extensions: Extensions;
  readonly #router: Router;
  readonly #deps: ExtensionsHostDeps;
  #components: Promise<SharedComponents & AppPartComponents> | undefined;
  #prepared: Promise<void> | undefined;
  #last: LoadOutcome | undefined;

  constructor(extensions: Extensions, router: Router, deps: ExtensionsHostDeps) {
    this.#extensions = extensions;
    this.#router = router;
    this.#deps = deps;
  }

  /** How the last load went. */
  get last(): LoadOutcome | undefined {
    return this.#last;
  }

  /** Read the list and load every bundle not loaded yet. Never throws. */
  async load(): Promise<LoadOutcome> {
    this.#last = await this.#load();
    return this.#last;
  }

  /** Load, waiting at most `ms` (the app starts anyway; what loads later still joins). */
  async loadWithin(ms: number): Promise<LoadOutcome | 'late'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => { resolve('late'); }, ms); });
    try {
      return await Promise.race([this.load(), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Once someone signs in: load again when the hub wanted a signed-in person for the list, else read the hub's whole
   * capability set and notices (which need a signed-in person). Returns the function that stops.
   */
  followSignIn(signedIn: WatchSource<boolean>): () => void {
    return watch(signedIn, (isIn) => {
      if (!isIn) { return; }
      if (this.#last === 'unauthorized') { void this.load(); } else if (this.#last === 'loaded' || this.#last === 'none') { void this.#readCapabilities(); }
    });
  }

  #get(path: string): Promise<Response> {
    const access = this.#deps.token();
    return this.#deps.fetch(`${this.#deps.origin}${path}`, { headers: { accept: 'application/json', ...(access === '' ? {} : { authorization: `Bearer ${access}` }) } });
  }

  /**
   * The hub's whole capability set and notices, when someone is signed in and the hub has them; otherwise the set the
   * list gave stays. Never throws.
   */
  async #readCapabilities(): Promise<void> {
    if (this.#deps.token() === '') { return; }
    try {
      const response = await this.#get(CAPABILITIES_PATH);
      if (response.status === 404 || response.status === 401 || response.status === 403) { return; }
      if (!response.ok) { throw new Error(`the hub answered ${response.status} for its capabilities`); }
      const view = HubCapabilities.parse(await response.json());
      this.#extensions.report(new CapabilitySet(view.capabilities, view.seats), view.notices);
    } catch (error) {
      this.#deps.log(error, 'extensions');
    }
  }

  async #load(): Promise<LoadOutcome> {
    let response: Response;
    try {
      response = await this.#get(EXTENSIONS_PATH);
    } catch (error) {
      this.#deps.log(error, 'extensions');
      return 'unavailable';
    }
    if (response.status === 404) { await this.#readCapabilities(); return 'none'; }
    if (response.status === 401 || response.status === 403) { return 'unauthorized'; }
    if (!response.ok) {
      this.#deps.log(new Error(`the hub answered ${response.status} for its extensions`), 'extensions');
      return 'unavailable';
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (error) {
      this.#deps.log(error, 'extensions');
      this.#extensions.fail(LIST_FAILURE, 'The hub’s answer wasn’t readable.');
      return 'unavailable';
    }
    const parsed = ExtensionsResponse.safeParse(body);
    if (!parsed.success) {
      this.#deps.log(parsed.error, 'extensions');
      this.#extensions.fail(LIST_FAILURE, 'The hub’s answer wasn’t in the expected shape.');
      return 'unavailable';
    }
    const listed = readExtensions(parsed.data);
    this.#extensions.report(capabilitiesOf(listed), listed.notices);
    // the hub's own set wins when it can be read (signed in), before any bundle registers against it
    if (listed.capabilities === undefined) { await this.#readCapabilities(); }
    const todo = listed.extensions.filter((extension) => extension.webBundle !== undefined && !this.#extensions.names.includes(extension.name));
    let added = false;
    // one at a time, in the hub's order, so the order things register in is the same on every load
    for (const extension of todo) {
      added = await this.#loadOne(extension) || added;
    }
    // a page that just arrived may be the one the address asked for
    if (added && this.#router.currentRoute.value.name === ROUTES.notFound) {
      await this.#router.replace(this.#router.currentRoute.value.fullPath).catch(() => undefined);
    }
    return listed.extensions.length === 0 ? 'none' : 'loaded';
  }

  /** Load one bundle; true when it added routes. */
  async #loadOne(extension: ExtensionListing): Promise<boolean> {
    try {
      const url = new URL(extension.webBundle ?? '', `${this.#deps.origin}/`);
      if (url.origin !== new URL(this.#deps.origin).origin) { throw new Error(`its bundle (${url.href}) isn't on the hub's address`); }
      this.#prepared ??= this.#deps.prepare();
      await this.#prepared;
      const register = registerOf(await this.#deps.importer(url.href));
      if (register === undefined) { throw new Error('its bundle has no register function'); }
      const staging = this.#extensions.stage(extension.name);
      // the app's own components, the ones system pages get, loaded with the first bundle
      this.#components ??= import('../system-pages/shared.ts').then((shared) => ({ ...shared.SHARED_COMPONENTS, ...shared.APP_PART_COMPONENTS }));
      const { stores } = this.#deps;
      const call = extensionCaller({ origin: this.#deps.origin, fetch: this.#deps.fetch, token: this.#deps.token, recover: () => stores.keeper.recover() });
      await register(this.#extensions.api(staging, extension, { stores, hub: this.#deps.hub, call, components: await this.#components }));
      const routes = this.#extensions.commit(staging, (path) => this.#taken(path));
      for (const route of routes) {
        if (route.parent === undefined) { this.#router.addRoute(route.record); } else { this.#router.addRoute(route.parent, route.record); }
      }
      return routes.length > 0;
    } catch (error) {
      this.#deps.log(error, `extension ${extension.name}`);
      this.#extensions.fail(extension.name, message(error));
      return false;
    }
  }

  /** Whether the app already answers a path (with a page or a redirect): anything but the not-found page. */
  #taken(path: string): boolean {
    return this.#router.resolve(path).name !== ROUTES.notFound;
  }
}
