/**
 * System stores in the admin pages: the placement step at install and pairing (where a system keeps its own data),
 * and what the Storage panel shows (where it is, its state, size, tables, migrations and snapshots). Pure functions
 * over the core types, so the components only draw them.
 */
import {
  DEFAULT_STORE_PLACEMENT, StorePlacementInput, StoreSchema, VECTOR_NEEDS, storePlacementProblems, type ExternalEngine,
  type StoreBackup, type StoreDecl, type StoreMove, type StoreMovePhase, type StoreMoveStep, type StorePlacementKind, type StoreState, type StoreView,
} from '@fnloom/core';
import { formatBytes } from '../../chat/logic/format.ts';
import type { Tone } from '../../ui/index.ts';

/** The placement step as the admin fills it in: the choice, and an external database's engine, connection and schema. */
export interface PlacementDraft {
  readonly placement: StorePlacementKind;
  readonly engine: ExternalEngine;
  /** The connection URL, typed in; never shown back once installed (the hub seals it). */
  readonly connection: string;
  readonly schema: string;
}

/** A fresh step: with the system (the default), Postgres preselected should the admin pick an external database. */
export function emptyPlacement(): PlacementDraft {
  return { placement: DEFAULT_STORE_PLACEMENT, engine: 'postgres', connection: '', schema: '' };
}

/** The three choices, in the order shown, each with what it means in a line. */
export const PLACEMENT_CHOICES: ReadonlyArray<{ readonly value: StorePlacementKind; readonly label: string; readonly line: string }> = [
  {
    value: 'system', label: 'With the system',
    line: 'Kept in the system’s own folder, on the machine it runs on. Fast, and nothing else to set up; it goes if the system’s folder is deleted.',
  },
  {
    value: 'hub', label: 'On the hub',
    line: 'Kept by the hub, beside its own data and in its backups. It stays if the system is removed or reinstalled; a system on another machine reaches it over the network.',
  },
  {
    value: 'external', label: 'External database',
    line: 'Kept in a Postgres or SQL Server database you run. You look after it and its backups; the hub never drops it.',
  },
];

/** The external engines offered, with the example connection each takes. */
export const ENGINE_CHOICES: ReadonlyArray<{ readonly value: ExternalEngine; readonly label: string; readonly example: string }> = [
  { value: 'postgres', label: 'Postgres', example: 'postgres://user:password@host:5432/database' },
  { value: 'sqlserver', label: 'SQL Server', example: 'sqlserver://user:password@host:1433/database?encrypt=true' },
];

/** What an external engine needs before it can hold the store's vectors; empty for a store without vectors. */
export function vectorNote(decl: StoreDecl | undefined, engine: ExternalEngine): string {
  return decl?.vectors === true ? `This system keeps vectors, so it needs ${VECTOR_NEEDS[engine]}.` : '';
}

/** Why the store can't be kept in this placement (an engine it doesn't accept, or one that can't hold its vectors). */
export function placementRefusal(decl: StoreDecl | undefined, draft: Pick<PlacementDraft, 'placement' | 'engine'>): string {
  if (decl === undefined) { return ''; }
  return storePlacementProblems(decl, draft.placement === 'external' ? { placement: 'external', engine: draft.engine } : { placement: draft.placement }).join(' ');
}

/** The step's field problems, by field. */
export type PlacementProblems = Partial<Record<'placement' | 'connection' | 'schema', string>>;

/** The step checked: the placement the hub takes, or what to fix. */
export type PlacementChecked = { readonly ok: true; readonly value: StorePlacementInput } | { readonly ok: false; readonly problems: PlacementProblems };

/** Check the step into the placement `installSystem`, `installPackage`, `addInstance` and `approvePairing` take. */
export function placementInput(draft: PlacementDraft, decl?: StoreDecl): PlacementChecked {
  const refusal = placementRefusal(decl, draft);
  if (refusal !== '') { return { ok: false, problems: { placement: refusal } }; }
  if (draft.placement !== 'external') { return { ok: true, value: { placement: draft.placement } }; }
  const problems: PlacementProblems = {};
  const connection = draft.connection.trim();
  if (connection === '') { problems.connection = 'Give the database’s connection URL.'; }
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(connection)) { problems.connection = `A connection URL, like ${ENGINE_CHOICES.find((e) => e.value === draft.engine)?.example ?? ''}.`; }
  const schema = StoreSchema.safeParse(draft.schema.trim());
  if (draft.schema.trim() === '') { problems.schema = 'Name the schema its tables go in.'; }
  else if (!schema.success) { problems.schema = 'Letters, digits and underscores, starting with a letter or underscore.'; }
  if (problems.connection !== undefined || problems.schema !== undefined || !schema.success) { return { ok: false, problems }; }
  return { ok: true, value: StorePlacementInput.parse({ placement: 'external', engine: draft.engine, connection, schema: schema.data }) };
}

/** The step's question: "Where should notes keep its data?" (or "this system" before its name is known). */
export function placementQuestion(system: string | undefined): string {
  return `Where should ${system === undefined || system === '' ? 'this system' : system} keep its data?`;
}

