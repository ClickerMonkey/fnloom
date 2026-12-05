/**
 * Context sources under pressure: a zip that unpacks to far more than it says stops at the limit, a file whose text
 * can't be read is held rather than let through unchecked, spend counts in the period it happened, removal takes a
 * file's earlier versions and every item made from it, only bytes the person uploaded can be handed over (at their
 * stored size), a rollback checks restored files again, a resume right after a pause isn't dropped, and an owner who
 * lost access stops the source.
 */
import JSZip from 'jszip';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActorId, ContextSourceId, NO_COUNTS, SourceSyncId, spendDay, type SourceFileRecord, type SourceSyncRecord } from '@fnloom/core';
import type { Asking } from '../resources/index.ts';
import { allRows } from '../store/rows.ts';
import { memoryLog, testStore } from '../testing.ts';
import { InlineImportQueue, type ImportTask } from './imports.ts';
import { sourceSpent } from './service.ts';
import { ADMIN, ALICE, BOB, listing, putUploaded, sourceArgs, sourcesRig, uploaded, zipOf, type SourcesRig } from './testing.ts';

const admin: Asking = { actor: ADMIN };
const alice: Asking = { actor: ALICE };
const DAY = 86_400_000;

const doc = (title: string, body = 'The holiday overtime rate is one and a half times the base rate for every hour worked.'): string => `# ${title}\n\n${body}\n`;

let r: SourcesRig;
beforeEach(async () => { r = await sourcesRig(); });

async function ledger(source: ContextSourceId): Promise<Map<string, SourceFileRecord>> {
  return new Map((await allRows(r.store.table('sourceFiles'), { where: { source } })).map((row) => [row.path, row]));
}

async function syncZip(source: ContextSourceId, files: Readonly<Record<string, string>>): Promise<void> {
  await r.sources.sync({ source, upload: await zipOf(r, files) }, admin);
  await r.sources.settled(source);
}

/** A zip whose headers say each file is `said` bytes, whatever it really unpacks to. */
async function forgedZip(files: Readonly<Record<string, string>>, said: number): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, text] of Object.entries(files)) zip.file(path, text, { date: new Date(Date.UTC(2026, 10, 1)) });
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 4 <= bytes.length; at++) {
    const signature = view.getUint32(at, true);
    // a local header keeps the uncompressed size at 22, a central directory entry at 24
    if (signature === 0x04034b50) view.setUint32(at + 22, said, true);
    if (signature === 0x02014b50) view.setUint32(at + 24, said, true);
  }
  return bytes;
}

describe('a zip that unpacks to more than it says', () => {
  it('stops reading a file at the source\'s limit, however small its header says it is', async () => {
    const { source } = await r.sources.add(sourceArgs({ rules: { maxBytes: 4096 } }), admin);
    const upload = await putUploaded(r, await forgedZip({ 'bomb.txt': '0'.repeat(2_000_000), 'ok.md': doc('Ok') }, 100), 'application/zip');
    await r.sources.sync({ source: source.id, upload }, admin);
    await r.sources.settled(source.id);
    const rows = await ledger(source.id);
    // listed at the size its header claims, so the rules let it through; reading stops at the limit
    expect(rows.get('bomb.txt')).toMatchObject({ size: 100, import: 'failed', failure: 'Larger than the source takes.' });
  });

  it('stops once the whole zip has unpacked to more than the hub takes from one zip', async () => {
    r = await sourcesRig({ zipMaxBytes: 1_500 });
    const { source } = await r.sources.add(sourceArgs(), admin);
    await syncZip(source.id, { 'a.md': doc('A', 'x'.repeat(1_000)), 'b.md': doc('B', 'y'.repeat(1_000)) });
    const rows = [...(await ledger(source.id)).values()];
    expect(rows.filter((row) => row.import === 'imported')).toHaveLength(1);
    expect(rows.find((row) => row.import === 'failed')?.failure).toMatch(/unpacks to more than the hub takes/);
  });
});

