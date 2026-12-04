/**
 * Comments on files, kept in fs's own store so they move with it (hitl's `src/fs/notes.ts`, as tables): a comment on a
 * file, a range of its lines, text selected in it or a marked area of a picture, with replies, open or resolved. A
 * comment's photos and its marked-up picture are files beside the undo snapshots (`<data>/comment-photos/<sha-256>`,
 * one copy per content), each listed by a row; a file goes once no row names it.
 *
 * Paths are kept as the root's name and the path under it, so a comment follows its root wherever the folder is.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentHash, migration, storeTables, type Migration, type StoreSource } from '@fnloom/sdk/server';
import { sql } from 'kysely';
import { z } from 'zod';
import { Area, PHOTOS_MAX, Strokes, type Comment, type CommentStatus, type CommentedFiles, type PhotoRef, type Reply } from '../../shared/files-page.ts';
import { FsProblem, isErrno } from '../problem.ts';

/** The comment tables in fs's store, as Kysely sees them. */
export interface CommentTables {
  comments: {
    id: string;
    root: string;
    /** The path under the root with `/` ('' for the root itself). */
    path: string;
    line: number | null;
    end_line: number | null;
    quote: string | null;
    /** 1 when the quote is selected text. */
    selected: number;
    body: string;
    author_id: string;
    author_name: string;
    /** `person` or `agent`. */
    origin: string;
    status: string;
    created_at: number;
    updated_at: number;
    /** JSON of the marked area and the strokes, when it marks a picture. */
    area: string | null;
    strokes: string | null;
    commit_hash: string | null;
  };
  comment_replies: { id: string; comment_id: string; author_id: string; author_name: string; origin: string; body: string; at: number };
  comment_photos: {
    id: string;
    comment_id: string;
    /** `photo`, or `markup` for the picture with the marks drawn on. */
    kind: string;
    /** The file's sha-256: its name in the photo folder. */
    hash: string;
    mime: string;
    size: number;
    at: number;
  };
}

/** Text that may be long: `nvarchar(max)` on SQL Server, `text` elsewhere. */
const long = (engine: string) => (engine === 'sqlserver' ? sql`nvarchar(max)` : sql`text`);

