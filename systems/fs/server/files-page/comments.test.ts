/**
 * The Files tab's comments in fs's store (a real SQLite store from the SDK's `testStore`, migrated with fs's
 * migrations and the comment tables): writing, listing by path, status and time, replies, resolving, photos (at most
 * eight, one copy per content, a markup replacing the one before) and deleting (by its author or an admin), with photo
 * files going once no row names them.
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { testStore } from '@fnloom/sdk/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PHOTOS_MAX } from '../../shared/files-page.ts';
import { fsMigrations } from '../snapshots.ts';
import { tempFolder } from '../testing.ts';
import { CommentStore, commentMigrations, isUnder, type Writer } from './comments.ts';

const ada: Writer = { id: 'act_ada', name: 'Ada', from: 'person' };
const bob: Writer = { id: 'act_bob', name: 'Bob', from: 'person' };
const agent: Writer = { id: 'act_ada', name: 'Ada', from: 'agent' };
const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, 1, 2, 3]);

describe('comments in the store', () => {
  let tmp: Awaited<ReturnType<typeof tempFolder>>;
  let store: Awaited<ReturnType<typeof testStore>>;
  let comments: CommentStore;
  let now: number;

  beforeEach(async () => {
    tmp = await tempFolder();
    store = await testStore([...fsMigrations, ...commentMigrations]);
    now = 1_000;
    comments = new CommentStore({ folder: `${tmp.path}/photos`, now: () => (now += 1) });
    comments.attach(store.store);
  });
  afterEach(async () => {
    await store.close();
    await tmp.cleanup();
  });

  it('writes a comment on lines, with its author, and reads it back by path, status and time', async () => {
    const made = await comments.add({ root: 'app', path: 'src/main.ts', line: 3, endLine: 5, quote: 'a\nb\nc', body: 'Rename this.', commit: 'abc1234' }, ada);
    expect(made).toMatchObject({ path: 'app/src/main.ts', line: 3, endLine: 5, quote: 'a\nb\nc', body: 'Rename this.', author: { id: 'act_ada', name: 'Ada' }, from: 'person', status: 'open', commit: 'abc1234', photos: [], replies: [] });
    await comments.add({ root: 'app', path: 'docs/plan.md', body: 'Whole file.' }, bob);
    await comments.add({ root: 'notes', path: 'todo.md', body: 'Another root.' }, bob);
    expect((await comments.list({ status: 'open', limit: 10 })).comments.map((c) => c.body)).toEqual(['Another root.', 'Whole file.', 'Rename this.']);
    expect((await comments.list({ root: 'app', path: 'src', status: 'open', limit: 10 })).comments.map((c) => c.path)).toEqual(['app/src/main.ts']);
    expect((await comments.list({ root: 'app', path: 'src/main.ts', status: 'all', limit: 10 })).comments).toHaveLength(1);
    expect((await comments.list({ root: 'app', status: 'open', limit: 1 })).more).toBe(true);
    expect((await comments.list({ status: 'all', since: made.createdAt + 1, limit: 10 })).comments.map((c) => c.body)).toEqual(['Another root.', 'Whole file.']);
    // a folder named like the start of another is not over it
    expect(isUnder('src2/a.ts', 'src')).toBe(false);
    expect(isUnder('src/a.ts', 'src')).toBe(true);
  });

  it('answers, resolves and opens a comment again, and counts open ones per path', async () => {
    const made = await comments.add({ root: 'app', path: 'src/a.ts', body: 'Why?' }, ada);
    const answered = await comments.reply(made.id, 'Because the cache needs it.', agent);
    expect(answered.replies).toEqual([expect.objectContaining({ body: 'Because the cache needs it.', from: 'agent', author: { id: 'act_ada', name: 'Ada' } })]);
    expect((await comments.resolve(made.id, true)).status).toBe('resolved');
    expect((await comments.list({ status: 'open', limit: 10 })).comments).toEqual([]);
    expect((await comments.list({ status: 'resolved', limit: 10 })).comments).toHaveLength(1);
    expect((await comments.resolve(made.id, false)).status).toBe('open');
    await comments.add({ root: 'app', path: 'src/b.ts', body: 'x' }, ada);
    expect([...await comments.openUnder('app', 'src')]).toEqual(expect.arrayContaining([['src/a.ts', 1], ['src/b.ts', 1]]));
    await expect(comments.reply('c_missing', 'hi', ada)).rejects.toThrow('There is no comment c_missing');
  });

  it('keeps picture markup and up to eight photos, one file per content, and lists the files with comments', async () => {
    const marked = await comments.add({ root: 'app', path: 'logo.png', body: 'Make this bluer.', area: { x: 10, y: 20, w: 30, h: 40 }, strokes: [[0.1, 0.2, 0.3, 0.4]] }, ada);
    expect(marked).toMatchObject({ area: { x: 10, y: 20, w: 30, h: 40 }, strokes: [[0.1, 0.2, 0.3, 0.4]] });
    const first = await comments.addPhoto(marked.id, png(1), 'image/png', 'markup');
    const second = await comments.addPhoto(marked.id, png(2), 'image/png', 'markup');
    const withMarkup = await comments.get(marked.id);
    expect(withMarkup?.markup?.id).toBe(second.photo.id);
    expect(await comments.photo(first.photo.id)).toBeUndefined();
    expect((await comments.photo(second.photo.id))?.bytes).toEqual(png(2));
    for (let i = 0; i < PHOTOS_MAX; i++) { await comments.addPhoto(marked.id, png(9), 'image/png', 'photo'); }
    await expect(comments.addPhoto(marked.id, png(9), 'image/png', 'photo')).rejects.toThrow(`at most ${PHOTOS_MAX} photos`);
    // the eight photos are one content: one file, beside the markup's
    expect(await readdir(`${tmp.path}/photos`)).toHaveLength(2);
    await comments.add({ root: 'app', path: 'logo.png', body: 'And smaller.' }, bob);
    const files = await comments.files('all');
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: 'app/logo.png', open: 2, resolved: 0, markup: 1, photos: PHOTOS_MAX });
    expect(files[0]?.lastAt).toBeGreaterThan(0);
  });

  it('lets only its author (or an admin) delete a comment, and removes its photo files', async () => {
    const made = await comments.add({ root: 'app', path: 'a.png', body: 'Hm.' }, ada);
    const photo = await comments.addPhoto(made.id, png(5), 'image/png', 'photo');
    await comments.reply(made.id, 'Ok', bob);
    await expect(comments.remove(made.id, bob)).rejects.toThrow('Only the person who wrote a comment');
    expect(await comments.remove(made.id, { ...bob, admin: true })).toBe(true);
    expect(await comments.get(made.id)).toBeUndefined();
    expect(await comments.photo(photo.photo.id)).toBeUndefined();
    expect(existsSync(`${tmp.path}/photos`) ? await readdir(`${tmp.path}/photos`) : []).toEqual([]);
    expect(await comments.remove(made.id, ada)).toBe(false);
  });
});
