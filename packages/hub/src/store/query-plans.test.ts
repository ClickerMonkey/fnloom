/**
 * The reads that run on every model call, chat message or list page find their rows through an index, never by
 * reading the whole table: SQLite's plan for each says which index it uses. A table that grows with use (model calls,
 * ledger lines, context links) read without one gets slower with every row (100k model calls: 92 ms a list page
 * without the index, under 1 ms with it).
 */
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openTestStore, tempDir, testDriver } from './fixtures.ts';

const sqlite = testDriver().name === 'sqlite';
const dir = tempDir();
let db: Database.Database;

beforeAll(async () => {
  if (!sqlite) return;
  const store = await openTestStore({ file: dir.file('plans.db') });
  await store.close();
  db = new Database(dir.file('plans.db'), { readonly: true });
  sqliteVec.load(db);
});
afterAll(() => {
  if (sqlite) db.close();
  dir.dispose();
});

/** One step of SQLite's plan. */
const PlanRow = z.object({ detail: z.string() });

/** SQLite's plan for a statement, its steps joined. */
function plan(statement: string): string {
  return db.prepare(`explain query plan ${statement}`).all().map((row) => PlanRow.parse(row).detail).join(' | ');
}

describe.runIf(sqlite)('query plans', () => {
  it.each([
    ['a turn\'s runs (already indexed)', 'select * from "runs" where "turn" = \'t\' order by "createdAt"', 'ix_runs__turn__createdAt'],
    ['a run\'s model calls (fn metrics)', 'select count(*) from "modelCalls" where "run" = \'r\'', 'ix_modelCalls__run'],
    ['a session\'s chat calls, newest first (compaction, cache)', 'select * from "modelCalls" where "session" = \'s\' and "modality" = \'chat\' order by "startedAt" desc limit 20', 'ix_modelCalls__session__startedAt'],
    ['the model-calls list, newest first', 'select * from "modelCalls" order by "startedAt" desc nulls last, "_key" asc limit 51', 'ix_modelCalls__startedAt'],
    ['a system\'s model calls, newest first', 'select * from "modelCalls" where "system" = \'x\' order by "startedAt" desc limit 51', 'ix_modelCalls__system__startedAt'],
    ['a fn budget\'s window', 'select sum("cost") from "ledger" where "fn" = \'hub/x\' and "at" > 5', 'ix_ledger__fn__at'],
    ['a model budget\'s window', 'select sum("cost") from "ledger" where "model" = \'m\' and "at" > 5', 'ix_ledger__model__at'],
    ['an item\'s links', 'select * from "contextLinks" where "from" = \'hub/x\'', 'ix_contextLinks__from'],
    ['the links to a target', 'select * from "contextLinks" where "toKey" = \'context:hub/x\'', 'ix_contextLinks__toKey'],
    ['a person\'s connections', 'select * from "connections" where "owner" = \'act_1\'', 'ix_connections__owner'],
  ])('%s uses an index', (_what, statement, index) => {
    const found = plan(statement);
    expect(found).toContain(index);
  });
});
