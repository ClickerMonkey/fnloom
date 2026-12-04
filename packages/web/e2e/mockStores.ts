/**
 * The mock hub's system stores: `notes` keeps a store of its own (notes, summaries and their vectors) on the hub,
 * ready, with its tables counted, three migrations applied, two snapshots and two backups (one a move left, one
 * orphaned in an external database). A system without a store is refused as the real hub refuses it.
 *
 * Moves are scripted, so each screen can be shot: to the system, the copy is half done and stays there; to an
 * external database in the schema `busy`, it waits on two runs still going (cancelling them goes on to copying); to
 * any other external database it fails (the database can't be reached), and the store stays where it was. A copy is
 * done 20 seconds after it started.
 */
import { reject } from '@ayepi/core';
import {
  StoreBackup, StoreDecl, StoreMove, StoreView, type InstanceName, type ShownPlacement, type StoreBackupId, type StoreMoveAnswer, type StorePlacementInput,
  type SystemName,
} from '@fnloom/core';

/** What the notes system's store holds, as its contract would declare it. */
export const NOTES_STORE = StoreDecl.parse({ description: 'Notes, their summaries and the vectors to search them by meaning.', vectors: true });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How long a scripted copy takes before it is done. */
const COPY_FOR = 20_000;

/** A placement as the admin pages show it (an external connection left out). */
function shown(to: StorePlacementInput): ShownPlacement {
  return to.placement === 'external' ? { placement: 'external', engine: to.engine, schema: to.schema } : to;
}

/** The notes store's view, its move and backups, as the mock keeps them. */
export class MockStores {
  readonly #now: () => number;
  #move: StoreMove | undefined;
  readonly #backups: StoreBackup[];
  /** When the current move started copying. */
  #copying = 0;
  /** Backups deleted, and when: each comes back after a while, so every screen run can delete it again. */
  readonly #deleted = new Map<string, number>();

