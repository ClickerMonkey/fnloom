/**
 * The registration API a web extension gets. An extension's web bundle is an ES module the hub serves from the
 * extension's package; it exports `register(api)` (or a default function of the same shape), which adds what the
 * extension brings: top-level pages (with a sidebar entry), admin pages (with an admin nav entry), Settings sections,
 * People tabs, and components in the named slots of existing pages. Everything one bundle registers is added together
 * or not at all: a clash (a path or id already taken) or a throw in `register` adds nothing and the rest of the app
 * carries on.
 *
 * A bundle keeps `vue` and `@fnloom/sdk` external, the way systems' client builds do: the app shares its own
 * (`shareModules`) before the first bundle loads.
 *
 * Every contribution may name a `capability`: it is added only while that capability is on.
 */
import type { ContextGroupView, ContextScopeQuery } from '@fnloom/core';
import type { AppPartComponents, HubClient, SharedComponents } from '@fnloom/sdk';
import type { Component } from 'vue';
import type { AdminGroupId } from '../admin/logic/nav.ts';
import type { Stores } from '../state/stores.ts';
import type { CapabilityView } from './capabilities.ts';
import type { CallOptions } from './call.ts';

export type { CallOptions } from './call.ts';
export { ExtensionCallError } from './call.ts';

/** A page's component: the component itself, or `load`, which imports it on first visit (`() => import('./Audit.vue')`). */
export type PageSource =
  | { readonly component: Component; readonly load?: undefined }
  | { readonly load: () => Promise<Component | { readonly default: Component }>; readonly component?: undefined };

/** What every contribution has. */
export interface Contribution {
  /** Unique among the extension's contributions of this kind; part of its route name (`extensionRouteName`). */
  readonly id: string;
  /** Where it sits among the others of its kind: lower first, then in the order registered. Default 0. */
  readonly order?: number;
  /** Added only while this capability is on. */
  readonly capability?: string;
}

/** A sidebar entry for a top-level page. Extension entries follow the systems' pages, before Data. */
export interface SidebarItem {
  readonly label: string;
  /** One of the app's icon names; an unknown one shows the default. */
  readonly icon?: string;
}

/** A top-level page (`/audit`, `/audit/:id`). */
export type ExtensionPage = Contribution & PageSource & {
  /** Its path: absolute, and not one an existing page answers (`/chat/x` is the chat's, so it is refused). */
  readonly path: string;
  /** Its name in the tab title. */
  readonly title: string;
  /** Its sidebar entry; none keeps it out of the sidebar (a detail page). */
  readonly nav?: SidebarItem;
  /** Only admins may open it (and see its sidebar entry). */
  readonly admin?: boolean;
  /** Reachable signed out. */
  readonly public?: boolean;
  /** Drawn without the shell's navigation. */
  readonly bare?: boolean;
};

/** An admin nav entry: in one of the admin nav's groups, or a group of its own at the end. */
export interface AdminNavItem {
  readonly label: string;
  readonly icon?: string;
  /** The group it joins (`people`, `rules`, …); none gives it its own group after the hub's. */
  readonly group?: AdminGroupId;
}

/** A page in the admin area (`/admin/<path>`), for admins only. */
export type ExtensionAdminPage = Contribution & PageSource & {
  /** Its path under `/admin/`, without the leading slash (`audit`, `audit/:id`). */
  readonly path: string;
  readonly title: string;
  /** Its admin nav entry; none keeps it out of the nav (a detail page). */
  readonly nav?: AdminNavItem;
};

/** A Settings section (`/settings/<id>`), a tab after the app's own. */
export type ExtensionSettingsSection = Contribution & PageSource & {
  readonly label: string;
  /** Where its settings apply, under the page's title ("These apply to everyone on this hub."). */
  readonly description: string;
  /** Only admins see it. */
  readonly adminOnly?: boolean;
};

/** A tab on the admin People page (`/admin/people/<id>`); the page shows only these (a hub for one person has none). */
export type ExtensionPeopleTab = Contribution & PageSource & {
  readonly label: string;
  readonly icon?: string;
};

