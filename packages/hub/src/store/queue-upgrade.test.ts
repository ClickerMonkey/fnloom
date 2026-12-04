/**
 * A data folder from before queue tags (fnloom 0.9.0, `@ayepi/sqlite` 0.7) opens on this version: the queue table gains
 * its priority and tags columns, the items already queued get their tags and priority from their envelopes
 * (`adoptUntagged`), and they run, a chat run before the background backlog queued ahead of it.
 */
import { createWork, defineWork, type Queue } from '@ayepi/work';
import { sqliteQueue } from '@ayepi/sqlite';
import { RunId, type RunJob } from '@fnloom/core';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { priorityRank } from '../execution/limits.ts';
import { classifyEnvelope } from '../execution/queue-tags.ts';
import { ExecutionQueues } from '../execution/queues.ts';
import { testSettings, until } from '../execution/testing.ts';
import { memoryLog } from '../testing.ts';
import { tempDir } from './fixtures.ts';
import { PORT_PREFIX } from './ports.ts';
import { SqliteStore } from './sqlite.ts';

/** The queue table as `@ayepi/sqlite` 0.7 made it (fnloom 0.9.0): no priority, no tags, no holds. */
const OLD_QUEUE = `CREATE TABLE ${PORT_PREFIX}queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL, visible_at INTEGER NOT NULL,
    lease_token TEXT, lease_until INTEGER, attempt INTEGER NOT NULL DEFAULT 0, dedupe_key TEXT);
  CREATE INDEX ${PORT_PREFIX}queue_ready ON ${PORT_PREFIX}queue(name, visible_at) WHERE lease_token IS NULL;
  CREATE TABLE ${PORT_PREFIX}queue_dead (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, body TEXT NOT NULL, error TEXT NOT NULL, at INTEGER NOT NULL);`;

const folders: Array<ReturnType<typeof tempDir>> = [];
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  for (const folder of folders.splice(0)) folder.dispose();
});

/** A store on a file in a fresh folder. */
async function openOn(file: string): Promise<SqliteStore> {
  const store = SqliteStore.open({ file, dimensions: {}, log: memoryLog().log });
  await store.migrate();
  closers.push(() => store.close());
  return store;
}

async function listed(queue: Queue): Promise<Array<{ tags: readonly string[]; priority: number }>> {
  return (await queue.list?.({ limit: 100 }) ?? []).map(({ tags, priority }) => ({ tags, priority }));
}

describe('a queue from before tags', () => {
  it('gains the columns, and its rows their tags and priority from their envelopes', async () => {
    const folder = tempDir();
    folders.push(folder);
    const file = folder.file('hub.sqlite');
    const old = new Database(file);
    old.exec(OLD_QUEUE);
    const envelope = (type: string, input: object, priority: number): string => JSON.stringify({ id: `w${type}`, type, groupId: 'g', input: JSON.stringify(input), queueAt: 1, startAt: 1, attempt: 1, priority, retry: {} });
    const insert = old.prepare(`INSERT INTO ${PORT_PREFIX}queue (name, body, visible_at) VALUES (?, ?, ?)`);
    insert.run('default', envelope('run', { run: 'run_old', priority: 'interactive' }, 2), 9e12);
    insert.run('default', envelope('llm', { run: 'run_agent', session: 'ses_old', turn: 'trn_t', iteration: 1, priority: 'background' }, 0), 9e12);
    insert.run('jobs', envelope('hub.job', { job: 'content.uploads.sweep', key: 'k' }, 0), 9e12);
    old.close();

    const store = await openOn(file);
    const queue = store.ports.work.queue;
    expect(await listed(queue)).toEqual([{ tags: [], priority: 0 }, { tags: [], priority: 0 }]);
    expect(await queue.adoptUntagged?.(classifyEnvelope)).toBe(2);
    expect(await listed(queue)).toEqual([
      { tags: ['type:run', 'run:run_old'], priority: 2 },
      { tags: ['type:llm', 'run:run_agent', 'session:ses_old'], priority: 0 },
    ]);
    // done once: nothing is classified again
    expect(await queue.adoptUntagged?.(classifyEnvelope)).toBe(0);
    const jobs = store.ports.queue('jobs');
    expect(await jobs.adoptUntagged?.(classifyEnvelope)).toBe(1);
    expect(await listed(jobs)).toEqual([{ tags: ['type:hub.job', 'job:content.uploads.sweep'], priority: 0 }]);
    expect(await queue.countBy?.('type:')).toEqual({ 'type:run': 1, 'type:llm': 1 });
  });

  it('runs what a 0.9.0 hub queued, the chat run before the background backlog ahead of it', async () => {
    const folder = tempDir();
    folders.push(folder);
    const file = folder.file('hub.sqlite');
    const store = await openOn(file);
    // a 0.9.0 hub's queue on the same file: no priority, no tags (as `@ayepi/sqlite` 0.7 wrote them)
    const other = new Database(file);
    closers.push(() => { other.close(); return Promise.resolve(); });
    const oldWork = createWork({
      work: [defineWork('run', (_job: RunJob, ctx) => ctx.void()), defineWork('llm', (_job: RunJob, ctx) => ctx.void())] as const,
      queue: sqliteQueue(other, { prefix: PORT_PREFIX, priority: false }),
      store: store.ports.work.store, pubsub: store.ports.work.pubsub, autoStart: false,
    });
    for (let i = 0; i < 5; i += 1) oldWork.enqueue('run', { run: RunId.parse(`run_bg${String(i)}`), priority: 'background' }, { priority: priorityRank('background') });
    oldWork.enqueue('run', { run: RunId.parse('run_chat'), priority: 'interactive' }, { priority: priorityRank('interactive') });
    await until(async () => (await store.ports.work.queue.size()) === 6, 'the old hub\'s runs queued');
    expect((await listed(store.ports.work.queue)).every((item) => item.tags.length === 0 && item.priority === 0)).toBe(true);

    const ran: string[] = [];
    const queues = new ExecutionQueues({ settings: testSettings(), log: memoryLog().log }, store.ports, {
      run: (job) => { ran.push(job.run); return Promise.resolve(); },
      llm: () => Promise.resolve(),
    });
    closers.push(() => queues.stop());
    expect(await queues.upgrade()).toBe(6);
    queues.start();
    await until(() => ran.length === 6, 'every run', 10_000);
    expect(ran[0]).toBe('run_chat');
    expect([...ran].sort()).toEqual(['run_bg0', 'run_bg1', 'run_bg2', 'run_bg3', 'run_bg4', 'run_chat']);
  });
});