  constructor(now: () => number) {
    this.#now = now;
    const at = now();
    this.#backups = [
      StoreBackup.parse({ id: '2026-11-21t09-12-40-118z-5c2e7a.db', system: 'notes', instance: 'main', where: { placement: 'system' }, bytes: 4_194_304, at: at - 7 * DAY, reason: 'move' }),
      StoreBackup.parse({
        id: 'notes-old-pg', system: 'notes', instance: 'archive', where: { placement: 'external', engine: 'postgres', schema: 'notes_archive' }, at: at - 19 * DAY,
        reason: 'removed', orphaned: true,
      }),
    ];
  }

  /** One instance's store (`systemStore`). */
  view(system: SystemName, instance: InstanceName | undefined): StoreView {
    if (system !== 'notes') { throw reject(404, 'NO_STORE', `${system} declares no store`); }
    const now = this.#now();
    // a copy finishes a while after it started copying, so a later screen can move it again
    if (this.#move?.phase === 'copying' && now - this.#copying > COPY_FOR) { this.#move = StoreMove.parse({ ...this.#move, phase: 'done', endedAt: now }); }
    const move = this.#move;
    return StoreView.parse({
      system, instance: instance ?? 'main', decl: NOTES_STORE, placement: { placement: 'hub' },
      holding: move !== undefined && move.phase !== 'done' && move.phase !== 'failed',
      status: {
        state: move !== undefined && (move.phase === 'copying' || move.phase === 'switching') ? 'moving' : 'ready', engine: 'sqlite', at: now - 2 * MINUTE,
        migrations: {
          applied: [
            { id: '001-notes', checksum: 'c1f0a9', at: now - 26 * DAY },
            { id: '002-summaries', checksum: '7be210', at: now - 9 * DAY },
            { id: '003-note-vectors', checksum: '4d0c88', at: now - 3 * HOUR },
          ],
          pending: [],
        },
      },
      measure: {
        bytes: 6_815_744, at: now - 30_000,
        tables: [{ name: '_vec_note_text', rows: 18_240 }, { name: 'links', rows: 3_310 }, { name: 'notes', rows: 18_240 }, { name: 'summaries', rows: 1_204 }],
      },
      file: {
        bytes: 6_815_744,
        snapshots: [
          { name: '2026-11-28t02-14-09-311z-7a1c0e.db', bytes: 5_242_880, at: now - 3 * HOUR },
          { name: '2026-11-19t08-40-52-002z-02bd9f.db', bytes: 3_145_728, at: now - 9 * DAY },
        ],
      },
      backups: this.#listed(),
      ...(move === undefined ? {} : { move }),
    });
  }

  /** Start a move (`systemStoreMove`), scripted by where it goes. */
  move(system: SystemName, instance: InstanceName | undefined, to: StorePlacementInput): StoreMove {
    this.view(system, instance);
    const now = this.#now();
    const base = {
      move: `move_${now.toString(36)}`, system, instance: instance ?? 'main', from: { placement: 'hub' }, to: shown(to), runs: 'ask', startedAt: now - 75_000, by: 'act_admin', backups: [],
    };
    this.#copying = now;
    if (to.placement === 'external' && to.schema === 'busy') {
      this.#move = StoreMove.parse({ ...base, phase: 'waiting', running: ['run_01jd8w2k3m', 'run_01jd8w9p4q'], asking: now - 5_000, progress: { tables: { done: 0, total: 0 }, rows: 0, bytes: { done: 0, total: 0 } } });
    } else if (to.placement === 'external') {
      this.#move = StoreMove.parse({
        ...base, phase: 'failed', running: [], endedAt: now, progress: { step: 'migrating', tables: { done: 0, total: 5 }, rows: 0, bytes: { done: 0, total: 0 } },
        error: `It couldn't reach the Postgres database: connect ECONNREFUSED db.local:5432.`,
      });
    } else {
      this.#move = StoreMove.parse({
        ...base, phase: 'copying', running: [],
        progress: { step: 'transferring', tables: { done: 2, total: 5 }, table: 'notes', rows: 21_550, bytes: { done: 3_407_872, total: 6_815_744 } },
      });
    }
    return this.#move;
  }

  /** The move now (`systemStoreMoveState`). */
  state(): { move?: StoreMove } {
    return this.#move === undefined ? {} : { move: this.#move };
  }

  /** Answer a move waiting on runs (`systemStoreMoveAnswer`): cancelling them goes on to copying. */
  answer(answer: StoreMoveAnswer): StoreMove {
    const move = this.#move;
    if (move?.phase !== 'waiting') { throw reject(409, 'NOT_WAITING', 'No move is waiting on runs.'); }
    const { asking: _asking, ...rest } = move;
    this.#copying = this.#now();
    this.#move = answer === 'cancel'
      ? StoreMove.parse({ ...rest, phase: 'copying', running: [], progress: { step: 'copying', tables: { done: 1, total: 5 }, table: 'links', rows: 3_310, bytes: { done: 0, total: 0 } } })
      : StoreMove.parse({ ...rest, runs: 'wait' });
    return this.#move;
  }

  /** The backups not deleted lately. */
  #listed(): StoreBackup[] {
    const now = this.#now();
    return this.#backups.filter((b) => now - (this.#deleted.get(b.id) ?? -Infinity) > COPY_FOR);
  }

  /** The backups (`systemStoreBackups`). */
  backups(): StoreBackup[] {
    return this.#listed();
  }

  /** Delete a backup (`systemStoreBackupDelete`): an external one only leaves the list. */
  deleteBackup(backup: StoreBackupId): { deleted: true; note?: string } {
    const found = this.#listed().find((b) => b.id === backup);
    if (found === undefined) { throw reject(404, 'NO_BACKUP', `no backup ${backup}`); }
    this.#deleted.set(backup, this.#now());
    return found.where.placement === 'external'
      ? { deleted: true, note: `It's off the list. Its tables are still in the schema ${found.where.schema}: the hub never drops an external database, so drop them there if you want them gone.` }
      : { deleted: true };
  }
}
