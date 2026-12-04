/**
 * The web app's extension registry: what loaded extensions added (pages, admin pages, Settings sections, People tabs,
 * slot components), the capabilities the hub reported, its notices, and the bundles that failed to load. It is reactive,
 * so the nav, the slots and the tabs follow it; with nothing registered every page is exactly as it was.
 *
 * Registration is staged: a bundle's `register` adds to a `Staging`, which checks ids as they come, and `commit` then
 * checks paths against the app's routes (`taken`) and adds everything at once, or nothing.
 */
import type { AppPartComponents, HubClient, SharedComponents } from '@fnloom/sdk';
import { defineAsyncComponent, shallowRef, type Component } from 'vue';
import type { RouteComponent, RouteRecordRaw } from 'vue-router';
import { ADMIN_GROUPS, type AdminGroupId, type AdminNavExtras } from '../admin/logic/nav.ts';
import type { NavExtras } from '../app/nav.ts';
import { ROUTES } from '../app/routes.ts';
import type { Stores } from '../state/stores.ts';
import { pageIcon } from '../system-pages/logic.ts';
import type { IconName } from '../ui/index.ts';
import type {
  Contribution, ExtensionAdminPage, ExtensionContextTab, ExtensionPage, ExtensionPeopleTab, ExtensionSettingsSection, PageKind, PageSource, SlotEntry, SlotName, WebExtensionApi,
} from './api.ts';
import { SLOT_NAMES } from './api.ts';
import { personalCapabilities, type CapabilityView } from './capabilities.ts';
import type { ExtensionNotice } from './schema.ts';

/** An id: lower case letters, digits and dashes (it may be part of a URL). */
const ID = /^[a-z0-9][a-z0-9-]*$/;

/** The route name of an extension's page: `extension:<extension>:<kind>:<id>`. */
export function extensionRouteName(extension: string, kind: PageKind, id: string): string {
  return `extension:${extension}:${kind}:${id}`;
}

/** What the registration API is made over: the app's stores, its typed client, the bundle's `call` and the app's components. */
export interface ApiContext {
  readonly stores: Stores;
  readonly hub: HubClient;
  readonly call: WebExtensionApi['call'];
  readonly components: SharedComponents & AppPartComponents;
}

/** One contribution as registered: whose it is, its route name (pages), and when it came (for ordering ties). */
export interface Registered<T> {
  readonly extension: string;
  readonly item: T;
  readonly routeName: string;
  /** The full path its route answers (pages only; '' for slot entries). */
  readonly path: string;
  readonly seq: number;
}

/** Everything registered, by kind. */
export interface Contributions {
  readonly pages: readonly Registered<ExtensionPage>[];
  readonly admin: readonly Registered<ExtensionAdminPage>[];
  readonly settings: readonly Registered<ExtensionSettingsSection>[];
  readonly people: readonly Registered<ExtensionPeopleTab>[];
  readonly context: readonly Registered<ExtensionContextTab>[];
  readonly slots: Readonly<Partial<Record<SlotName, readonly Registered<SlotEntry>[]>>>;
}

const EMPTY: Contributions = { pages: [], admin: [], settings: [], people: [], context: [], slots: {} };

/** A bundle that couldn't be loaded or registered, for the admin's notice. */
export interface ExtensionFailure {
  readonly extension: string;
  readonly problem: string;
}

/** A route for the router: top-level, or under the admin area (`parent`). */
export interface ExtensionRoute {
  readonly parent: typeof ROUTES.adminArea | undefined;
  readonly record: RouteRecordRaw;
}

/** Sort by `order` (default 0), then by when registered. */
function ordered<T extends Contribution>(list: readonly Registered<T>[]): Registered<T>[] {
  return [...list].sort((a, b) => (a.item.order ?? 0) - (b.item.order ?? 0) || a.seq - b.seq);
}

/** A page's component for the router: the component, or its loader (the router takes a module's default). */
function routeComponent(source: PageSource): RouteComponent | (() => Promise<RouteComponent>) {
  return source.load ?? source.component;
}

/** A component drawn inside a page (a Settings section, a People tab): the component, or an async one over its loader. */
export function inlineComponent(source: PageSource): Component {
  return source.load === undefined ? source.component : defineAsyncComponent(source.load);
}