/** The system's name in a package zip's file name (`notes-1.2.0.zip`), for the question before the zip is read. */
export function systemOfZip(file: string | undefined): string | undefined {
  const match = /^(.+?)-\d+\.\d+\.\d+[^/\\]*\.zip$/i.exec(file ?? '');
  return match?.[1];
}

// ─── The Storage panel ────────────────────────────────────────────────────────

/** Each store state, as a badge: its words and tone. */
export const STORE_STATE_LOOK: Readonly<Record<StoreState, { readonly label: string; readonly tone: Tone; readonly line: string }>> = {
  preparing: { label: 'Preparing', tone: 'warn', line: 'The store is being opened.' },
  migrating: { label: 'Migrating', tone: 'warn', line: 'Its pending migrations are running.' },
  ready: { label: 'Ready', tone: 'ok', line: 'Open, with every migration applied.' },
  moving: { label: 'Moving', tone: 'warn', line: 'Being copied to another place; calls wait until it is done.' },
  failed: { label: 'Failed', tone: 'danger', line: 'It couldn’t be opened, so the system stays down until it is fixed.' },
};

/** Where the store is, in words, with its engine: "On the hub · SQLite", "External database · Postgres, schema notes". */
export function placementWords(placement: StoreView['placement']): { readonly where: string; readonly engine: string } {
  switch (placement.placement) {
    case 'system': return { where: 'With the system', engine: 'SQLite, in the system’s data folder' };
    case 'hub': return { where: 'On the hub', engine: 'SQLite, in the hub’s data folder' };
    case 'external': return { where: 'External database', engine: `${ENGINE_CHOICES.find((e) => e.value === placement.engine)?.label ?? placement.engine}, schema ${placement.schema}` };
  }
}

/** One migration row on the panel. */
export interface MigrationRow {
  readonly id: string;
  readonly status: 'applied' | 'pending' | 'failed';
  /** When it was applied. */
  readonly at?: number;
}

/**
 * The store's migrations, applied (oldest first) then pending; when the store failed while some were pending, the
 * first pending one is the one that failed (they run in order, and a failure stops the rest).
 */
export function migrationRows(view: Pick<StoreView, 'status'>): MigrationRow[] {
  const status = view.status;
  if (status === undefined) { return []; }
  const failedFirst = status.state === 'failed' && status.migrations.pending.length > 0;
  return [
    ...status.migrations.applied.map((m): MigrationRow => ({ id: m.id, status: 'applied', at: m.at })),
    ...status.migrations.pending.map((id, i): MigrationRow => ({ id, status: failedFirst && i === 0 ? 'failed' : 'pending' })),
  ];
}

/** The store's size, for the panel: the hub's file for a store on the hub, else what the system measured. */
export function storeSize(view: Pick<StoreView, 'file' | 'measure' | 'placement'>): string {
  const bytes = view.file?.bytes ?? view.measure?.bytes;
  if (bytes !== undefined) { return formatBytes(bytes); }
  return view.placement.placement === 'external' ? 'Not measured for an external database' : 'Not measured yet';
}

// ─── Moves and backups ────────────────────────────────────────────────────────

/** Each move phase, as a badge: its words, tone, and what is happening in a line. */
export const MOVE_PHASE_LOOK: Readonly<Record<StoreMovePhase, { readonly label: string; readonly tone: Tone; readonly line: string }>> = {
  draining: { label: 'Draining', tone: 'warn', line: 'New calls are held while the runs still going get up to a minute to finish.' },
  waiting: { label: 'Waiting', tone: 'warn', line: 'Runs are still going; the move waits for your answer.' },
  copying: { label: 'Copying', tone: 'warn', line: 'The system closed its store, and it is being copied to the new place.' },
  switching: { label: 'Switching', tone: 'warn', line: 'The copy checked out; the store opens in its new place.' },
  done: { label: 'Done', tone: 'ok', line: 'The store is ready in its new place. The old copy is kept as a backup.' },
  failed: { label: 'Failed', tone: 'danger', line: 'The move stopped. The store is still live where it was, and nothing was lost.' },
};

/** What each copy step is doing, in words. */
export const MOVE_STEP_WORDS: Readonly<Record<StoreMoveStep, string>> = {
  exporting: 'Making a copy of the file',
  transferring: 'Sending the copy across',
  migrating: 'Setting up the empty target',
  copying: 'Copying the tables',
  checking: 'Checking the copy',
};

/** A move's way, "On the hub → External database". */
export function moveWay(move: Pick<StoreMove, 'from' | 'to'>): string {
  return `${placementWords(move.from).where} → ${placementWords(move.to).where}`;
}

/** Why a backup is kept, in words. */
export function backupWhy(backup: Pick<StoreBackup, 'reason'>): string {
  return backup.reason === 'move' ? 'Left by a move' : 'Kept when it was removed';
}

/** Where a backup is, in words: "On the hub", "External database · Postgres, schema notes". */
export function backupWhere(backup: Pick<StoreBackup, 'where'>): string {
  const words = placementWords(backup.where);
  return backup.where.placement === 'external' ? `${words.where} · ${words.engine}` : words.where;
}

/** The first placement a move can go to from `current` (anywhere but where it is). */
export function moveDraft(current: StorePlacementKind): PlacementDraft {
  return { ...emptyPlacement(), placement: current === 'hub' ? 'system' : 'hub' };
}
