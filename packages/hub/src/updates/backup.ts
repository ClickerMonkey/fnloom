/**
 * A copy of the hub's database before a new version changes it.
 *
 * When a hub starts on data a different version last ran on (or on data from before versions were recorded), it copies
 * the database to `<FNLOOM_DATA>/backups/hub-<from>-to-<to>-<time>.sqlite` before its migrations run, with a small
 * `.json` beside it saying what it is. On SQLite the copy is `VACUUM INTO`: consistent, made while the database is open,
 * and it never blocks readers. The newest `FNLOOM_BACKUP_KEEP` copies are kept, and any younger than
 * `FNLOOM_BACKUP_DAYS`.
 *
 * A database the hub can't copy itself (Postgres) is the deployment's to back up: its store driver has no `backup`, and
 * the hub logs that it made none (`docs/extending.md` § Store drivers says how a driver adds one).
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Logger } from '@ayepi/log';

/** What a backup is made from. */
export interface BackupOptions {
  /** Copies the database to a file; false when it can't (the deployment backs it up). */
  readonly backup: ((file: string) => Promise<boolean>) | undefined;
  /** The backups folder. */
  readonly dir: string;
  /** The version that last ran on the data (undefined: from before versions were recorded). */
  readonly from: string | undefined;
  /** The version starting now. */
  readonly to: string;
  readonly keep: number;
  readonly days: number;
  readonly clock: () => number;
  readonly log: Logger;
}

/** What a backup's `.json` says. */
export interface BackupNote {
  readonly from: string | null;
  readonly to: string;
  readonly at: string;
  readonly file: string;
  readonly reason: string;
}

/** A version as a file name part. */
function safe(version: string): string {
  return version.replace(/[^0-9A-Za-z.-]/g, '_');
}

/** A time as a file name part, to the millisecond (`20261204T091200123`). */
function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:.]/g, '').replace(/Z$/, '');
}

/** The backups the folder holds, newest first. */
async function backups(dir: string): Promise<Array<{ file: string; at: number }>> {
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((name) => name.startsWith('hub-') && name.endsWith('.sqlite'));
  const found = await Promise.all(names.map(async (name) => ({ file: join(dir, name), at: (await stat(join(dir, name))).mtimeMs })));
  return found.sort((a, b) => b.at - a.at);
}

/** Remove copies past the newest `keep` that are also older than `days`. */
export async function pruneBackups(dir: string, keep: number, days: number, now: number): Promise<string[]> {
  const removed: string[] = [];
  for (const [i, backup] of (await backups(dir)).entries()) {
    if (i < keep || now - backup.at < days * 86_400_000) continue;
    await rm(backup.file, { force: true });
    await rm(backup.file.replace(/\.sqlite$/, '.json'), { force: true });
    removed.push(backup.file);
  }
  return removed;
}

/**
 * Copy the database before a new version's migrations, when the version changed. Returns the copy's path, or undefined
 * when none was needed or the driver can't make one. A copy that fails stops the start: nothing has changed yet.
 */
export async function backupBeforeMigrate(options: BackupOptions): Promise<string | undefined> {
  const { from, to, log } = options;
  if (from === to) return undefined;
  if (options.backup === undefined) {
    log.info('store.backup.skipped', { from: from ?? null, to, reason: 'this database is backed up by its deployment, not the hub' });
    return undefined;
  }
  await mkdir(options.dir, { recursive: true });
  const now = options.clock();
  // a name no other backup has (two hubs may start in the same second): the time to the millisecond and a random part
  let name: string;
  let file: string;
  do {
    name = `hub-${from === undefined ? 'before' : safe(from)}-to-${safe(to)}-${stamp(now)}-${randomBytes(3).toString('hex')}.sqlite`;
    file = join(options.dir, name);
  } while (existsSync(file));
  try {
    if (!await options.backup(file)) {
      log.info('store.backup.skipped', { from: from ?? null, to, reason: 'this database is backed up by its deployment, not the hub' });
      return undefined;
    }
  } catch (error) {
    // only the file this call was making (its name was free when it started)
    await rm(file, { force: true }).catch(() => undefined);
    throw new Error(`Couldn't make a backup of the database before updating to ${to}: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`, { cause: error });
  }
  const note: BackupNote = { from: from ?? null, to, at: new Date(now).toISOString(), file: name, reason: 'before a new version changed the database' };
  await writeFile(file.replace(/\.sqlite$/, '.json'), `${JSON.stringify(note, null, 2)}\n`);
  const removed = await pruneBackups(options.dir, options.keep, options.days, now);
  log.info('store.backup.made', { file, from: from ?? null, to, removed: removed.length });
  return file;
}
