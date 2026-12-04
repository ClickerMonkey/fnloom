/**
 * The system-store slice of the hub link: a system reports its store's status (`storeStatus`, any placement), a
 * system whose store is on the hub opens it and runs its statements, transactions and snapshots here, and a store
 * being moved to or from the hub crosses here as a whole copy in chunks (`storeExport`, `storeUpload`, ...). Each store
 * endpoint answers for the asking instance's own store and nothing else.
 */
import { spec } from '@ayepi/core';
import { plugin } from '@ayepi/plugin';
import { hubLinkSpec } from '@fnloom/core';
import type { StoreMoves } from './moves.ts';
import type { SystemStores } from './service.ts';

const endpoints = hubLinkSpec.endpoints;

/** The slice of `hubLinkSpec` the stores answer. */
export const STORES_LINK_SPEC = spec({
  endpoints: {
    storeOpen: endpoints.storeOpen, storeRun: endpoints.storeRun, storeBegin: endpoints.storeBegin, storeCommit: endpoints.storeCommit,
    storeRollback: endpoints.storeRollback, storeSnapshot: endpoints.storeSnapshot, storeRestore: endpoints.storeRestore, storeStatus: endpoints.storeStatus,
    storeExport: endpoints.storeExport, storeDownload: endpoints.storeDownload, storeUpload: endpoints.storeUpload, storeUploadDone: endpoints.storeUploadDone,
    storeMoveProgress: endpoints.storeMoveProgress,
  },
});

/** The stores' link plugin, over the stores and moves services (looked up when a call comes). */
export function storesLinkPlugin(stores: () => SystemStores, moves: () => StoreMoves) {
  return plugin({ name: 'stores', spec: STORES_LINK_SPEC }).handlers(() => ({
    storeOpen: ({ link }) => { const s = stores(); return s.host.open(s.onHub(link)); },
    storeRun: ({ data, link }) => { const s = stores(); return s.host.run(s.onHub(link), data); },
    storeBegin: ({ link }) => { const s = stores(); return s.host.begin(s.onHub(link)); },
    storeCommit: ({ data, link }) => { const s = stores(); return s.host.commit(s.onHub(link), data.lease); },
    storeRollback: ({ data, link }) => { const s = stores(); return s.host.rollback(s.onHub(link), data.lease); },
    storeSnapshot: async ({ link }) => { const s = stores(); return { snapshot: await s.host.snapshot(s.onHub(link)) }; },
    storeRestore: ({ data, link }) => { const s = stores(); return s.host.restore(s.onHub(link), data.snapshot); },
    storeStatus: ({ data, link }) => stores().report(link, data),
    storeExport: ({ data, link }) => moves().exportCopy(link, data.move),
    storeDownload: ({ data, link }) => moves().download(link, data.move, data.offset, data.length),
    storeUpload: ({ data, link }) => moves().upload(link, data.move, data.offset, data.chunk),
    storeUploadDone: ({ data, link }) => moves().uploadDone(link, data.move, data.bytes, data.hash),
    storeMoveProgress: ({ data, link }) => { moves().progress(link, data.move, data.progress); },
  }));
}