describe('the personal-data check', () => {
  it('holds a file whose text couldn\'t be read, with why, instead of letting it in unchecked', async () => {
    const { source } = await r.sources.add(sourceArgs(), admin);
    vi.spyOn(r.forms, 'primary').mockRejectedValue(new Error('the converter timed out'));
    await syncZip(source.id, { 'scan.md': doc('Scan') });
    const row = (await ledger(source.id)).get('scan.md');
    expect(row).toMatchObject({ import: 'held', items: [] });
    expect(row?.personal).toMatch(/^not checked: its text couldn't be read to check \(the converter timed out\)/);
    expect(r.notices.at(-1)?.body).toMatch(/couldn't be checked for personal data/);
  });

  it('checks restored files again on a rollback (the check may be on now)', async () => {
    const { source } = await r.sources.add(sourceArgs({ personalData: 'off' }), admin);
    await syncZip(source.id, { 'staff.md': doc('Staff', 'Jane Roe, SSN 123-45-6789, starts Monday at the front desk with the others.') });
    r.time.now += 1_000;
    await syncZip(source.id, { 'staff.md': doc('Staff', 'Jane Roe starts Monday at the front desk with the others, and brings her own lunch on Fridays.') });
    expect((await ledger(source.id)).get('staff.md')).toMatchObject({ import: 'imported', importedIn: 2 });
    await r.sources.update({ id: source.id, personalData: 'hold' }, admin);
    await r.sources.rollback({ source: source.id, to: 1, apply: true }, admin);
    await r.sources.settled(source.id);
    expect((await ledger(source.id)).get('staff.md')).toMatchObject({ import: 'held', personal: '1 Social Security number' });
  });
});

describe('a source budget\'s spend', () => {
  const SOURCE = ContextSourceId.parse('csr_cross');
  const NOW = Date.UTC(2026, 11, 4, 12);
  const sync = (n: number, startedAt: number, spentByDay: Record<string, number>): SourceSyncRecord => {
    const spent = Object.values(spentByDay).reduce((sum, usd) => sum + usd, 0);
    return {
      id: SourceSyncId.parse(`ssy_${String(n)}`), source: SOURCE, number: n, mode: 'sync', by: ActorId.parse('act_ada'), startedAt, status: 'done', counts: NO_COUNTS,
      cost: { decide: spent, llm: 0, convert: 0, calls: 1 }, spent, askSpent: spent, calls: 1, spentByDay, listed: true,
    };
  };

  it('counts what a sync that started before the period spent after its start, in the period', async () => {
    const store = await testStore();
    await store.table('sourceSyncs').putAll([
      sync(1, NOW - 3 * DAY, { [spendDay(NOW - 3 * DAY)]: 4 }),
      // started yesterday, still spending today
      sync(2, NOW - DAY, { [spendDay(NOW - DAY)]: 1, [spendDay(NOW)]: 0.5 }),
      sync(3, NOW - 10, { [spendDay(NOW)]: 0.25 }),
    ]);
    expect(await sourceSpent(store, { id: SOURCE, budget: { maxCost: 5, period: 'day' } }, NOW)).toBeCloseTo(0.75);
    expect(await sourceSpent(store, { id: SOURCE, budget: { maxCost: 5, period: 'total' } }, NOW)).toBeCloseTo(5.75);
  });

  it('keeps what each sync spent by day', async () => {
    r.decider.cost = 0.01;
    const { source } = await r.sources.add(sourceArgs({ decide: { by: 'model', logic: 'All.' } }), admin);
    await syncZip(source.id, { 'a.md': doc('A') });
    const [done] = await allRows(r.store.table('sourceSyncs'), { where: { source: source.id } });
    expect(done?.spentByDay).toEqual({ [spendDay(r.time.now)]: done?.spent });
    expect(done?.spent).toBeGreaterThan(0);
  });
});

describe('removing a file', () => {
  it('deletes its earlier versions\' stored bytes too', async () => {
    const { source } = await r.sources.add(sourceArgs(), admin);
    await syncZip(source.id, { 'a.md': doc('A', 'The first version of the overtime rules, kept for a rollback until removed.') });
    r.time.now += 1_000;
    await syncZip(source.id, { 'a.md': doc('A', 'The second version of the overtime rules, which replaces the first one.') });
    const row = (await ledger(source.id)).get('a.md');
    const older = row?.versions[0]?.content;
    if (older === undefined) throw new Error('no earlier version');
    expect(await r.content.has(older)).toBe(true);
    await r.sources.decide({ source: source.id, paths: ['a.md'], decision: 'excluded' }, admin);
    expect(await r.content.has(older)).toBe(false);
  });

  it('keeps earlier bytes another source\'s file still has in its history, until that one goes too', async () => {
    const first = doc('A', 'The first version of the overtime rules, kept for a rollback until removed.');
    const one = (await r.sources.add(sourceArgs({ name: 'One' }), admin)).source;
    const two = (await r.sources.add(sourceArgs({ name: 'Two' }), admin)).source;
    for (const source of [one, two]) await syncZip(source.id, { 'a.md': first });
    r.time.now += 1_000;
    await syncZip(one.id, { 'a.md': doc('A', 'The second version of the overtime rules in the first source, which replaces it.') });
    await syncZip(two.id, { 'a.md': doc('A', 'The second version of the overtime rules in the other source, a little different.') });
    const older = (await ledger(one.id)).get('a.md')?.versions[0]?.content;
    if (older === undefined) throw new Error('no earlier version');
    expect((await ledger(two.id)).get('a.md')?.versions[0]?.content.hash).toBe(older.hash);
    await r.sources.decide({ source: one.id, paths: ['a.md'], decision: 'excluded' }, admin);
    // the other source can still roll back to it
    expect(await r.content.has(older)).toBe(true);
    await r.sources.decide({ source: two.id, paths: ['a.md'], decision: 'excluded' }, admin);
    expect(await r.content.has(older)).toBe(false);
  });

  it('deletes every item made from its resource, not only those its ledger row names', async () => {
    const { source } = await r.sources.add(sourceArgs(), admin);
    await syncZip(source.id, { 'a.md': doc('A') });
    const row = (await ledger(source.id)).get('a.md');
    const [first, ...rest] = row?.items ?? [];
    if (row === undefined || first === undefined) throw new Error('nothing imported');
    // the ledger lost track of one (made some other way from the same file)
    await r.store.table('sourceFiles').put({ ...row, items: rest });
    await r.sources.decide({ source: source.id, paths: ['a.md'], decision: 'excluded' }, admin);
    expect(await r.store.table('context').get(first)).toBeUndefined();
  });
});

describe('handing over uploaded bytes', () => {
  async function browserSource(): Promise<{ source: ContextSourceId; sync: SourceSyncId }> {
    const { source } = await r.sources.add(sourceArgs({ kind: 'files', rules: { maxBytes: 1_000 } }), admin);
    const { sync } = await r.sources.sync({ source: source.id }, admin);
    if (sync === undefined) throw new Error('no sync');
    await r.sources.listPage({ source: source.id, sync: sync.id, files: listing({ 'a.md': doc('A') }), done: true }, admin);
    await r.sources.settled(source.id);
    return { source: source.id, sync: sync.id };
  }

  it('takes only bytes this person uploaded', async () => {
    const { source, sync } = await browserSource();
    const bobs = await uploaded(r, doc('A'), 'text/markdown', [BOB]);
    await expect(r.sources.fileReady({ source, sync, path: 'a.md', content: bobs }, admin)).rejects.toMatchObject({ status: 404, code: 'CONTENT_NOT_FOUND' });
    const zip = await zipOf(r, { 'a.md': doc('A') }, [BOB]);
    const zipSource = (await r.sources.add(sourceArgs(), admin)).source;
    await expect(r.sources.sync({ source: zipSource.id, upload: zip }, admin)).rejects.toMatchObject({ code: 'CONTENT_NOT_FOUND' });
  });

  it('measures them as stored, not as declared', async () => {
    const { source, sync } = await browserSource();
    const big = await uploaded(r, doc('A', 'z'.repeat(5_000)));
    await expect(r.sources.fileReady({ source, sync, path: 'a.md', content: { ...big, size: 10 } }, admin)).rejects.toMatchObject({ status: 413 });
  });
});

describe('the import queue', () => {
  it('runs again a file queued while its cancelled import is still winding down', async () => {
    const queue = new InlineImportQueue(memoryLog().log, 2);
    const source = ContextSourceId.parse('csr_queue');
    const ran: string[] = [];
    const task = (name: string, wait: boolean): ImportTask => ({
      key: 'same', source, group: 'shared', path: 'a.md', tags: [], priority: 1,
      run: async (signal) => {
        ran.push(name);
        if (wait) await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { setTimeout(resolve, 5); }); });
      },
    });
    queue.enqueue(task('first', true));
    expect(queue.cancel(source)).toBe(1);
    queue.enqueue(task('again', false));
    await queue.idle();
    expect(ran).toEqual(['first', 'again']);
  });
});