/** The comment tables. Never change one once shipped; add the next. Listed after fs's other migrations. */
export const commentMigrations: readonly Migration[] = [
  migration('020-comments', async (db) => {
    await db.schema.createTable('comments')
      .addColumn('id', 'varchar(40)', (c) => c.primaryKey())
      .addColumn('root', 'varchar(200)', (c) => c.notNull())
      .addColumn('path', long(db.engine), (c) => c.notNull())
      .addColumn('line', 'integer')
      .addColumn('end_line', 'integer')
      .addColumn('quote', long(db.engine))
      .addColumn('selected', 'integer', (c) => c.notNull())
      .addColumn('body', long(db.engine), (c) => c.notNull())
      .addColumn('author_id', 'varchar(100)', (c) => c.notNull())
      .addColumn('author_name', 'varchar(200)', (c) => c.notNull())
      .addColumn('origin', 'varchar(10)', (c) => c.notNull())
      .addColumn('status', 'varchar(10)', (c) => c.notNull())
      .addColumn('created_at', 'bigint', (c) => c.notNull())
      .addColumn('updated_at', 'bigint', (c) => c.notNull())
      .addColumn('area', long(db.engine))
      .addColumn('strokes', long(db.engine))
      .addColumn('commit_hash', 'varchar(64)')
      .execute();
    await db.schema.createIndex('comments_root').on('comments').columns(['root', 'status']).execute();
    await db.schema.createIndex('comments_updated').on('comments').column('updated_at').execute();
    await db.schema.createTable('comment_replies')
      .addColumn('id', 'varchar(40)', (c) => c.primaryKey())
      .addColumn('comment_id', 'varchar(40)', (c) => c.notNull())
      .addColumn('author_id', 'varchar(100)', (c) => c.notNull())
      .addColumn('author_name', 'varchar(200)', (c) => c.notNull())
      .addColumn('origin', 'varchar(10)', (c) => c.notNull())
      .addColumn('body', long(db.engine), (c) => c.notNull())
      .addColumn('at', 'bigint', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('comment_replies_comment').on('comment_replies').column('comment_id').execute();
    await db.schema.createTable('comment_photos')
      .addColumn('id', 'varchar(40)', (c) => c.primaryKey())
      .addColumn('comment_id', 'varchar(40)', (c) => c.notNull())
      .addColumn('kind', 'varchar(10)', (c) => c.notNull())
      .addColumn('hash', 'varchar(64)', (c) => c.notNull())
      .addColumn('mime', 'varchar(40)', (c) => c.notNull())
      .addColumn('size', 'bigint', (c) => c.notNull())
      .addColumn('at', 'bigint', (c) => c.notNull())
      .execute();
    await db.schema.createIndex('comment_photos_comment').on('comment_photos').column('comment_id').execute();
    await db.schema.createIndex('comment_photos_hash').on('comment_photos').column('hash').execute();
  }),
];

// rows as engines give them back (Postgres sends `bigint` as text)
const CommentRow = z.object({
  id: z.string(), root: z.string(), path: z.string(), line: z.coerce.number().nullable(), end_line: z.coerce.number().nullable(),
  quote: z.string().nullable(), selected: z.coerce.number(), body: z.string(), author_id: z.string(), author_name: z.string(),
  origin: z.enum(['person', 'agent']), status: z.enum(['open', 'resolved']), created_at: z.coerce.number(), updated_at: z.coerce.number(),
  area: z.string().nullable(), strokes: z.string().nullable(), commit_hash: z.string().nullable(),
});
type CommentRow = z.infer<typeof CommentRow>;
const ReplyRow = z.object({ id: z.string(), comment_id: z.string(), author_id: z.string(), author_name: z.string(), origin: z.enum(['person', 'agent']), body: z.string(), at: z.coerce.number() });
const PhotoRow = z.object({ id: z.string(), comment_id: z.string(), kind: z.enum(['photo', 'markup']), hash: z.string(), mime: z.string(), size: z.coerce.number(), at: z.coerce.number() });
type PhotoRow = z.infer<typeof PhotoRow>;

/** Who is writing: the signed-in person, or the chat agent acting for them. */
export interface Writer {
  readonly id: string;
  readonly name: string;
  readonly from: 'person' | 'agent';
  /** An admin may delete anyone's comment. */
  readonly admin?: boolean;
}

/** A new comment, its path split into root and path under it. */
export interface NewComment {
  readonly root: string;
  readonly path: string;
  readonly line?: number | undefined;
  readonly endLine?: number | undefined;
  readonly quote?: string | undefined;
  readonly selected?: boolean | undefined;
  readonly body: string;
  readonly area?: Area | undefined;
  readonly strokes?: Strokes | undefined;
  readonly commit?: string | undefined;
}

/** Which comments a listing gives. */
export interface CommentQuery {
  readonly root?: string | undefined;
  /** The path under the root: that file, or everything under that folder ('' for the whole root). */
  readonly path?: string | undefined;
  readonly status: CommentStatus | 'all';
  /** Only comments changed since then (ms). */
  readonly since?: number | undefined;
  readonly limit: number;
}

/** Rows go in this many at a time (SQL Server takes at most 2100 parameters a statement). */
const CHUNK = 200;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) { out.push(items.slice(i, i + size)); }
  return out;
}