/**
 * A tab of the Context page an extension fills (`tab`): `contributors` (who adds context and how good it is) or
 * `sources`. Its component gets `{ group, scope }`: the group shown (undefined for every group) and the scope its
 * reads take (`ContextScopeQuery`: the group, and whether only its own items). The page decides when the tab shows
 * (by the person's level); without an extension's component the open app says what the tab would hold.
 */
export type ExtensionContextTab = Contribution & PageSource & {
  readonly tab: 'contributors' | 'sources';
};

/** The props a context tab's component gets. */
export interface ContextTabProps {
  readonly group: ContextGroupView | undefined;
  readonly scope: ContextScopeQuery;
}

/** The named places in existing pages where an extension draws a component, with the props each passes. */
export interface SlotProps {
  /** The end of Settings › Hub (admins). */
  'settings.hub': Record<string, never>;
  /** The end of Settings › Account. */
  'settings.account': Record<string, never>;
  /** Settings › License, under the license entered (admins): an extension's own view of its license. */
  'settings.license': Record<string, never>;
  /** The top of the admin area, under its nav: notices and banners. */
  'admin.top': Record<string, never>;
  /** The People page, under its tabs' content. */
  'people.page': { readonly tab: string };
  /** The Context group dialog, after its rules (who views, adds, manages). */
  'context.group-dialog': { readonly group: ContextGroupView | undefined; readonly parent: ContextGroupView | undefined };
}

/** A slot's name. */
export type SlotName = keyof SlotProps;

/** The slots, in a list (for checks). */
export const SLOT_NAMES = ['settings.hub', 'settings.account', 'settings.license', 'admin.top', 'people.page', 'context.group-dialog'] as const satisfies readonly SlotName[];

/** A component in a slot; it gets the slot's props (`SlotProps`). */
export interface SlotEntry extends Contribution {
  readonly component: Component;
}

/** The kinds of contribution that are pages, each with its own route. */
export type PageKind = 'page' | 'admin' | 'settings' | 'people';

/** What a bundle's `register` gets. */
export interface WebExtensionApi {
  /** The extension being registered, as the hub listed it. */
  readonly extension: { readonly name: string; readonly version: string };
  /** What this hub may do. */
  readonly capabilities: CapabilityView;
  /** The app's stores (the session, toasts, the admin store, …). */
  readonly stores: Stores;
  /** The hub client, typed by the hub's own web API. */
  readonly hub: HubClient;
  /**
   * Call an endpoint of the hub's web API by name, as the signed-in person: the extension's own slice, which `hub`
   * doesn't know. Over HTTP (`POST /api/<endpoint>` with `body` as JSON, or `GET`); an expired sign-in is renewed
   * once; a refusal throws an `ExtensionCallError` (`status`, `code`, the hub's words as its message). The answer is
   * the hub's JSON, `unknown` until the bundle reads it with its own schemas or types.
   */
  call(endpoint: string, body?: unknown, options?: CallOptions): Promise<unknown>;
  /**
   * The app's own components, the ones system pages get (`SharedComponents` and `AppPartComponents` of `@fnloom/sdk`):
   * the page frame, inputs, buttons, dialogs, cards, tabs, banners, badges, the empty and load states and more, so an
   * extension's pages look and behave like the app's.
   */
  readonly components: SharedComponents & AppPartComponents;
  addPage(page: ExtensionPage): void;
  addAdminPage(page: ExtensionAdminPage): void;
  addSettingsSection(section: ExtensionSettingsSection): void;
  addPeopleTab(tab: ExtensionPeopleTab): void;
  /** Fill a tab of the Context page (`ExtensionContextTab`). */
  addContextTab(tab: ExtensionContextTab): void;
  addToSlot<S extends SlotName>(slot: S, entry: SlotEntry): void;
  /** The route name of one of this extension's pages, for links (`{ name: api.routeName('page', 'audit') }`). */
  routeName(kind: PageKind, id: string): string;
}

/** A web bundle: `register(api)`, sync or async. */
export type RegisterExtension = (api: WebExtensionApi) => void | Promise<void>;
