/**
 * The hub's SQLite pub/sub: in memory while the hub is alone (nothing written, nothing polled), across processes once
 * shared (two connections on one file stand in for two hubs), and a read the database refuses is retried, never thrown.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { memoryLog, settle } from '../testing.ts';
import { tempDir } from './fixtures.ts';
import { sqliteChannel } from './pubsub.ts';

let temp: ReturnType<typeof tempDir>;
const open: Database.Database[] = [];
beforeEach(() => { temp = tempDir(); });
afterEach(() => {
  for (const db of open.splice(0)) db.close();
  temp.dispose();
});

function connect(): Database.Database {
  const db = new Database(temp.file('hub.sqlite'));
  db.pragma('journal_mode = WAL');
  open.push(db);
  return db;
}

const rows = (db: Database.Database): number => z.object({ n: z.number() }).parse(db.prepare('select count(*) as n from t').get()).n;

describe('the hub\'s pub/sub', () => {
  it('stays in memory while alone, and crosses processes once shared', async () => {
    const first = connect();
    const one = sqliteChannel(first, { table: 't', poll: 10 });
    const two = sqliteChannel(connect(), { table: 't', poll: 10 });
    const heard: string[] = [];
    two.subscribe((message) => { heard.push(message); });
    const own: string[] = [];
    one.subscribe((message) => { own.push(message); });
    one.publish('alone');
    await settle(40);
    expect(own).toEqual(['alone']);
    expect(heard).toEqual([]);
    expect(rows(first)).toBe(0);
    one.shared(true);
    two.shared(true);
    expect(one.isShared).toBe(true);
    one.publish('together');
    await settle(60);
    expect(heard).toEqual(['together']);
    expect(own).toEqual(['alone', 'together']);
    two.shared(false);
    one.publish('later');
    await settle(40);
    expect(heard).toEqual(['together']);
    one.close();
    two.close();
  });

  it('retries a read the database refuses, saying so once', async () => {
    const db = connect();
    const { log, records } = memoryLog();
    const channel = sqliteChannel(db, { table: 't', poll: 5, log });
    channel.shared(true);
    db.exec('drop table t');
    await settle(40);
    expect(records.filter((record) => record.msg === 'pubsub.read.failed')).toHaveLength(1);
    channel.close();
  });
});