/** An id with a prefix: `c_` comments, `r_` replies, `p_` photos. */
function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`;
}

/**
 * Whether a path is the folder or under it. Done here rather than with SQL's LIKE, whose escaping each engine reads its
 * own way; a root's comments are few enough to sift.
 */
export function isUnder(path: string, folder: string): boolean {
  return folder === '' || path === folder || path.startsWith(`${folder}/`);
}

/** The root's name and the path under it, as the page and the agent see a comment's path. */
export function pagePathOf(root: string, path: string): string {
  return path === '' ? root : `${root}/${path}`;
}

/** What the comment store needs besides the store itself. */
export interface CommentStoreOptions {
  /** Where photos are kept (`<data>/comment-photos`). */
  readonly folder: string;
  readonly now?: () => number;
  /** How long a call waits for the store to be handed over (`attach`) before it is refused. */
  readonly wait?: number;
}

/** Comments in fs's store, and their photos beside it. */
export class CommentStore {
  readonly #folder: string;
  readonly #now: () => number;
  readonly #wait: number;
  #store: StoreSource | undefined;
  readonly #waiters = new Set<(store: StoreSource) => void>();

  constructor(options: CommentStoreOptions) {
    this.#folder = options.folder;
    this.#now = options.now ?? Date.now;
    this.#wait = options.wait ?? 120_000;
  }

  /** Use this store from now on (once it is open, from the `started` and `configured` lifecycle). */
  attach(store: StoreSource): void {
    this.#store = store;
    for (const waiter of [...this.#waiters]) { waiter(store); }
  }

  #ready(): Promise<StoreSource> {
    if (this.#store !== undefined) { return Promise.resolve(this.#store); }
    return new Promise<StoreSource>((resolve, reject) => {
      const done = (store: StoreSource): void => { clearTimeout(timer); this.#waiters.delete(done); resolve(store); };
      const timer = setTimeout(() => {
        this.#waiters.delete(done);
        reject(new Error('fs\'s comments are not ready yet: its store has not opened.'));
      }, this.#wait);
      this.#waiters.add(done);
    });
  }

  async #db() {
    return storeTables<CommentTables>(await this.#ready());
  }

  /** Comments by root, path, status and time, newest change first. */
  async list(query: CommentQuery): Promise<{ comments: Comment[]; more: boolean }> {
    const db = await this.#db();
    let select = db.selectFrom('comments').selectAll();
    if (query.root !== undefined) { select = select.where('root', '=', query.root); }
    if (query.status !== 'all') { select = select.where('status', '=', query.status); }
    if (query.since !== undefined) { select = select.where('updated_at', '>=', query.since); }
    const folder = query.root === undefined ? '' : query.path ?? '';
    // without a folder to sift by, the limit goes to the database
    const limited = folder === '' ? select.limit(query.limit + 1) : select;
    const rows = (await limited.orderBy('updated_at', 'desc').orderBy('id').execute()).map((row) => CommentRow.parse(row))
      .filter((row) => isUnder(row.path, folder)).slice(0, query.limit + 1);
    return { comments: await this.#assemble(rows.slice(0, query.limit)), more: rows.length > query.limit };
  }

  /** One comment, or `undefined` when there is none with that id. */
  async get(id: string): Promise<Comment | undefined> {
    const db = await this.#db();
    const row = await db.selectFrom('comments').selectAll().where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : (await this.#assemble([CommentRow.parse(row)]))[0];
  }

  /** The root's name and the path under it of a comment's file, without its replies. */
  async placeOf(id: string): Promise<{ root: string; path: string } | undefined> {
    const db = await this.#db();
    const row = await db.selectFrom('comments').select(['root', 'path']).where('id', '=', id).executeTakeFirst();
    return row === undefined ? undefined : { root: row.root, path: row.path };
  }

  /** Open comments per path under a folder of a root (the folder's own path as given, '' for the root). */
  async openUnder(root: string, folder: string): Promise<Map<string, number>> {
    const db = await this.#db();
    const rows = await db.selectFrom('comments').select(['path']).where('root', '=', root).where('status', '=', 'open').execute();
    const counts = new Map<string, number>();
    for (const row of rows) { if (isUnder(row.path, folder)) { counts.set(row.path, (counts.get(row.path) ?? 0) + 1); } }
    return counts;
  }

  /** The files with comments, each with how many are open and resolved, have markup and photos. */
  async files(status: CommentStatus | 'all'): Promise<CommentedFiles['files']> {
    const db = await this.#db();
    let select = db.selectFrom('comments').select(['id', 'root', 'path', 'status', 'updated_at', 'strokes']);
    if (status !== 'all') { select = select.where('status', '=', status); }
    const rows = await select.execute();
    const photoCounts = new Map<string, number>();
    for (const part of chunks(rows.map((row) => row.id), CHUNK)) {
      if (part.length === 0) { continue; }
      const photos = await db.selectFrom('comment_photos').select(['comment_id']).where('comment_id', 'in', part).where('kind', '=', 'photo').execute();
      for (const photo of photos) { photoCounts.set(photo.comment_id, (photoCounts.get(photo.comment_id) ?? 0) + 1); }
    }
    const byPath = new Map<string, CommentedFiles['files'][number]>();
    for (const row of rows) {
      const path = pagePathOf(row.root, row.path);
      const file = byPath.get(path) ?? { path, open: 0, resolved: 0, markup: 0, photos: 0, lastAt: 0 };
      if (row.status === 'open') { file.open += 1; } else { file.resolved += 1; }
      if (row.strokes !== null) { file.markup += 1; }
      file.photos += photoCounts.get(row.id) ?? 0;
      file.lastAt = Math.max(file.lastAt, z.coerce.number().parse(row.updated_at));
      byPath.set(path, file);
    }
    return [...byPath.values()].sort((a, b) => b.lastAt - a.lastAt);
  }

  /** Add a comment, written by `writer`. */
  async add(input: NewComment, writer: Writer): Promise<Comment> {
    const db = await this.#db();
    const id = newId('c');
    const now = this.#now();
    await db.insertInto('comments').values({
      id, root: input.root, path: input.path, line: input.line ?? null, end_line: input.endLine ?? input.line ?? null,
      quote: input.quote ?? null, selected: input.selected === true ? 1 : 0, body: input.body,
      author_id: writer.id, author_name: writer.name, origin: writer.from, status: 'open', created_at: now, updated_at: now,
      area: input.area === undefined ? null : JSON.stringify(input.area), strokes: input.strokes === undefined ? null : JSON.stringify(input.strokes),
      commit_hash: input.commit ?? null,
    }).execute();
    return this.#must(id);
  }

  /** Keep a photo (or the marked-up picture) of a comment; a comment takes at most `PHOTOS_MAX` photos and one markup. */
  async addPhoto(id: string, bytes: Uint8Array, mime: string, kind: 'photo' | 'markup'): Promise<{ photo: PhotoRef; count: number }> {
    const db = await this.#db();
    await this.#must(id);
    const kept = (await db.selectFrom('comment_photos').selectAll().where('comment_id', '=', id).execute()).map((row) => PhotoRow.parse(row));
    const photos = kept.filter((row) => row.kind === 'photo');
    if (kind === 'photo' && photos.length >= PHOTOS_MAX) { throw new FsProblem('too-large', `A comment can carry at most ${PHOTOS_MAX} photos.`); }
    const hash = contentHash(bytes);
    await mkdir(this.#folder, { recursive: true });
    try {
      await writeFile(join(this.#folder, hash), bytes, { flag: 'wx' });
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) { throw error; }
    }
    const photo = { id: newId('p'), comment_id: id, kind, hash, mime, size: bytes.byteLength, at: this.#now() };
    // a new markup replaces the one before
    const replaced = kind === 'markup' ? kept.filter((row) => row.kind === 'markup') : [];
    await (await this.#ready()).transaction().execute(async (tx) => {
      const t = storeTables<CommentTables>(tx);
      for (const old of replaced) { await t.deleteFrom('comment_photos').where('id', '=', old.id).execute(); }
      await t.insertInto('comment_photos').values(photo).execute();
      await t.updateTable('comments').set({ updated_at: photo.at }).where('id', '=', id).execute();
    });
    await this.#sweep(replaced.map((row) => row.hash));
    return { photo: { id: photo.id, mime, size: photo.size }, count: photos.length + (kind === 'photo' ? 1 : 0) };
  }

  /** A photo's bytes and type, or `undefined` when it is gone. */
  async photo(photoId: string): Promise<{ mime: string; bytes: Uint8Array; comment: string } | undefined> {
    const db = await this.#db();
    const row = await db.selectFrom('comment_photos').selectAll().where('id', '=', photoId).executeTakeFirst();
    if (row === undefined) { return undefined; }
    const photo = PhotoRow.parse(row);
    try {
      // parsed again so a hash can only ever name a file in the photo folder
      const bytes = new Uint8Array(await readFile(join(this.#folder, z.string().regex(/^[0-9a-f]{64}$/).parse(photo.hash))));
      return { mime: photo.mime, bytes, comment: photo.comment_id };
    } catch (error) {
      if (isErrno(error, 'ENOENT')) { return undefined; }
      throw error;
    }
  }

  /** Answer a comment; a reply to a resolved comment opens it again only when a person writes it. */
  async reply(id: string, body: string, writer: Writer): Promise<Comment> {
    const db = await this.#db();
    await this.#must(id);
    const at = this.#now();
    await db.insertInto('comment_replies').values({ id: newId('r'), comment_id: id, author_id: writer.id, author_name: writer.name, origin: writer.from, body, at }).execute();
    await db.updateTable('comments').set({ updated_at: at }).where('id', '=', id).execute();
    return this.#must(id);
  }

  /** Resolve a comment, or open it again. */
  async resolve(id: string, resolved: boolean): Promise<Comment> {
    const db = await this.#db();
    await this.#must(id);
    await db.updateTable('comments').set({ status: resolved ? 'resolved' : 'open', updated_at: this.#now() }).where('id', '=', id).execute();
    return this.#must(id);
  }

  /** Delete a comment with its replies and photos: its author may, and an admin. */
  async remove(id: string, writer: Writer): Promise<boolean> {
    const db = await this.#db();
    const row = await db.selectFrom('comments').select(['author_id']).where('id', '=', id).executeTakeFirst();
    if (row === undefined) { return false; }
    if (row.author_id !== writer.id && writer.admin !== true) { throw new FsProblem('denied', 'Only the person who wrote a comment (or an admin) can delete it. Resolve it instead.'); }
    const hashes = (await db.selectFrom('comment_photos').select(['hash']).where('comment_id', '=', id).execute()).map((p) => p.hash);
    await (await this.#ready()).transaction().execute(async (tx) => {
      const t = storeTables<CommentTables>(tx);
      await t.deleteFrom('comment_photos').where('comment_id', '=', id).execute();
      await t.deleteFrom('comment_replies').where('comment_id', '=', id).execute();
      await t.deleteFrom('comments').where('id', '=', id).execute();
    });
    await this.#sweep(hashes);
    return true;
  }

  /** Remove photo files no row names any more. */
  async #sweep(hashes: readonly string[]): Promise<void> {
    const db = await this.#db();
    for (const hash of new Set(hashes)) {
      const still = await db.selectFrom('comment_photos').select(['id']).where('hash', '=', hash).executeTakeFirst();
      if (still === undefined) { await rm(join(this.#folder, hash), { force: true }); }
    }
  }

  async #must(id: string): Promise<Comment> {
    const found = await this.get(id);
    if (found === undefined) { throw new FsProblem('not-found', `There is no comment ${id}: it may have been deleted.`); }
    return found;
  }

  /** Rows with their replies and photos, as comments. */
  async #assemble(rows: readonly CommentRow[]): Promise<Comment[]> {
    if (rows.length === 0) { return []; }
    const db = await this.#db();
    const replies = new Map<string, Reply[]>();
    const photos = new Map<string, PhotoRow[]>();
    for (const part of chunks(rows.map((row) => row.id), CHUNK)) {
      for (const raw of await db.selectFrom('comment_replies').selectAll().where('comment_id', 'in', part).orderBy('at').orderBy('id').execute()) {
        const reply = ReplyRow.parse(raw);
        const list = replies.get(reply.comment_id) ?? [];
        list.push({ id: reply.id, author: { id: reply.author_id, name: reply.author_name }, from: reply.origin, body: reply.body, at: reply.at });
        replies.set(reply.comment_id, list);
      }
      for (const raw of await db.selectFrom('comment_photos').selectAll().where('comment_id', 'in', part).orderBy('at').orderBy('id').execute()) {
        const photo = PhotoRow.parse(raw);
        const list = photos.get(photo.comment_id) ?? [];
        list.push(photo);
        photos.set(photo.comment_id, list);
      }
    }
    return rows.map((row) => {
      const own = photos.get(row.id) ?? [];
      const markup = own.find((p) => p.kind === 'markup');
      const area = row.area === null ? undefined : Area.safeParse(JSON.parse(row.area));
      const strokes = row.strokes === null ? undefined : Strokes.safeParse(JSON.parse(row.strokes));
      const comment: Comment = {
        id: row.id, path: pagePathOf(row.root, row.path), body: row.body, author: { id: row.author_id, name: row.author_name }, from: row.origin,
        status: row.status, createdAt: row.created_at, photos: own.filter((p) => p.kind === 'photo').map((p) => ({ id: p.id, mime: p.mime, size: p.size })),
        replies: replies.get(row.id) ?? [],
        ...(row.updated_at === row.created_at ? {} : { updatedAt: row.updated_at }),
        ...(row.line === null ? {} : { line: row.line }),
        ...(row.end_line === null ? {} : { endLine: row.end_line }),
        ...(row.quote === null ? {} : { quote: row.quote }),
        ...(row.selected === 1 ? { selected: true } : {}),
        ...(area?.success === true ? { area: area.data } : {}),
        ...(strokes?.success === true ? { strokes: strokes.data } : {}),
        ...(markup === undefined ? {} : { markup: { id: markup.id, mime: markup.mime, size: markup.size } }),
        ...(row.commit_hash === null ? {} : { commit: row.commit_hash }),
      };
      return comment;
    });
  }
}
