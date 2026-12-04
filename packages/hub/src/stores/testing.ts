/**
 * The hub's store host for a system's own tests (`@fnloom/hub/stores/testing`): a system with a store "on the hub"
 * served to the SDK's fake hub, its store endpoints answered by the real store host on a SQLite file in a test folder.
 *
 * ```ts
 * const stores = hubStores(dir);
 * const kit = await testHub(contract, impl, { hub: { store: { placement: 'hub' } }, stores: stores.endpoints(ref), serve: { store: { migrations } } });
 * // ...
 * await stores.host.closeAll();
 * ```
 */
import { createLogger } from '@ayepi/log';
import { mintId, type ActorId, type InstanceRecord, type InstanceRef, type StoreDecl, type StoreMove, type StorePlacementInput } from '@fnloom/core';
import type { FakeHub, FakeStoreEndpoints } from '@fnloom/sdk/server/testing';
import { SystemStoreHost } from './host.ts';
import { StoreMoves } from './moves.ts';
import { SystemStores } from './service.ts';

/** The store host on a folder, and the fake hub's endpoints for one instance's store. */
export interface HubStores {
  readonly host: SystemStoreHost;
  /** What `FakeHub.stores` (or `testHub`'s `stores`) is for this instance. */
  endpoints(ref: InstanceRef): FakeStoreEndpoints;
}

/** The hub's real store host on `dir` (each instance's file at `<dir>/<system>/<instance>.db`), quiet, with a 5 s lease. */
export function hubStores(dir: string, options: { readonly lease?: number; readonly clock?: () => number } = {}): HubStores {
  const host = new SystemStoreHost({ dir, log: createLogger({ level: 'error', transports: [] }), clock: options.clock ?? Date.now, lease: options.lease ?? 5_000 });
  return {
    host,
    endpoints: (ref) => ({
      open: () => host.open(ref),
      run: (statement) => host.run(ref, statement),
      begin: () => host.begin(ref),
      commit: (lease) => host.commit(ref, lease),
      rollback: (lease) => host.rollback(ref, lease),
      snapshot: () => host.snapshot(ref),
      restore: (snapshot) => host.restore(ref, snapshot),
    }),
  };
}

/** The hub's stores and moves for one instance served to a fake hub, to move its store in a system's own tests. */
export interface MovingStores {
  readonly host: SystemStoreHost;
  readonly stores: SystemStores;
  readonly moves: StoreMoves;
  /** The instance's row as the hub keeps it (its placement changes with each move). */
  record(): InstanceRecord;
  /**
   * Answer the fake hub's store endpoints and hear its store reports, as the real hub does. Call it before the system
   * is served (its first reports reach the stores service).
   */
  attach(hub: FakeHub): void;
  /** Move the store to `to` (no runs are going), and wait until the move is done and the store is ready on its new side. */
  move(to: StorePlacementInput): Promise<StoreMove>;
}

/** What `movingStores` needs: the hub's folder for its stores, the instance, its store, and its data folder. */
export interface MovingStoresOptions {
  /** Where the hub keeps stores placed on it. */
  readonly dir: string;
  readonly ref: InstanceRef;
  /** The store the system's contract declares (`contract.defs.store`). */
  readonly store: StoreDecl;
  /** The instance's data folder, as the system is served with it (`<state>/data`). */
  readonly dataDir: string;
  /** The longest wait for a move to end, in ms (default 15 s). */
  readonly timeout?: number;
}

/**
 * The hub's real stores service, moves and store host for one instance, its row and secrets in memory and no runs
 * going: a system's tests move its store between placements as the hub would (`await rig.move({ placement: 'hub' })`).
 */
export function movingStores(options: MovingStoresOptions): MovingStores {
  const { ref, dataDir } = options;
  const log = createLogger({ level: 'error', transports: [] });
  const host = new SystemStoreHost({ dir: options.dir, log, clock: Date.now, lease: 5_000 });
  let row: InstanceRecord = {
    system: ref.system, instance: ref.instance, description: '', status: 'connected', keyFingerprint: 'k', publicKey: 'p', version: '0.0.0', manifestHash: 'h',
    dirs: { state: dataDir, data: dataDir, cache: dataDir },
  };
  const instances = {
    get: () => Promise.resolve(row),
    of: () => Promise.resolve([row]),
    sync: (_ref: InstanceRef, change: Partial<InstanceRecord> | ((record: InstanceRecord) => InstanceRecord)) => {
      row = typeof change === 'function' ? change(row) : { ...row, ...change };
      return Promise.resolve(row);
    },
  };
  let attached: FakeHub | undefined;
  const links = {
    onChange: () => () => undefined,
    connection: () => (attached?.connected === true ? { peer: attached.peer() } : undefined),
  };
  const secrets = new Map<string, string>();
  const vault = () => ({
    store: ({ value }: { value: string }) => { const id = mintId('secret'); secrets.set(id, value); return Promise.resolve(id); },
    reveal: (id: string) => Promise.resolve(secrets.get(id)),
    remove: (id: string) => Promise.resolve(secrets.delete(id)),
  });
  const catalog = { manifest: () => Promise.resolve({ store: options.store }) };
  const stores = new SystemStores({ host, catalog, instances, links, vault, log, clock: Date.now, hold: 5_000 });
  const runs = { running: () => Promise.resolve([]), cancel: () => Promise.resolve() };
  const moves = new StoreMoves({ stores, host, catalog, instances, links, vault, log, clock: Date.now, runs: () => runs, drain: 0, poll: 5 });
  const link = { ...ref, boot: 'test' };
  const admin: ActorId = mintId('actor');
  const until = async (done: () => boolean, what: string): Promise<void> => {
    const by = Date.now() + (options.timeout ?? 15_000);
    while (!done()) {
      if (Date.now() > by) { throw new Error(`The move didn't get there in time: ${what}.`); }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return {
    host, stores, moves,
    record: () => row,
    attach(hub) {
      attached = hub;
      hub.stores = {
        open: () => host.open(ref),
        run: (statement) => host.run(ref, statement),
        begin: () => host.begin(ref),
        commit: (lease) => host.commit(ref, lease),
        rollback: (lease) => host.rollback(ref, lease),
        snapshot: () => host.snapshot(ref),
        restore: (snapshot) => host.restore(ref, snapshot),
        export: (move) => moves.exportCopy(link, move),
        download: (move, offset, length) => moves.download(link, move, offset, length),
        upload: (move, offset, chunk) => moves.upload(link, move, offset, chunk),
        uploadDone: (move, bytes, hash) => moves.uploadDone(link, move, bytes, hash),
      };
      hub.onStoreStatus = (report) => stores.report(link, report);
      hub.onStoreMoveProgress = (report) => { moves.progress(link, report.move, report.progress); };
    },
    async move(to) {
      await until(() => stores.liveState(ref) === 'ready', 'the store was never ready to move');
      await moves.start(ref, to, 'ask', admin);
      await until(() => ['done', 'failed'].includes(moves.state(ref)?.phase ?? ''), 'it never ended');
      const ended = moves.state(ref);
      if (ended === undefined || ended.phase !== 'done') { throw new Error(`The move failed: ${ended?.error ?? 'no move'}`); }
      await until(() => stores.liveState(ref) === 'ready', 'the store never opened on its new side');
      return ended;
    },
  };
}

export { SystemStoreHost, type StoreHostOptions } from './host.ts';
