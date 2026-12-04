/**
 * The commands over a system's own store (for a system whose contract declares one): `system store` shows where it
 * lives and how it stands, `system store move` moves it to the hub, to the system, or to an external Postgres or SQL
 * Server database and follows the move until it ends, and `system store answer` answers a move waiting on runs still
 * going. Each is a thin call to the hub's admin endpoints (`systemStore`, `systemStoreMove`, ...).
 */
import { ExternalEngine, InstanceName, StoreMoveAnswer, StoreSchema, SystemName, type StoreBackup, type StoreMove, type StorePlacementInput, type StoreView } from '@fnloom/core';
import { z } from 'zod';
import { HUB_OPTIONS, command, type CliIo, type HubOptions } from '../command.ts';
import { secretOption, type HubSession } from '../hub.ts';

/** Run with a hub, closing it afterwards. */
async function withHub(io: CliIo, options: HubOptions, use: (hub: HubSession) => Promise<number>): Promise<number> {
  const hub = await io.hub(options);
  try {
    return await use(hub);
  } finally {
    hub.close();
  }
}

/** A placement in a few words: `on the hub`, `with the system`, `external postgres (schema notes)`. */
export function placementWords(placement: StoreView['placement']): string {
  if (placement.placement === 'hub') { return 'on the hub'; }
  if (placement.placement === 'system') { return 'with the system'; }
  return `external ${placement.engine} (schema ${placement.schema})`;
}