/** Paths the hub answers itself (the API, files, systems' and extensions' bundles, the socket, sign-in redirects), never a page's. */
const SERVER_PATHS = /^\/(api|_files|clients|extensions|ws|auth|connect\/callback|manifest\.webmanifest)(\/|$)/;

/** Whether a path has a parameter a link would have to fill (`:id`, not `:id?` or `:rest*`). */
const REQUIRED_PARAM = /:[A-Za-z_]\w*(\([^)]*\))?(?![?*])/;

/** What one bundle registers before it is committed. Each `add` checks its contribution and throws when it can't be added. */
export class Staging {
  readonly extension: string;
  readonly #seq: () => number;
  readonly #added: { pages: Registered<ExtensionPage>[]; admin: Registered<ExtensionAdminPage>[]; settings: Registered<ExtensionSettingsSection>[]; people: Registered<ExtensionPeopleTab>[] }
    = { pages: [], admin: [], settings: [], people: [] };
  readonly #slots = new Map<SlotName, Registered<SlotEntry>[]>();
  readonly #context: Registered<ExtensionContextTab>[] = [];

  constructor(extension: string, seq: () => number) {
    this.extension = extension;
    this.#seq = seq;
  }

  #check(kind: string, item: Contribution & { readonly component?: unknown; readonly load?: unknown }, taken: readonly { readonly item: Contribution }[]): void {
    if (!ID.test(item.id)) { throw new Error(`${kind} id "${item.id}" must be lower case letters, digits and dashes`); }
    if (taken.some((other) => other.item.id === item.id)) { throw new Error(`${kind} "${item.id}" is registered twice`); }
    if (typeof item.component !== 'object' && typeof item.component !== 'function' && typeof item.load !== 'function') {
      throw new Error(`${kind} "${item.id}" has no component`);
    }
  }

  #registered<T>(kind: PageKind, item: T & Contribution, path: string): Registered<T> {
    return { extension: this.extension, item, routeName: extensionRouteName(this.extension, kind, item.id), path, seq: this.#seq() };
  }

  addPage(page: ExtensionPage): void {
    this.#check('page', page, this.#added.pages);
    if (!page.path.startsWith('/') || page.path.startsWith('//')) { throw new Error(`page "${page.id}": its path must start with one /`); }
    if (SERVER_PATHS.test(page.path)) { throw new Error(`page "${page.id}": ${page.path} is one the hub answers itself`); }
    if (page.nav !== undefined && REQUIRED_PARAM.test(page.path)) { throw new Error(`page "${page.id}": a page in the sidebar needs a path without required parameters`); }
    this.#added.pages.push(this.#registered('page', page, page.path));
  }

  addAdminPage(page: ExtensionAdminPage): void {
    this.#check('admin page', page, this.#added.admin);
    if (page.path === '' || page.path.startsWith('/')) { throw new Error(`admin page "${page.id}": its path is under /admin/, without a leading /`); }
    if (page.nav !== undefined && REQUIRED_PARAM.test(page.path)) { throw new Error(`admin page "${page.id}": a page in the admin nav needs a path without required parameters`); }
    // an unknown group (a bundle built against another version) gives the entry its own group
    const group = page.nav?.group !== undefined && ADMIN_GROUPS.includes(page.nav.group) ? page.nav.group : undefined;
    const item: ExtensionAdminPage = page.nav === undefined ? page : {
      ...page, nav: { label: page.nav.label, ...(page.nav.icon === undefined ? {} : { icon: page.nav.icon }), ...(group === undefined ? {} : { group }) },
    };
    this.#added.admin.push(this.#registered('admin', item, `/admin/${page.path}`));
  }

  addSettingsSection(section: ExtensionSettingsSection): void {
    this.#check('settings section', section, this.#added.settings);
    this.#added.settings.push(this.#registered('settings', section, `/settings/${section.id}`));
  }

  addPeopleTab(tab: ExtensionPeopleTab): void {
    this.#check('people tab', tab, this.#added.people);
    this.#added.people.push(this.#registered('people', tab, `/admin/people/${tab.id}`));
  }

  addContextTab(tab: ExtensionContextTab): void {
    this.#check('context tab', tab, this.#context);
    this.#context.push({ extension: this.extension, item: tab, routeName: '', path: '', seq: this.#seq() });
  }

  addToSlot(slot: SlotName, entry: SlotEntry): void {
    if (!SLOT_NAMES.some((name) => name === slot)) { throw new Error(`there is no slot "${slot}"`); }
    const list = this.#slots.get(slot) ?? [];
    this.#check(`slot ${slot} entry`, entry, list);
    list.push({ extension: this.extension, item: entry, routeName: '', path: '', seq: this.#seq() });
    this.#slots.set(slot, list);
  }

  /** What was staged, its pages first. */
  get added(): Contributions {
    return { ...this.#added, context: [...this.#context], slots: Object.fromEntries(this.#slots) };
  }
}

/** The extensions loaded into the app. */
export class Extensions {
  readonly #contributions = shallowRef<Contributions>(EMPTY);
  readonly #capabilities = shallowRef<CapabilityView>(personalCapabilities());
  readonly #notices = shallowRef<readonly ExtensionNotice[]>([]);
  readonly #failures = shallowRef<readonly ExtensionFailure[]>([]);
  readonly #names = new Set<string>();
  #seq = 0;

  /** What this hub may do (the public defaults until the hub says otherwise). */
  get capabilities(): CapabilityView {
    return this.#capabilities.value;
  }

  /** The hub's notices about its extensions (a license that expired), for admins. */
  get notices(): readonly ExtensionNotice[] {
    return this.#notices.value;
  }

  /** The bundles that failed, for admins. */
  get failures(): readonly ExtensionFailure[] {
    return this.#failures.value;
  }

  /** The extensions registered so far. */
  get names(): readonly string[] {
    return [...this.#names];
  }

  /** Set what the hub reported. */
  report(capabilities: CapabilityView, notices: readonly ExtensionNotice[]): void {
    this.#capabilities.value = capabilities;
    this.#notices.value = notices;
  }

  /** Note a bundle that failed. */
  fail(extension: string, problem: string): void {
    this.#failures.value = [...this.#failures.value.filter((failure) => failure.extension !== extension), { extension, problem }];
  }

  /** Start staging one extension's registrations. Throws when that extension is already registered. */
  stage(extension: string): Staging {
    if (this.#names.has(extension)) { throw new Error(`extension "${extension}" is already registered`); }
    return new Staging(extension, () => ++this.#seq);
  }

  /** The registration API over a staging. */
  api(staging: Staging, extension: { readonly name: string; readonly version: string }, context: ApiContext): WebExtensionApi {
    return {
      extension: { name: extension.name, version: extension.version },
      capabilities: this.capabilities,
      stores: context.stores,
      hub: context.hub,
      call: context.call,
      components: context.components,
      addPage: (page) => { staging.addPage(page); },
      addAdminPage: (page) => { staging.addAdminPage(page); },
      addSettingsSection: (section) => { staging.addSettingsSection(section); },
      addPeopleTab: (tab) => { staging.addPeopleTab(tab); },
      addContextTab: (tab) => { staging.addContextTab(tab); },
      addToSlot: (slot, entry) => { staging.addToSlot(slot, entry); },
      routeName: (kind, id) => extensionRouteName(extension.name, kind, id),
    };
  }

  /**
   * Add what a staging holds, leaving out what needs a capability that is off. `taken` says whether a path is one the
   * app already answers; a clash adds nothing and throws. Returns the routes to add to the router.
   */
  commit(staging: Staging, taken: (path: string) => boolean): ExtensionRoute[] {
    const on = <T extends Contribution>(list: readonly Registered<T>[]): Registered<T>[] => list.filter((entry) => entry.item.capability === undefined || this.capabilities.has(entry.item.capability));
    const added = staging.added;
    const pages = on(added.pages);
    const admin = on(added.admin);
    const settings = on(added.settings);
    const people = on(added.people);
    const paths = [...pages, ...admin, ...settings, ...people].map((entry) => entry.path);
    const twice = paths.find((path, at) => paths.indexOf(path) !== at);
    if (twice !== undefined) { throw new Error(`the path ${twice} is registered twice`); }
    const clash = paths.find((path) => taken(path));
    if (clash !== undefined) { throw new Error(`the path ${clash} is already a page`); }
    const now = this.#contributions.value;
    const slots: Partial<Record<SlotName, readonly Registered<SlotEntry>[]>> = { ...now.slots };
    for (const name of SLOT_NAMES) {
      const more = on(added.slots[name] ?? []);
      if (more.length > 0) { slots[name] = [...(slots[name] ?? []), ...more]; }
    }
    this.#contributions.value = {
      pages: [...now.pages, ...pages], admin: [...now.admin, ...admin], settings: [...now.settings, ...settings], people: [...now.people, ...people],
      context: [...now.context, ...on(added.context)], slots,
    };
    this.#names.add(staging.extension);
    return [
      ...pages.map((entry): ExtensionRoute => ({
        parent: undefined,
        record: {
          path: entry.path, name: entry.routeName, component: routeComponent(entry.item),
          meta: { title: entry.item.title, ...(entry.item.admin === true ? { admin: true } : {}), ...(entry.item.public === true ? { public: true } : {}), ...(entry.item.bare === true ? { bare: true } : {}) },
        },
      })),
      ...admin.map((entry): ExtensionRoute => ({ parent: ROUTES.adminArea, record: { path: entry.item.path, name: entry.routeName, component: routeComponent(entry.item), meta: { title: entry.item.title } } })),
      ...people.map((entry): ExtensionRoute => ({ parent: ROUTES.adminArea, record: { path: `people/${entry.item.id}`, name: entry.routeName, component: () => import('../admin/views/PeopleView.vue'), meta: { title: 'People' } } })),
      ...settings.map((entry): ExtensionRoute => ({ parent: undefined, record: { path: entry.path, name: entry.routeName, component: () => import('../pages/SettingsPage.vue'), meta: { title: 'Settings' } } })),
    ];
  }

  /** A slot's components, in order. */
  slot(name: SlotName): Registered<SlotEntry>[] {
    return ordered(this.#contributions.value.slots[name] ?? []);
  }

  /** The Settings sections, in order; admin-only ones for admins. */
  settingsSections(admin: boolean): Registered<ExtensionSettingsSection>[] {
    return ordered(this.#contributions.value.settings).filter((entry) => admin || entry.item.adminOnly !== true);
  }

  /** The People tabs, in order. */
  peopleTabs(): Registered<ExtensionPeopleTab>[] {
    return ordered(this.#contributions.value.people);
  }

  /** The components extensions fill a Context tab with, in order. */
  contextTabs(tab: ExtensionContextTab['tab']): Registered<ExtensionContextTab>[] {
    return ordered(this.#contributions.value.context.filter((entry) => entry.item.tab === tab));
  }

  /** The top-level pages, in order. */
  pages(): Registered<ExtensionPage>[] {
    return ordered(this.#contributions.value.pages);
  }

  /** The admin pages, in order. */
  adminPages(): Registered<ExtensionAdminPage>[] {
    return ordered(this.#contributions.value.admin);
  }

  /** What the sidebar adds: the pages with a nav entry, and the routes under Admin and Settings. */
  nav(): NavExtras {
    const now = this.#contributions.value;
    return {
      entries: this.pages().flatMap((entry) => (entry.item.nav === undefined ? [] : [{
        id: `extension-${entry.extension}-${entry.item.id}`, label: entry.item.nav.label, icon: icon(entry.item.nav.icon), routeName: entry.routeName, adminOnly: entry.item.admin === true,
      }])),
      adminRoutes: [...now.admin, ...now.people].map((entry) => entry.routeName),
      settingsRoutes: now.settings.map((entry) => entry.routeName),
    };
  }

  /** What the admin nav adds: the admin pages with a nav entry on `route`, the People tabs keeping People current, and People left out with none. */
  adminNav(route: { readonly name?: unknown }): AdminNavExtras {
    return {
      entries: this.adminPages().flatMap((entry) => (entry.item.nav === undefined ? [] : [{
        entry: {
          id: `extension-${entry.extension}-${entry.item.id}`, label: entry.item.nav.label, icon: icon(entry.item.nav.icon), to: { name: entry.routeName },
          active: route.name === entry.routeName, count: 0,
        },
        group: entry.item.nav.group satisfies AdminGroupId | undefined,
      }])),
      also: { people: this.#contributions.value.people.map((entry) => entry.routeName) },
      // the People page shows only the tabs extensions add: with none (a hub for one person) it isn't in the nav
      hidden: this.peopleTabs().length === 0 ? ['people'] : [],
    };
  }
}

function icon(name: string | undefined): IconName {
  return pageIcon(name);
}
