/**
 * Moving a system store, the hub's side: an admin asks to move an instance's store to another placement (on the hub,
 * with the system, or an external Postgres or SQL Server database), and the hub runs the move:
 *
 * 1. **Checked first.** The store must be ready, its system connected, and the target one the store accepts. The
 *    system probes the target (`storeProbe`): reachable, empty, and able to hold the store's vectors (pgvector,
 *    SQL Server 2025, each vector set within the engine's size). Anything wrong refuses the move before it starts.
 * 2. **Draining.** The store goes `moving` and the hub holds new calls to the instance (up to 2 minutes each, then
 *    "<system> is getting its storage ready"). Runs still going get `FNLOOM_STORE_MOVE_DRAIN` (60 s) to finish.
 *    If some are still going then, the move waits for the admin (`waiting`): "cancel them" cancels them as the
 *    admin, "keep waiting" waits for them to finish. A move started with `runs: 'cancel'` or `'wait'` answers that
 *    itself.
 * 3. **Copying.** The copy runs in the system (`storeMove`, `sdk/src/server/store/move.ts`), the one place that reaches
 *    the system's own file, an external database and the hub's file (over its link). A SQLite copy to or from the hub
 *    crosses the link in chunks through `exportCopy`/`download` and `upload`/`uploadDone` here, checked by sha-256.
 * 4. **Switching.** The placement on the instance's row switches, a copy that came to the hub is put in place, the
 *    system opens the store on its new side (`storeMoveEnd`), and calls go again once it reports ready.
 * 5. **The old copy is kept** as a backup until the admin deletes it: the hub's old file in `<stores>/<system>/backups/
 *    <instance>/`, the system's in its `<data>/store/backups/`, or, for an external database, its tables left in
 *    their schema (the hub never drops an external database).
 *
 * A move that fails part-way leaves the old placement live: nothing on the old side changes before the switch, the
 * system throws its new copy away and opens the store where it was, and the move reports the error.
 */