/** Bytes in a few characters: `512 B`, `3.4 MB`. */
function size(bytes: number): string {
  if (bytes < 1024) { return `${bytes} B`; }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(1)} ${units[unit] ?? 'TB'}`;
}

/** A backup as a line: its id, where, size, and why it is kept. */
function backupLine(backup: StoreBackup): string {
  const why = backup.orphaned ? 'kept when its instance was removed' : 'left by a move';
  return `  ${backup.id}  ${placementWords(backup.where)}${backup.bytes === undefined ? '' : `, ${size(backup.bytes)}`}, ${why}, ${new Date(backup.at).toISOString()}`;
}

/** A move as a line: its phase and how far it has got. */
export function moveLine(move: StoreMove): string {
  const { progress } = move;
  const parts = [`move ${placementWords(move.from)} → ${placementWords(move.to)}: ${move.phase}`];
  if (move.phase === 'draining' || move.phase === 'waiting') { parts.push(`${move.running.length} runs still going`); }
  if (progress.step !== undefined) { parts.push(progress.step); }
  if (progress.tables.total > 0) { parts.push(`tables ${progress.tables.done}/${progress.tables.total}`); }
  if (progress.rows > 0) { parts.push(`${progress.rows} rows`); }
  if (progress.bytes.total > 0) { parts.push(`${size(progress.bytes.done)} of ${size(progress.bytes.total)}`); }
  if (move.error !== undefined) { parts.push(move.error); }
  return parts.join(', ');
}

/**
 * Its size and tables, as the Storage panel shows them, wherever it is: the hub's file and count for a store on the
 * hub, else what the system last measured (an external database's size isn't measured, its tables are).
 */
function measureLines(view: StoreView): string[] {
  const bytes = view.file?.bytes ?? view.measure?.bytes;
  const lines = [`  size: ${bytes !== undefined ? size(bytes) : view.placement.placement === 'external' ? 'not measured for an external database' : 'not measured yet'}`];
  const { measure } = view;
  if (measure === undefined) { return lines; }
  if (measure.tables.length === 0) { return [...lines, '  tables: none']; }
  const width = Math.max(...measure.tables.map((t) => t.name.length));
  lines.push(`  tables (counted ${new Date(measure.at).toISOString()}):`, ...measure.tables.map((t) => `    ${t.name.padEnd(width)}  ${t.rows} ${t.rows === 1 ? 'row' : 'rows'}`));
  if (measure.more === true) { lines.push('    and more, not counted'); }
  return lines;
}

/** The store view as lines. */
export function storeLines(view: StoreView): string[] {
  const status = view.status;
  const lines = [
    `${view.system}@${view.instance}: ${view.decl.description}`,
    `  where: ${placementWords(view.placement)}`,
    `  state: ${status?.state ?? 'not opened yet'}${status?.error === undefined ? '' : ` (${status.error})`}${view.holding ? ', calls are held' : ''}`,
    ...measureLines(view),
  ];
  if (status !== undefined) {
    lines.push(`  migrations: ${status.migrations.applied.length} applied${status.migrations.pending.length === 0 ? '' : `, pending ${status.migrations.pending.join(', ')}`}`);
  }
  if (view.move !== undefined) { lines.push(`  ${moveLine(view.move)}`); }
  lines.push(view.backups.length === 0 ? '  backups: none' : 'backups:', ...view.backups.map(backupLine));
  return lines;
}

const TARGET = { ...HUB_OPTIONS, instance: InstanceName.optional() } as const;

export const storeCommand = command({
  path: ['system', 'store'],
  summary: 'Show a system’s own store: where it lives, its state, size and tables, its migrations, its backups and its move.',
  usage: '<system> [--instance <name>]',
  args: z.object({ positionals: z.tuple([SystemName]), values: z.object(TARGET) }),
  run: ({ positionals: [system], values }, io) => withHub(io, values, async (hub) => {
    const view = await hub.api.call('systemStore', { system, ...(values.instance === undefined ? {} : { instance: values.instance }) });
    for (const line of storeLines(view)) { io.out.line(line); }
    return 0;
  }),
});

/** How often `store move` looks at the move again. */
const FOLLOW_EVERY = 1_000;

export const storeMoveCommand = command({
  path: ['system', 'store', 'move'],
  summary: 'Move a system’s store to the hub, the system, or an external database, and follow the move until it ends.',
  usage: '<system> --to hub|system|external [--engine postgres|sqlserver --url <url|-> --schema <name>] [--instance <name>] [--cancel-runs | --keep-waiting]',
  args: z.object({
    positionals: z.tuple([SystemName]),
    values: z.object({
      ...TARGET,
      to: z.enum(['hub', 'system', 'external']),
      engine: ExternalEngine.optional(),
      /** The external database's connection URL, or `-` to read it from stdin; default `FNLOOM_STORE_URL`. */
      url: z.string().optional(),
      schema: StoreSchema.optional(),
      'cancel-runs': z.boolean().optional(),
      'keep-waiting': z.boolean().optional(),
    }),
  }),
  run: async ({ positionals: [system], values }, io) => {
    let to: StorePlacementInput;
    if (values.to === 'external') {
      const url = await secretOption(values.url, io, { flag: '--url', env: 'FNLOOM_STORE_URL', stdin: true }) ?? io.settings.FNLOOM_STORE_URL;
      if (values.engine === undefined || url === undefined || values.schema === undefined) {
        io.out.warn('--to external needs --engine, --url (or FNLOOM_STORE_URL) and --schema');
        return 2;
      }
      to = { placement: 'external' as const, engine: values.engine, connection: url, schema: values.schema };
    } else {
      to = { placement: values.to };
    }
    if (values['cancel-runs'] === true && values['keep-waiting'] === true) { io.out.warn('give --cancel-runs or --keep-waiting, not both'); return 2; }
    const runs = values['cancel-runs'] === true ? 'cancel' : values['keep-waiting'] === true ? 'wait' : 'ask';
    const instance = values.instance === undefined ? {} : { instance: values.instance };
    return withHub(io, values, async (hub) => {
      let move = await hub.api.call('systemStoreMove', { system, ...instance, to, runs });
      io.out.line(moveLine(move));
      let said = moveLine(move);
      let asked = false;
      while (move.phase !== 'done' && move.phase !== 'failed') {
        await io.sleep(FOLLOW_EVERY);
        move = (await hub.api.call('systemStoreMoveState', { system, ...instance })).move ?? move;
        const line = moveLine(move);
        if (line !== said) { io.out.line(line); said = line; }
        if (move.phase === 'waiting' && !asked) {
          asked = true;
          io.out.warn(`runs are still going after a minute: answer with \`system store answer ${system} cancel\` (cancel them) or \`... wait\` (keep waiting)`);
        }
      }
      if (move.phase === 'failed') { return 1; }
      for (const backup of move.backups) { io.out.line(`old copy kept:${backupLine(backup)}`); }
      return 0;
    });
  },
});

export const storeAnswerCommand = command({
  path: ['system', 'store', 'answer'],
  summary: 'Answer a store move waiting on runs still going: cancel them, or keep waiting until they finish.',
  usage: '<system> cancel|wait [--instance <name>]',
  args: z.object({ positionals: z.tuple([SystemName, StoreMoveAnswer]), values: z.object(TARGET) }),
  run: ({ positionals: [system, answer], values }, io) => withHub(io, values, async (hub) => {
    const move = await hub.api.call('systemStoreMoveAnswer', { system, ...(values.instance === undefined ? {} : { instance: values.instance }), answer });
    io.out.line(moveLine(move));
    return 0;
  }),
});
