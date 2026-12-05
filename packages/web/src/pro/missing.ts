/**
 * Which of fnloom Pro's and Enterprise's features this hub lacks (`catalog.ts`), and the placeholders that stand in for
 * them: locked People tabs, locked admin pages in the admin nav, notes on existing pages, and the list in Settings ›
 * Hub. A feature is real once an extension registered its page in the same slot (by id) or a capability it names is
 * on; an extension's page whose capability is off was never registered, so its placeholder stays.
 */
import type { SourceKind } from '@fnloom/core';
import type { RouteLocationRaw } from 'vue-router';
import type { AdminNavExtras, ExtraAdminEntry } from '../admin/logic/nav.ts';
import { ROUTES } from '../app/routes.ts';
import type { Extensions } from '../extensions/registry.ts';
import { FEATURES, type FeaturePlace, type NotePage, type ProFeature } from './catalog.ts';

/** Whether an extension brings this feature to the hub. */
export function isReal(feature: ProFeature, extensions: Extensions): boolean {
  const { real } = feature;
  const caps = extensions.capabilities;
  return (real.peopleTab !== undefined && extensions.peopleTabs().some((entry) => entry.item.id === real.peopleTab))
    || (real.adminPage !== undefined && extensions.adminPages().some((entry) => entry.item.id === real.adminPage))
    || (real.settingsSection !== undefined && extensions.settingsSections(true).some((entry) => entry.item.id === real.settingsSection))
    || (real.contextTab !== undefined && extensions.contextTabs(real.contextTab).length > 0)
    || (real.capabilities !== undefined && caps.any(...real.capabilities))
    || (real.seatsOver !== undefined && caps.seats > real.seatsOver);
}

/** The features this hub lacks, in the catalog's order. */
export function missingFeatures(extensions: Extensions, features: readonly ProFeature[] = FEATURES): ProFeature[] {
  return features.filter((feature) => !isReal(feature, extensions));
}

/** A missing feature with the place it shows, narrowed to one kind of place. */
export type Placed<K extends FeaturePlace['kind']> = ProFeature & { readonly place: Extract<FeaturePlace, { kind: K }> };

/** The missing features that show in one kind of place. */
export function missingAt<K extends FeaturePlace['kind']>(extensions: Extensions, kind: K, features: readonly ProFeature[] = FEATURES): Placed<K>[] {
  return missingFeatures(extensions, features).filter((feature): feature is Placed<K> => feature.place.kind === kind);
}

/** The missing feature that leaves a note on a page, if any. */
export function missingNote(extensions: Extensions, page: NotePage, features: readonly ProFeature[] = FEATURES): ProFeature | undefined {
  return missingAt(extensions, 'note', features).find((feature) => feature.place.page === page);
}

/** The missing feature that brings a kind of context source, if any (shown locked in "Add a source"). */
export function missingSourceKind(extensions: Extensions, kind: SourceKind, features: readonly ProFeature[] = FEATURES): ProFeature | undefined {
  return missingAt(extensions, 'source-kinds', features).find((feature) => feature.place.kinds.includes(kind));
}

/** A locked admin page's address (`/admin/pro/<id>`). */
export function proPageLink(id: string): RouteLocationRaw {
  return { name: ROUTES.proFeature, params: { feature: id } };
}

/** A locked People tab's address (`/admin/people?feature=<id>`). */
export function proTabLink(id: string): RouteLocationRaw {
  return { name: ROUTES.people, query: { feature: id } };
}

/**
 * The admin nav with the placeholders: an entry for each missing admin page, in the group its real page would join
 * (tagged "Pro"), and People shown while it has locked tabs.
 */
export function withPlaceholders(extras: AdminNavExtras, route: { readonly name?: unknown; readonly params?: Readonly<Record<string, unknown>> }, extensions: Extensions): AdminNavExtras {
  const pages = missingAt(extensions, 'admin-page').map((feature): ExtraAdminEntry => ({
    entry: {
      id: `pro-${feature.id}`, label: feature.place.label, icon: feature.place.icon, to: proPageLink(feature.id),
      active: route.name === ROUTES.proFeature && route.params?.['feature'] === feature.id, count: 0, tag: feature.status === 'coming' ? 'Soon' : 'Pro',
    },
    group: feature.place.group,
  }));
  const tabs = missingAt(extensions, 'people-tab').length > 0;
  return {
    ...extras,
    entries: [...extras.entries, ...pages],
    hidden: tabs ? (extras.hidden ?? []).filter((id) => id !== 'people') : extras.hidden ?? [],
  };
}