import { randomBytes } from 'node:crypto';
import { open as openFile, mkdir, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { reject } from '@ayepi/core';
import type { Peer } from '@ayepi/core';
import type { Logger } from '@ayepi/log';
import { fileHash } from '@fnloom/sdk/server';
import {
  NO_MOVE_PROGRESS, STORE_MOVE_DRAIN, StoreMoveId, instanceLabel, storePlacementProblems,
  type ActorId, type InstanceRecord, type InstanceRef, type LinkSession, type Manifest, type RunId, type StoreBackup, type StoreMove, type StoreMoveAnswer,
  type StoreMoveProgress, type StoreMoveRuns, type StoreOpen, type StorePlacement, type StorePlacementInput, type SystemLinkSpec, type SystemName,
} from '@fnloom/core';
import type { ConfigVault } from '../link/config-secrets.ts';
import type { StoreDrivers } from './drivers.ts';
import type { SystemStoreHost } from './host.ts';
import { placementOf, samePlace, shownPlacement, type SystemStores } from './service.ts';

/** The runs the hub knows about, as a move needs them: which are going on an instance, and cancelling one. */
export interface MoveRuns {
  /** The instance's runs going now (`running`). */
  running(ref: InstanceRef): Promise<readonly RunId[]>;
  /** Cancel a run as the admin. */
  cancel(run: RunId, by: ActorId): Promise<unknown>;
}

/** What the moves service is built from. */
export interface StoreMovesOptions {
  readonly stores: SystemStores;
  readonly host: SystemStoreHost;
  readonly catalog: { manifest(system: SystemName): Promise<Pick<Manifest, 'store'> | undefined> };
  readonly instances: {
    get(ref: InstanceRef): Promise<InstanceRecord | undefined>;
    sync(ref: InstanceRef, change: (record: InstanceRecord) => InstanceRecord): Promise<InstanceRecord>;
  };
  /** The instance's live connection: the copy runs on it. */
  readonly links: { connection(system: SystemName, instance?: InstanceRecord['instance']): { readonly peer: Pick<Peer<SystemLinkSpec>, 'call'> } | undefined };
  readonly vault: () => Pick<ConfigVault, 'store' | 'reveal' | 'remove'>;
  /** The hub's runs (looked up when a move drains). */
  readonly runs: () => MoveRuns;
  readonly log: Logger;
  readonly clock: () => number;
  /** How long running runs get before the admin is asked (`FNLOOM_STORE_MOVE_DRAIN`). */
  readonly drain?: number;
  /** How often a draining move looks at the runs again, in ms. */
  readonly poll?: number;
  /** Installs the drivers a move to Postgres or SQL Server needs, before the system is asked to reach the database. */
  readonly drivers?: Pick<StoreDrivers, 'ensure'>;
}

/** A move going on: its view, and what only the hub knows. */
interface Move {
  view: StoreMove;
  readonly ref: InstanceRef;
  readonly from: StorePlacement;
  readonly to: StorePlacement;
  readonly fromOpen: StoreOpen;
  readonly toOpen: StoreOpen;
  /** Settles the wait for the admin's answer, when the move is asking. */
  answer: ((answer: StoreMoveAnswer) => void) | undefined;
  /** The whole copy of the hub's store, for a move from the hub. */
  exported: string | undefined;
  /** The copy arriving for a move to the hub, once it is whole and checked. */
  uploaded: boolean;
}

/** The phases of a move still going. */
const ACTIVE = new Set<StoreMove['phase']>(['draining', 'waiting', 'copying', 'switching']);

/** Runs a store's moves. */
export class StoreMoves {
  readonly #options: StoreMovesOptions;
  /** The current or last move of each instance, by label. */
  readonly #moves = new Map<string, Move>();

  constructor(options: StoreMovesOptions) {
    this.#options = options;
    options.stores.showMoves((ref) => this.state(ref));
  }

  /** The instance's current move, or its last one since the hub started. */
  state(ref: InstanceRef): StoreMove | undefined {
    return this.#moves.get(instanceLabel(ref))?.view;
  }

  /** Start moving an instance's store to `input` (see the module comment). Refused before anything changes when it can't. */
  async start(ref: InstanceRef, input: StorePlacementInput, runs: StoreMoveRuns, by: ActorId): Promise<StoreMove> {
    const { stores, catalog, instances, links, vault, log, clock } = this.#options;
    const label = instanceLabel(ref);
    const decl = (await catalog.manifest(ref.system))?.store;
    if (decl === undefined) { throw reject(404, 'NO_STORE', `${ref.system} declares no store`); }
    const record = await instances.get(ref);
    if (record === undefined || record.status === 'removed') { throw reject(404, 'NOT_FOUND', `no instance ${label}`); }
    const going = this.#moves.get(label);
    if (going !== undefined && ACTIVE.has(going.view.phase)) { throw reject(409, 'MOVE_GOING', `${label}'s store is already moving`); }
    const connection = links.connection(ref.system, ref.instance);
    if (connection === undefined) { throw reject(409, 'SYSTEM_OFFLINE', `${label} isn't connected; the copy runs in the system, so start it first`); }
    const state = stores.liveState(ref);
    if (state !== 'ready') { throw reject(409, 'STORE_NOT_READY', `${label}'s store isn't ready (it is ${state ?? 'not open yet'}), so it can't move now`); }
    const from = placementOf(record);
    const shownTo = input.placement === 'external' ? { placement: 'external' as const, engine: input.engine, schema: input.schema } : input;
    if (samePlace(shownPlacement(from), shownTo)) { throw reject(422, 'SAME_PLACEMENT', `${label}'s store is there already`); }
    const placementProblems = storePlacementProblems(decl, input);
    if (placementProblems.length > 0) { throw reject(422, 'STORE_PLACEMENT', placementProblems.join(' ')); }
    const toOpen: StoreOpen = input;
    if (input.placement === 'external') { await this.#options.drivers?.ensure(record, ref, input.engine); }
    const { problems } = await connection.peer.call('storeProbe', { to: toOpen });
    if (problems.length > 0) { throw reject(422, 'STORE_MOVE_REFUSED', problems.join(' ')); }
    const fromOpen = await stores.opening(record, from);
    const to: StorePlacement = input.placement === 'external'
      ? { placement: 'external', engine: input.engine, schema: input.schema, connection: { $secret: await vault().store({ name: `store ${label} connection`, owner: by, value: input.connection }) } }
      : input;
    const move: Move = {
      ref, from, to, fromOpen, toOpen, answer: undefined, exported: undefined, uploaded: false,
      view: {
        move: StoreMoveId.parse(`move_${randomBytes(10).toString('hex')}`), system: ref.system, instance: ref.instance,
        from: shownPlacement(from), to: shownPlacement(to), phase: 'draining', runs, running: [], progress: NO_MOVE_PROGRESS,
        startedAt: clock(), by, backups: [],
      },
    };
    this.#moves.set(label, move);
    stores.moving(ref, true);
    log.info('stores.move-started', { system: ref.system, instance: ref.instance, move: move.view.move, from: from.placement, to: to.placement, runs, by });
    void this.#run(move);
    return move.view;
  }

  /** The admin's answer while the move asks about runs still going: cancel them, or keep waiting for them. */
  answer(ref: InstanceRef, answer: StoreMoveAnswer): StoreMove {
    const move = this.#moves.get(instanceLabel(ref));
    if (move === undefined || !ACTIVE.has(move.view.phase)) { throw reject(404, 'NO_MOVE', `${instanceLabel(ref)}'s store isn't moving`); }
    if (move.view.phase !== 'waiting' && move.view.phase !== 'draining') { throw reject(409, 'MOVE_COPYING', 'the move is past waiting for runs'); }
    this.#update(move, { runs: answer === 'cancel' ? 'cancel' : 'wait' });
    move.answer?.(answer);
    this.#options.log.info('stores.move-answered', { system: ref.system, instance: ref.instance, move: move.view.move, answer });
    return move.view;
  }

  // ─── The link: the copy crossing to and from the hub ───────────────────────

  /** A whole copy of the hub's store for a move away from the hub: its size and sha-256. */
  async exportCopy(link: LinkSession, id: StoreMoveId): Promise<{ bytes: number; hash: string }> {
    const move = this.#copying(link, id);
    if (move.from.placement !== 'hub') { throw reject(409, 'NOT_FROM_HUB', 'this move is not from the hub'); }
    const dest = this.#options.host.movingOf(move.ref, 'export');
    const bytes = await this.#options.host.exportCopy(move.ref, dest);
    move.exported = dest;
    return { bytes, hash: await fileHash(dest) };
  }

  /** A chunk of that copy, base64. */
  async download(link: LinkSession, id: StoreMoveId, offset: number, length: number): Promise<{ chunk: string }> {
    const move = this.#copying(link, id);
    if (move.exported === undefined) { throw reject(409, 'NOT_EXPORTED', 'ask storeExport first'); }
    const handle = await openFile(move.exported, 'r');
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, offset);
      return { chunk: buffer.subarray(0, bytesRead).toString('base64') };
    } finally {
      await handle.close();
    }
  }

  /** A chunk of the copy for a move to the hub, written at its offset. */
  async upload(link: LinkSession, id: StoreMoveId, offset: number, chunk: string): Promise<void> {
    const move = this.#copying(link, id);
    if (move.to.placement !== 'hub') { throw reject(409, 'NOT_TO_HUB', 'this move is not to the hub'); }
    const file = this.#options.host.movingOf(move.ref, 'upload');
    await mkdir(join(file, '..'), { recursive: true });
    if (offset === 0) { await rm(file, { force: true }); }
    const handle = await openFile(file, offset === 0 ? 'w' : 'r+');
    try {
      const part = Buffer.from(chunk, 'base64');
      await handle.write(part, 0, part.length, offset);
    } finally {
      await handle.close();
    }
  }

  /** The copy is all sent: refused unless its size and sha-256 match. */
  async uploadDone(link: LinkSession, id: StoreMoveId, bytes: number, hash: string): Promise<void> {
    const move = this.#copying(link, id);
    const file = this.#options.host.movingOf(move.ref, 'upload');
    const size = (await stat(file).catch(() => undefined))?.size ?? 0;
    const got = size === 0 && bytes === 0 ? hash : await fileHash(file).catch(() => '');
    if (size !== bytes || got !== hash) {
      await rm(file, { force: true });
      throw reject(422, 'COPY_DAMAGED', `The copy didn't arrive whole (${size} of ${bytes} bytes, sha-256 ${got === hash ? 'matching' : 'different'}).`);
    }
    move.uploaded = true;
  }

  /** How far the copy has got. */
  progress(link: LinkSession, id: StoreMoveId, progress: StoreMoveProgress): void {
    const move = this.#copying(link, id);
    this.#update(move, { progress });
  }

  // ─── Inside ─────────────────────────────────────────────────────────────────

  /** The move `id` of the asking instance, while it copies; refused otherwise. */
  #copying(link: LinkSession, id: StoreMoveId): Move {
    const move = this.#moves.get(instanceLabel(link));
    if (move?.view.move !== id || move.view.phase !== 'copying') { throw reject(409, 'NO_MOVE', `${instanceLabel(link)} has no move ${id} copying now`); }
    return move;
  }

  #update(move: Move, change: Partial<StoreMove>): void {
    move.view = { ...move.view, ...change };
  }

  /** Run a move from draining to done, or to failed with the old placement live. */
  async #run(move: Move): Promise<void> {
    const { stores, log, clock } = this.#options;
    const { ref } = move;
    let copied = false;
    try {
      await this.#drain(move);
      const connection = this.#connection(ref);
      this.#update(move, { phase: 'copying', running: [] });
      await connection.peer.call('storeMove', { move: move.view.move, from: move.fromOpen, to: move.toOpen });
      copied = true;
      if (move.to.placement === 'hub' && !move.uploaded) { throw new Error('the copy for the hub never arrived whole'); }
      this.#update(move, { phase: 'switching' });
      const backups = await this.#switch(move, connection);
      this.#update(move, { phase: 'done', endedAt: clock(), backups });
      log.info('stores.moved', { system: ref.system, instance: ref.instance, move: move.view.move, from: move.from.placement, to: move.to.placement, backups: backups.length });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#update(move, { phase: 'failed', endedAt: clock(), error: message });
      log.error('stores.move-failed', { system: ref.system, instance: ref.instance, move: move.view.move, error: message });
      await this.#giveUp(move, copied);
    } finally {
      stores.moving(ref, false);
      await this.#cleanUp(move);
    }
  }

  /** Wait for the instance's running runs to finish, asking the admin after the drain time (see the module comment). */
  async #drain(move: Move): Promise<void> {
    const { runs, clock, drain, poll } = this.#options;
    const deadline = clock() + (drain ?? STORE_MOVE_DRAIN);
    const every = poll ?? 500;
    const cancelled = new Set<RunId>();
    for (;;) {
      this.#connection(move.ref);
      const running = [...await runs().running(move.ref)];
      this.#update(move, { running });
      if (running.length === 0) { return; }
      const late = clock() >= deadline;
      if (late && move.view.runs === 'cancel') {
        for (const run of running.filter((r) => !cancelled.has(r))) {
          cancelled.add(run);
          await runs().cancel(run, move.view.by).catch((error: unknown) => {
            this.#options.log.warn('stores.move-cancel-failed', { run, error: error instanceof Error ? error.message : String(error) });
          });
        }
      }
      if (late && move.view.runs === 'ask') {
        // ask the admin, and wait for the answer or for the runs to finish by themselves
        this.#update(move, { phase: 'waiting', asking: clock() });
        await new Promise<void>((resolve) => {
          const timer = setInterval(() => {
            void runs().running(move.ref).then((now) => {
              this.#update(move, { running: [...now] });
              if (now.length === 0 || this.#options.links.connection(move.ref.system, move.ref.instance) === undefined) { finish(); }
            });
          }, every);
          const finish = (): void => {
            clearInterval(timer);
            move.answer = undefined;
            resolve();
          };
          move.answer = () => { finish(); };
        });
        const { asking: _asked, ...rest } = move.view;
        move.view = { ...rest, phase: 'draining' };
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, every));
    }
  }

  /**
   * Switch the placement: put a copy that came to the hub in place, keep it on the row, tell the hub's store
   * endpoints, and have the system keep its old copy and open the new one. Then keep the hub's old file, or note
   * the external tables left behind. Returns the backups made.
   */
  async #switch(move: Move, connection: { readonly peer: Pick<Peer<SystemLinkSpec>, 'call'> }): Promise<StoreBackup[]> {
    const { host, instances, stores, vault, clock } = this.#options;
    const { ref } = move;
    const at = clock();
    const backup = (id: string, where: StoreBackup['where'], bytes?: number): StoreBackup => ({
      id, system: ref.system, instance: ref.instance, where, at, reason: 'move', orphaned: false, ...(bytes === undefined ? {} : { bytes }),
    });
    const made: StoreBackup[] = [];
    if (move.to.placement === 'hub') {
      // a file already there (a store kept at removal, or left from before) becomes a backup
      const before = await host.adopt(ref, host.movingOf(ref, 'upload'));
      if (before !== undefined) { made.push(backup(before.id, { placement: 'hub' }, before.bytes)); }
    }
    await instances.sync(ref, (record) => {
      const kept = (record.store?.backups ?? []).filter((b) => !(b.orphaned && b.where.placement === 'hub' && move.to.placement === 'hub'));
      return { ...record, store: { ...record.store, placement: move.to, backups: kept } };
    });
    stores.placed(ref, move.to);
    // the system keeps its old copy (when it had one) and opens the store on its new side
    const ended = await connection.peer.call('storeMoveEnd', { move: move.view.move, outcome: 'switched', from: move.fromOpen, to: move.toOpen });
    made.push(...ended.backups.map((b) => backup(b.id, { placement: 'system' }, b.bytes)));
    if (move.from.placement === 'hub') {
      const old = await host.retire(ref);
      if (old !== undefined) { made.push(backup(old.id, { placement: 'hub' }, old.bytes)); }
    }
    if (move.from.placement === 'external') {
      // the tables stay in their schema: the hub never drops an external database, it only remembers they are there
      made.push(backup(`${move.from.engine}-${move.from.schema.toLowerCase()}-${at}`, shownPlacement(move.from)));
      await vault().remove(move.from.connection.$secret);
    }
    await instances.sync(ref, (record) => ({ ...record, store: { ...record.store, placement: placementOf(record), backups: [...(record.store?.backups ?? []), ...made] } }));
    return made;
  }

  /** After a failure: the system throws its new copy away and opens the old one; the new connection is forgotten. */
  async #giveUp(move: Move, copied: boolean): Promise<void> {
    const { ref } = move;
    if (copied) {
      // the copy was made but the switch didn't happen: the system opens the store where it was
      const connection = this.#options.links.connection(ref.system, ref.instance);
      await connection?.peer.call('storeMoveEnd', { move: move.view.move, outcome: 'aborted', from: move.fromOpen, to: move.toOpen }).catch((error: unknown) => {
        this.#options.log.warn('stores.move-abort-failed', { system: ref.system, instance: ref.instance, error: error instanceof Error ? error.message : String(error) });
      });
    }
    const record = await this.#options.instances.get(ref);
    const placed = record === undefined ? move.from : placementOf(record);
    // the row still has the old placement: a new external connection that was sealed for the move goes
    if (move.to.placement === 'external' && !(placed.placement === 'external' && placed.connection.$secret === move.to.connection.$secret)) {
      await this.#options.vault().remove(move.to.connection.$secret).catch(() => undefined);
    }
  }

  /** The copies that crossed the link are no longer needed, nor their folder once no other move uses it. */
  async #cleanUp(move: Move): Promise<void> {
    const { host } = this.#options;
    await rm(host.movingOf(move.ref, 'export'), { force: true }).catch(() => undefined);
    await rm(host.movingOf(move.ref, 'upload'), { force: true }).catch(() => undefined);
    // only an empty folder goes: another instance of the system may be moving now
    await rmdir(dirname(host.movingOf(move.ref, 'upload'))).catch(() => undefined);
    move.exported = undefined;
  }

  #connection(ref: InstanceRef): { readonly peer: Pick<Peer<SystemLinkSpec>, 'call'> } {
    const connection = this.#options.links.connection(ref.system, ref.instance);
    if (connection === undefined) { throw new Error(`${instanceLabel(ref)} disconnected during the move`); }
    return connection;
  }
}
