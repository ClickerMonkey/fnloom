/**
 * System pages (item 9): the pages a person may open, from the contracts of the systems that are installed and live.
 * A page is listed while its system is (connected, offline for a moment, or waiting on its config: the page itself says
 * so), has gone live, has its renderers on, ships a client build, and neither the build nor the page is switched off or
 * waiting for review. Removed and paired-but-not-live systems list none, so their pages leave the nav and a stale link
 * shows "not installed". Admin-only pages, and every page of the admin area (`area: 'admin'`), are left out for everyone
 * else.
 */
import { adminOnlyPage, SystemStatus, type ClientAssets, type Manifest, type PageInstance, type SystemPageView, type SystemName, type SystemRecord } from '@fnloom/core';
import type { HubServices } from '../../boot/index.ts';
import { pageItemName } from '../../link/lifecycle.ts';
import { allRows } from '../../store/rows.ts';
import type { Viewer } from './access.ts';
import { clientUrl } from './chat.ts';

/** What the pages read uses. */
export interface PagesHub {
  readonly store: Pick<HubServices['store'], 'table'>;
  readonly catalog: Pick<HubServices['catalog'], 'manifest'>;
  readonly access: Pick<HubServices['access'], 'scope'>;
  readonly link: { readonly lifecycle: Pick<HubServices['link']['lifecycle'], 'off' | 'approvedClient'> };
}

/** The statuses of an installed system: everything but pairing and removed. */
const INSTALLED = SystemStatus.options.filter((status) => status !== 'pairing' && status !== 'removed');

/** The installed systems that went live (rows from before build 7 have no stage and are live), read in the database. */
async function liveSystems(hub: Pick<PagesHub, 'store'>): Promise<SystemRecord[]> {
  const table = hub.store.table('systems');
  const status = { in: INSTALLED };
  const [live, unstaged] = await Promise.all([
    allRows(table, { where: { status, stage: 'live' } }),
    allRows(table, { where: { status, stage: { exists: false } } }),
  ]);
  return [...live, ...unstaged];
}

/** A system's pages a viewer may open, with where its approved client build is; none without one. */
function pagesOf(system: SystemName, manifest: Manifest | undefined, build: ClientAssets | undefined, off: ReadonlySet<string>, viewer: Viewer): SystemPageView[] {
  if (build === undefined) { return []; }
  const client = { url: clientUrl(system, build.hash, build.entry), hash: build.hash };
  return (manifest?.pages ?? [])
    .filter((page) => !off.has(pageItemName(system, page.segment)) && (!adminOnlyPage(page) || viewer.role === 'admin'))
    .map((page) => ({ ...page, system, client }));
}

/**
 * The instances of a system a person sees, for its pages' pickers: by name, each with what it said about itself,
 * whether it is connected and its version; removed ones left out. None for a system they may not see, the same as for
 * one that isn't there, so the answer never tells which systems exist.
 */
export async function pageInstancesFor(hub: Pick<PagesHub, 'store' | 'access'>, viewer: Viewer, system: SystemName): Promise<PageInstance[]> {
  const scope = await hub.access.scope(viewer.id);
  if (!scope.seesSystem(system)) { return []; }
  const rows = await allRows(hub.store.table('instances'), { where: { system } });
  return rows.filter((row) => row.status !== 'removed').sort((a, b) => a.instance.localeCompare(b.instance))
    .map((row) => ({ instance: row.instance, description: row.description, online: row.status === 'connected', version: row.version }));
}

/** The pages a person may open, by system then in the order each contract declares them. */
export async function systemPagesFor(hub: PagesHub, viewer: Viewer): Promise<SystemPageView[]> {
  const [systems, scope, off] = await Promise.all([liveSystems(hub), hub.access.scope(viewer.id), hub.link.lifecycle.off('components')]);
  const shown = systems.filter((record) => record.enabled.renderers && scope.seesSystem(record.name)).sort((a, b) => a.name.localeCompare(b.name));
  // only the client build an admin approved (`SystemLifecycle.approvedClient`), the one the hub serves
  const manifests = await Promise.all(shown.map(async (record) => ({
    system: record.name, manifest: await hub.catalog.manifest(record.name), build: await hub.link.lifecycle.approvedClient(record.name),
  })));
  return manifests.flatMap(({ system, manifest, build }) => pagesOf(system, manifest, build, off, viewer));
}
