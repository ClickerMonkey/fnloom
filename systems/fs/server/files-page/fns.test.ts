/**
 * The Files tab's fns through fs's implementation, with its comments in a real store: a comment's author is the run's
 * person (and `agent` when the chat agent called), `fs/comments` lists by path and status, `fs/comment` gives the
 * lines it is on, replies and resolving, photos refused past eight or when they aren't pictures, paths outside the
 * roots or sensitive files refused as the caller's problem, and `fs/commented_files`.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createDefaultResourceRegistry } from '@aeye/resources/default';
import { ActorId, mintId, type RunInfo } from '@fnloom/core';
import type { TypesOf } from '@fnloom/sdk';
import { testStore } from '@fnloom/sdk/server/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PHOTOS_MAX } from '../../shared/files-page.ts';
import type { fs } from '../../shared/index.ts';
import { AeyeDocuments } from '../documents.ts';
import { fsEnv } from '../env.ts';
import { createFsImpl, type FsServer } from '../impl.ts';
import type { FsConfig } from '../index.ts';
import { DiskSnapshots, fsMigrations } from '../snapshots.ts';
import { FakeChanges, FakeGit, FakeOpener, FakeRestarter, FakeShell, NO_IGNORES, configFor, doneResult, failure, fnCtx, memoryState, tempFolder } from '../testing.ts';
import { CommentStore, commentMigrations } from './comments.ts';
import { pictureOf } from './fns.ts';

type Fns = typeof fs.defs.fns;
const none = () => ({ handlers: {}, progress: { type: 'none' as const }, fns: {}, form: undefined, state: memoryState() });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64');

describe('the Files tab fns', () => {
  let tmp: Awaited<ReturnType<typeof tempFolder>>;
  let store: Awaited<ReturnType<typeof testStore>>;
  let server: FsServer;
  let config: FsConfig;

  beforeEach(async () => {
    tmp = await tempFolder();
    const root = `${tmp.path}/app`;
    await mkdir(`${root}/src`, { recursive: true });
    await writeFile(`${root}/src/main.ts`, ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'].join('\n'));
    await writeFile(`${root}/.env`, 'TOKEN=x\n');
    config = { ...configFor(root), roots: [{ path: root, name: 'app', writable: false, index: 'none' }] };
    store = await testStore([...fsMigrations, ...commentMigrations]);
    const comments = new CommentStore({ folder: `${tmp.path}/photos` });
    comments.attach(store.store);
    server = createFsImpl({
      settings: fsEnv.parse(), shell: new FakeShell(), opener: new FakeOpener(), restarter: new FakeRestarter(),
      git: new FakeGit(new Map()), snapshots: new DiskSnapshots(`${tmp.path}/snapshots`),
      documents: new AeyeDocuments(createDefaultResourceRegistry()), watch: () => () => undefined, changes: new FakeChanges(),
      ignores: NO_IGNORES, now: () => 0, baseEnv: process.env, comments,
    });
  });
  afterEach(async () => {
    await store.close();
    await tmp.cleanup();
  });

  /** A context as the chat agent calling for the run's person. */
  const asAgent = <C extends { readonly run: RunInfo }>(ctx: C): C => ({ ...ctx, run: { ...ctx.run, caller: ActorId.parse(mintId('actor')) } });

  it('writes comments as the run\'s person, lists them, and gives one with its lines', async () => {
    const { fns } = server.impl;
    const made = doneResult(await fns.comment_add.run({ path: 'app/src/main.ts', line: 4, endLine: 5, quote: 'four\nfive', body: 'Merge these.' }, fnCtx<TypesOf<Fns['comment_add']>>(none(), { config }).ctx));
    expect(made).toMatchObject({ path: 'app/src/main.ts', line: 4, endLine: 5, author: { name: 'Ada' }, from: 'person', status: 'open' });
    const listed = doneResult(await fns.comments.run({ path: 'app/src' }, fnCtx<TypesOf<Fns['comments']>>(none(), { config }).ctx));
    expect(listed.comments.map((c) => c.id)).toEqual([made.id]);
    expect(doneResult(await fns.comments.run({ path: 'app/docs' }, fnCtx<TypesOf<Fns['comments']>>(none(), { config }).ctx)).comments).toEqual([]);
    const one = doneResult(await fns.comment.run({ id: made.id }, fnCtx<TypesOf<Fns['comment']>>(none(), { config }).ctx));
    expect(one.lines).toEqual({ start: 1, text: 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight' });
    const answered = doneResult(await fns.comment_reply.run({ id: made.id, body: 'Merged them.' }, asAgent(fnCtx<TypesOf<Fns['comment_reply']>>(none(), { config }).ctx)));
    expect(answered.replies).toEqual([expect.objectContaining({ body: 'Merged them.', from: 'agent' })]);
    expect(doneResult(await fns.comment_resolve.run({ id: made.id }, asAgent(fnCtx<TypesOf<Fns['comment_resolve']>>(none(), { config }).ctx))).status).toBe('resolved');
    expect(doneResult(await fns.comments.run({}, fnCtx<TypesOf<Fns['comments']>>(none(), { config }).ctx)).comments).toEqual([]);
    expect(doneResult(await fns.comments.run({ status: 'all' }, fnCtx<TypesOf<Fns['comments']>>(none(), { config }).ctx)).comments).toHaveLength(1);
    expect(doneResult(await fns.commented_files.run({}, fnCtx<TypesOf<Fns['commented_files']>>(none(), { config }).ctx)).files).toEqual([
      expect.objectContaining({ path: 'app/src/main.ts', open: 0, resolved: 1 }),
    ]);
  });

  it('keeps a markup and up to eight photos, and refuses what isn\'t a picture', async () => {
    const { fns } = server.impl;
    const made = doneResult(await fns.comment_add.run({ path: 'app/src/main.ts', body: 'See the picture.', strokes: [[0.1, 0.1, 0.5, 0.5]], area: { x: 1, y: 1, w: 5, h: 5 }, markup: PNG }, fnCtx<TypesOf<Fns['comment_add']>>(none(), { config }).ctx));
    expect(made.markup).toMatchObject({ mime: 'image/png' });
    for (let i = 0; i < PHOTOS_MAX; i++) {
      doneResult(await fns.comment_photo_add.run({ id: made.id, mime: 'image/png', data: PNG }, fnCtx<TypesOf<Fns['comment_photo_add']>>(none(), { config }).ctx));
    }
    expect(failure(await fns.comment_photo_add.run({ id: made.id, mime: 'image/png', data: PNG }, fnCtx<TypesOf<Fns['comment_photo_add']>>(none(), { config }).ctx))).toMatchObject({ class: 'caller', code: 'too-large' });
    expect(failure(await fns.comment_photo_add.run({ id: made.id, mime: 'image/png', data: Buffer.from('not a picture').toString('base64') }, fnCtx<TypesOf<Fns['comment_photo_add']>>(none(), { config }).ctx)).code).toBe('binary');
    expect(() => pictureOf('%%%')).toThrow('isn\'t base64');
    const photo = doneResult(await fns.comment_photo.run({ photo: made.markup?.id ?? '' }, fnCtx<TypesOf<Fns['comment_photo']>>(none(), { config }).ctx));
    expect(photo).toMatchObject({ mime: 'image/png', data: PNG });
  });

  it('refuses comments and reads outside the roots or on sensitive files, as the caller\'s problem', async () => {
    const { fns } = server.impl;
    expect(failure(await fns.comment_add.run({ path: 'app/.env', body: 'x' }, fnCtx<TypesOf<Fns['comment_add']>>(none(), { config }).ctx))).toMatchObject({ class: 'caller', code: 'denied' });
    expect(failure(await fns.comment_add.run({ path: 'app/../../etc/passwd', body: 'x' }, fnCtx<TypesOf<Fns['comment_add']>>(none(), { config }).ctx)).class).toBe('caller');
    expect(failure(await fns.files_file.run({ path: 'app/.env' }, fnCtx<TypesOf<Fns['files_file']>>(none(), { config }).ctx)).code).toBe('denied');
    expect(failure(await fns.files_folder.run({ path: 'nowhere' }, fnCtx<TypesOf<Fns['files_folder']>>(none(), { config }).ctx)).code).toBe('not-found');
    expect(doneResult(await fns.files_folder.run({ path: 'app' }, fnCtx<TypesOf<Fns['files_folder']>>(none(), { config }).ctx)).entries.map((e) => e.name)).toEqual(['src']);
  });

  it('reads files, paths, searches, versions and zips through the page, and refuses git where the root is no repository', async () => {
    const { fns } = server.impl;
    const file = doneResult(await fns.files_file.run({ path: 'app/src/main.ts' }, fnCtx<TypesOf<Fns['files_file']>>(none(), { config }).ctx));
    expect(file.text?.split('\n')).toHaveLength(8);
    // the secrets file is left out of quick open's list
    expect(doneResult(await fns.files_paths.run({}, fnCtx<TypesOf<Fns['files_paths']>>(none(), { config }).ctx))).toEqual({ paths: ['app/src/main.ts'], truncated: false });
    expect(doneResult(await fns.files_paths.run({ root: 'app' }, fnCtx<TypesOf<Fns['files_paths']>>(none(), { config }).ctx)).paths).toEqual(['app/src/main.ts']);
    const hits = doneResult(await fns.files_search.run({ query: 'thr' }, fnCtx<TypesOf<Fns['files_search']>>(none(), { config }).ctx));
    expect(hits.matches).toEqual([{ path: 'app/src/main.ts', line: 3, text: 'three' }]);
    expect(doneResult(await fns.files_search.run({ query: '^T', regex: true, caseSensitive: true, word: false, path: 'app', include: '*.ts', limit: 5 }, fnCtx<TypesOf<Fns['files_search']>>(none(), { config }).ctx)).matches).toEqual([]);
    const versions = doneResult(await fns.files_versions.run({ paths: ['app/src/main.ts', 'app/gone.ts'] }, fnCtx<TypesOf<Fns['files_versions']>>(none(), { config }).ctx)).versions;
    expect(versions.map((one) => [one.path, one.version === null])).toEqual([['app/src/main.ts', false], ['app/gone.ts', true]]);
    const zip = doneResult(await fns.files_zip.run({ path: 'app/src' }, fnCtx<TypesOf<Fns['files_zip']>>(none(), { config }).ctx));
    expect(zip).toMatchObject({ name: 'src.zip' });
    expect(zip.size).toBeGreaterThan(0);
    // no repository here: the status lists none, and the rest say so as the caller's problem
    expect(doneResult(await fns.git_status.run({}, fnCtx<TypesOf<Fns['git_status']>>(none(), { config }).ctx))).toEqual({ repos: [] });
    expect(doneResult(await fns.git_status.run({ root: 'app' }, fnCtx<TypesOf<Fns['git_status']>>(none(), { config }).ctx))).toEqual({ repos: [] });
    const refusals = [
      failure(await fns.git_diff.run({ path: 'app/src/main.ts' }, fnCtx<TypesOf<Fns['git_diff']>>(none(), { config }).ctx)),
      failure(await fns.git_log.run({ path: 'app/src/main.ts' }, fnCtx<TypesOf<Fns['git_log']>>(none(), { config }).ctx)),
      failure(await fns.git_history.run({ root: 'app' }, fnCtx<TypesOf<Fns['git_history']>>(none(), { config }).ctx)),
      failure(await fns.git_commit.run({ root: 'app', rev: 'abc1234' }, fnCtx<TypesOf<Fns['git_commit']>>(none(), { config }).ctx)),
      failure(await fns.git_blob.run({ path: 'app/src/main.ts', rev: 'abc1234' }, fnCtx<TypesOf<Fns['git_blob']>>(none(), { config }).ctx)),
    ];
    expect(refusals.map((error) => error.class)).toEqual(['caller', 'caller', 'caller', 'caller', 'caller']);
  });

  it('lets only a comment\'s author delete it', async () => {
    const { fns } = server.impl;
    const made = doneResult(await fns.comment_add.run({ path: 'app/src/main.ts', body: 'Mine.' }, fnCtx<TypesOf<Fns['comment_add']>>(none(), { config }).ctx));
    const { ctx } = fnCtx<TypesOf<Fns['comment_delete']>>(none(), { config });
    const someoneElse = { ...ctx, run: { ...ctx.run, user: { ...ctx.run.user, id: ActorId.parse(mintId('actor')), role: 'member' as const } } };
    expect(failure(await fns.comment_delete.run({ id: made.id }, someoneElse)).code).toBe('denied');
    expect(doneResult(await fns.comment_delete.run({ id: made.id }, ctx))).toEqual({ deleted: true });
  });
});
