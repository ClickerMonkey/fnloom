/**
 * A test extension for the workers test (`workers.test.ts`), loaded by a real hub through `FNLOOM_EXTENSIONS`: routes
 * under `/_test/workers/` (this machine only, no sign-in: the hub is a throwaway on 127.0.0.1) that run the hub's heavy
 * work and measure how long its event loop was held meanwhile, and a hub fn that converts a file as a run, so
 * cancelling the run can be tested.
 *
 * - `convert` `{ file, key? }`: converts a spreadsheet with `tasks.run('hub/convert')`, as the forms service does
 *   (with `key`, through the content store, so its result is kept and a restarted hub can finish it);
 * - `vectors` `{ count }`: fills a 768-dimension embedder's table with that many vectors (once);
 * - `search` `{ mode }`: three nearest searches over them, `thread` through the hub's store (its search thread) or
 *   `inline` on a connection on the hub's own thread, the way every search ran before;
 * - `pid`: the hub process's pid.
 *
 * Each measured answer says how long the work took (`ms`) and the longest the hub's loop went without running a 5 ms
 * timer (`maxBlocked`).
 */
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import { READ_TAG } from '@fnloom/core';
import { fn, g } from '@fnloom/sdk';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import type { HubExtension } from '../../packages/hub/src/extend.ts';
import type { HubServices } from '../../packages/hub/src/boot/index.ts';
import { vectorTable } from '../../packages/hub/src/store/vectors.ts';

const EMBEDDER = 'test/vectors';
const SIZE = 768;
const SHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** A repeatable vector for a number. */
function vector(n: number): number[] {
  return Array.from({ length: SIZE }, (_, i) => Math.sin((n + 1) * 0.37 * (i + 1)));
}

/** Run `work`, measuring how long it took and the longest the loop was held meanwhile. */
async function measured<T>(work: () => Promise<T>): Promise<{ value: T; ms: number; maxBlocked: number }> {
  let last = performance.now();
  let maxBlocked = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxBlocked = Math.max(maxBlocked, now - last);
    last = now;
  }, 5);
  const started = performance.now();
  try {
    const value = await work();
    const ms = performance.now() - started;
    // one more turn, so a hold that ended with the work is counted
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { value, ms: Math.round(ms), maxBlocked: Math.round(maxBlocked) };
  } finally {
    clearInterval(timer);
  }
}

/** A request's JSON body. */
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  const text = Buffer.concat(chunks).toString('utf8');
  const parsed: unknown = text === '' ? {} : JSON.parse(text);
  return typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {};
}

/** Convert a spreadsheet file the way the forms service does. */
async function convert(hub: HubServices, file: string, options: { key?: string | undefined; signal?: AbortSignal; tags?: readonly string[] } = {}) {
  const bytes = new Uint8Array(await readFile(file));
  const stored = options.key === undefined ? undefined : await hub.api.content.put(bytes, SHEET);
  return hub.workers.tasks.run('hub/convert', { type: 'excel', location: 'hub://resources/budget.xlsx', name: 'budget.xlsx', mime: SHEET, maxRows: 5_000 }, {
    priority: 'interactive', bytes: [bytes],
    ...(stored === undefined ? {} : { hashes: [stored.hash], key: `${options.key ?? ''}:${stored.hash}` }),
    ...(options.signal === undefined ? {} : { signal: options.signal }), ...(options.tags === undefined ? {} : { tags: options.tags }),
  });
}

let filled = 0;

/** The test routes. */
function routes(hub: HubServices) {
  return {
    async serve(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
      if (!path.startsWith('/_test/workers/')) return false;
      const action = path.slice('/_test/workers/'.length);
      const input = req.method === 'POST' ? await body(req) : {};
      let answer: unknown;
      try {
        if (action === 'pid') {
          answer = { pid: process.pid };
        } else if (action === 'convert') {
          const done = await measured(() => convert(hub, String(input['file']), { key: typeof input['key'] === 'string' ? input['key'] : undefined }));
          answer = { ranOn: done.value.ranOn, output: done.value.output, ms: done.ms, maxBlocked: done.maxBlocked };
        } else if (action === 'vectors') {
          const count = Number(input['count']);
          await hub.store.vectors.ensure(EMBEDDER, SIZE);
          for (; filled < count; filled += 1_000) {
            await hub.store.vectors.upsert(EMBEDDER, Array.from({ length: Math.min(1_000, count - filled) }, (_, i) => ({ kind: 'context' as const, key: `v/${filled + i}`, vector: vector(filled + i) })));
          }
          answer = { filled };
        } else if (action === 'search') {
          const queries = [vector(3), vector(500), vector(9_999)];
          if (input['mode'] === 'inline') {
            // the way every search ran before: the KNN on a connection on the hub's own thread
            const db = new Database(hub.settings.hubEnv.FNLOOM_DB_FILE, { readonly: true });
            sqliteVec.load(db);
            const statement = db.prepare(`select kind, key, distance from ${vectorTable(EMBEDDER)} where embedding match ? and k = 20 order by distance`);
            const done = await measured(() => Promise.resolve(queries.map((query) => statement.all(new Uint8Array(Float32Array.from(query).buffer)))));
            db.close();
            answer = { hits: done.value.map((rows) => rows.length), ms: done.ms, maxBlocked: done.maxBlocked };
          } else {
            const done = await measured(async () => {
              const found = [];
              for (const query of queries) found.push(await hub.store.vectors.nearest(EMBEDDER, query, 20));
              return found;
            });
            answer = { hits: done.value.map((rows) => rows.length), first: done.value[0]?.[0]?.key, ms: done.ms, maxBlocked: done.maxBlocked };
          }
        } else {
          return false;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
      } catch (error) {
        answer = { error: error instanceof Error ? error.message : String(error), kind: error instanceof Error && 'kind' in error ? error.kind : undefined };
        res.writeHead(500, { 'content-type': 'application/json' });
      }
      res.end(JSON.stringify(answer));
      return true;
    },
  };
}

const convertFn = fn({
  description: 'Convert a spreadsheet file for the workers test, as a run: cancelling the run cancels its conversion.',
  args: g.obj({ file: g.text() }), returns: g.obj({ ranOn: g.text() }),
  examples: [{ args: { file: '/tmp/budget.xlsx' }, note: 'Convert one.' }],
  tags: [READ_TAG],
});

const extension: HubExtension = {
  name: 'workers-test', version: '1.0.0',
  routes: [({ hub }) => routes(hub)],
  hubFns: [{
    name: 'test_convert', def: convertFn,
    implement: ({ hub }) => ({
      run: async ({ file }, call) => ({ ranOn: (await convert(hub, String(file), { signal: call.signal, tags: [`run:${call.run}`] })).ranOn }),
    }),
  }],
};

export default extension;