describe('an owner who lost access', () => {
  async function teamSource(kind: 'files' | 'local-folder', schedule?: { mode: 'periodic'; every: 'hourly' }): Promise<{ team: string; source: ContextSourceId }> {
    const team = await r.owners.addGroup({ name: 'Team', parent: 'shared', view: { visibility: 'shared', with: [ALICE] }, add: { visibility: 'shared', with: [ALICE] }, manage: { visibility: 'shared', with: [ALICE] } }, admin);
    const { source } = await r.sources.add(sourceArgs({ group: team.id, kind, ...(schedule === undefined ? {} : { schedule }) }), alice);
    return { team: team.id, source: source.id };
  }
  const shut: { visibility: 'private'; with: string[] } = { visibility: 'private', with: [] };

  it('stops the source before its next import, with why', async () => {
    const { team, source } = await teamSource('files');
    const { sync } = await r.sources.sync({ source }, alice);
    if (sync === undefined) throw new Error('no sync');
    await r.sources.listPage({ source, sync: sync.id, files: listing({ 'a.md': doc('A') }), done: true }, alice);
    await r.sources.settled(source);
    await r.owners.updateGroup({ id: team, view: shut, add: shut, manage: shut }, admin);
    await r.sources.fileReady({ source, sync: sync.id, path: 'a.md', content: await uploaded(r, doc('A')) }, admin);
    await r.sources.settled(source);
    expect((await ledger(source)).get('a.md')?.items).toEqual([]);
    const after = await r.store.table('contextSources').get(source);
    expect(after).toMatchObject({ state: 'paused', paused: { why: 'person' } });
    expect(after?.paused?.note).toMatch(/owner can no longer add to this group/);
  });

  it('isn\'t synced on its schedule', async () => {
    const { team, source } = await teamSource('local-folder', { mode: 'periodic', every: 'hourly' });
    await r.owners.updateGroup({ id: team, view: shut, add: shut, manage: shut }, admin);
    r.time.now += 2 * 3_600_000;
    expect(await r.sources.tick()).toBe(0);
    expect((await r.store.table('contextSources').get(source))?.paused?.why).toBe('person');
  });
});
