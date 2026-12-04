/**
 * The copy of the database before a new version's migrations: made with `VACUUM INTO` when the version changed (it
 * holds the data), with a note beside it; none for the same version; a store that can't copy itself is said to be the
 * deployment's to back up; a copy that fails stops the start; old copies go past the newest few and the recent days.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { actorId, openTestStore, tempDir, user } from '../store/fixtures.ts';
import type { SqliteStore } from '../store/sqlite.ts';
import { backupBeforeMigrate, pruneBackups } from './backup.ts';

let temp: ReturnType<typeof tempDir>;
let store: SqliteStore;
const now = Date.UTC(2026, 11, 4, 9, 12);

beforeEach(async () => {
  temp = tempDir();
  store = await openTestStore({ file: temp.file('hub.sqlite') });
});
afterEach(async () => {
  await store.close();
  temp.dispose();
});

const options = (from: string | undefined, to: string) => ({
  backup: (file: string) => store.backup(file), dir: join(temp.dir, 'backups'), from, to, keep: 3, days: 14, clock: () => now, log: memoryLog().log,
});

describe('a backup before migrations', () => {
  it('copies the database when the version changed, with a note beside it', async () => {
    await store.table('actors').insert(user(1));
    const file = await backupBeforeMigrate(options('0.8.2', '0.9.0'));
    expect(file?.startsWith(join(temp.dir, 'backups', 'hub-0.8.2-to-0.9.0-20261204T091200000-'))).toBe(true);
    const name = (file ?? '').slice(join(temp.dir, 'backups').length + 1);
    const copy = new Database(file ?? '', { readonly: true });
    expect(copy.prepare('select count(*) as n from actors where _key = ?').get(actorId(1))).toEqual({ n: 1 });
    copy.close();
    expect(JSON.parse(readFileSync((file ?? '').replace(/\.sqlite$/, '.json'), 'utf8'))).toMatchObject({ from: '0.8.2', to: '0.9.0', file: name });
  });

  it('never takes another backup\'s name, and a copy that fails removes only its own file', async () => {
    // two hubs backing up in the same millisecond: two files
    const [one, two] = await Promise.all([backupBeforeMigrate(options('0.8.2', '0.9.0')), backupBeforeMigrate(options('0.8.2', '0.9.0'))]);
    expect(one).not.toBe(two);
    expect(existsSync(one ?? '') && existsSync(two ?? '')).toBe(true);
    // a copy that fails part-way: the good copies stay
    const failing = { ...options('0.8.2', '0.9.0'), backup: async (file: string) => { writeFileSync(file, 'half'); throw new Error('disk full'); } };
    await expect(backupBeforeMigrate(failing)).rejects.toThrow(/disk full/);
    expect(existsSync(one ?? '') && existsSync(two ?? '')).toBe(true);
    expect(readdirSync(join(temp.dir, 'backups')).filter((n) => n.endsWith('.sqlite'))).toHaveLength(2);
  });

  it('names data from before versions were kept, and makes none for the same version', async () => {
    expect(await backupBeforeMigrate(options(undefined, '0.9.0'))).toMatch(/hub-before-to-0\.9\.0-/);
    expect(await backupBeforeMigrate(options('0.9.0', '0.9.0'))).toBeUndefined();
  });

  it('leaves a database it can\'t copy to its deployment, and stops the start when a copy fails', async () => {
    const { log, records } = memoryLog();
    expect(await backupBeforeMigrate({ ...options('0.8.2', '0.9.0'), backup: undefined, log })).toBeUndefined();
    expect(records.some((record) => record.msg === 'store.backup.skipped')).toBe(true);
    const failing = { ...options('0.8.2', '0.9.0'), backup: () => Promise.reject(new Error('no space left')) };
    await expect(backupBeforeMigrate(failing)).rejects.toThrow(/Couldn't make a backup of the database before updating to 0\.9\.0: no space left\. Nothing was changed\./);
  });

  it('keeps the newest copies and any from the last days, removing the rest with their notes', async () => {
    const dir = join(temp.dir, 'old');
    mkdirSync(dir);
    const day = 86_400_000;
    const ages = [1, 2, 3, 20, 30, 40];
    for (const [i, age] of ages.entries()) {
      const file = join(dir, `hub-0.${String(i)}.0-to-x-${String(i)}.sqlite`);
      writeFileSync(file, '');
      writeFileSync(file.replace(/\.sqlite$/, '.json'), '{}');
      const at = (now - age * day) / 1000;
      utimesSync(file, at, at);
    }
    // keep 2: the two newest; plus the third, which is under 14 days old
    const removed = await pruneBackups(dir, 2, 14, now);
    expect(removed.length).toBe(3);
    expect(readdirSync(dir).filter((name) => name.endsWith('.sqlite')).sort()).toEqual(['hub-0.0.0-to-x-0.sqlite', 'hub-0.1.0-to-x-1.sqlite', 'hub-0.2.0-to-x-2.sqlite']);
    expect(existsSync(join(dir, 'hub-0.5.0-to-x-5.json'))).toBe(false);
    expect(await pruneBackups(join(temp.dir, 'none'), 2, 14, now)).toEqual([]);
  });
});
