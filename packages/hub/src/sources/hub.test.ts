/**
 * Context sources on the whole hub (every real module, an in-memory database), driven the way the browser drives them:
 * over its socket, signed in, with a scripted decision model standing in for the Source file picker. A zip is uploaded
 * and synced on the hub; a local folder is listed page by page, the hub decides, asks for the wanted files live, and the
 * "browser" uploads them; progress and decisions arrive as `source` events.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { client, wsTransport } from '@ayepi/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hubWebSpec, type ContentRef, type ContextSourceId, type HubWebSpec, type SourceChange, type Tokens, type UserEvent } from '@fnloom/core';
import { recordingPush, testSettings } from '../api/testing/rig.ts';
import type { RunningHub } from '../boot/index.ts';
import { hubModules } from '../boot/modules.ts';
import { startHub } from '../boot/start.ts';
import { modelsModule } from '../models/create.ts';
import { memoryLog } from '../testing.ts';
import { FileDecider, listing } from './testing.ts';

const dir = mkdtempSync(join(tmpdir(), 'fnloom-sources-'));
let hub: RunningHub;
const picker = new FileDecider((question) => (question.startsWith('The "drafts') || question.startsWith('The "docs/draft') ? 0 : 1));
let tokens: Tokens;
let socket: ReturnType<typeof wsTransport>;
let sdk: ReturnType<typeof client<HubWebSpec>>;
const heard: Array<{ source: ContextSourceId; change: SourceChange }> = [];

const doc = (title: string): string => `# ${title}\n\nThe holiday overtime rate is one and a half times the base rate for every hour worked on a holiday.\n`;

beforeAll(async () => {
  const base = testSettings();
  const modules = hubModules();
  hub = await startHub({
    port: 0, log: memoryLog().log, pushSender: recordingPush(), signals: false,
    keyMaker: { secret: () => 'k'.repeat(48), vapid: () => ({ publicKey: 'pub', privateKey: 'priv' }) },
    settings: {
      ...base,
      hubEnv: { ...base.hubEnv, FNLOOM_DB_FILE: ':memory:', FNLOOM_DATA: dir, FNLOOM_KEYS_FILE: join(dir, 'keys.json'), FNLOOM_FILES_DIR: join(dir, 'files'), FNLOOM_SYSTEMS_DIR: join(dir, 'systems') },
      logEnv: { ...base.logEnv, FNLOOM_LOG_FILES: false },
      authEnv: { ...base.authEnv, FNLOOM_ADMIN_EMAIL: 'ada@example.com', FNLOOM_ADMIN_PASSWORD: 'correct horse battery' },
    },
    // the real modules, with the scripted decision model as the hub's decider
    modules: { ...modules, models: (context) => { const built = modelsModule(context); return { ...built, services: { ...built.services, decider: picker } }; } },
  });
  const api = client<HubWebSpec>({ baseUrl: `${hub.url}/api`, manifest: hubWebSpec });
  tokens = await api.call('signIn', { email: 'ada@example.com', password: 'correct horse battery' });
  socket = wsTransport(`${hub.url.replace('http', 'ws')}/ws?access_token=${encodeURIComponent(tokens.access)}`, { heartbeat: false });
  sdk = client<HubWebSpec>({ baseUrl: `${hub.url}/api`, manifest: hubWebSpec, ws: socket, prefer: 'ws' });
  sdk.on('user', { user: tokens.user.id }, (event: UserEvent) => { if (event.type === 'source') heard.push({ source: event.source, change: event.change }); });
  await new Promise((resolve) => setTimeout(resolve, 100));
}, 120_000);

afterAll(async () => {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- unset when the start itself failed
  socket?.close();
  await hub.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Upload bytes the way the browser does: a presigned PUT, then `uploaded`. */
async function upload(name: string, bytes: Uint8Array, mime: string): Promise<ContentRef> {
  const presigned = await sdk.call('upload', { name, mime, size: bytes.length });
  const put = await fetch(new URL(presigned.url, hub.url), { method: 'PUT', body: Buffer.from(bytes), headers: { 'content-type': mime } });
  expect(put.ok).toBe(true);
  return sdk.call('uploaded', { upload: presigned.upload });
}

/** Wait until the source says it is idle again (its sync done), or fail after a while. */
async function idle(source: ContextSourceId): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const last = heard.filter((one) => one.source === source && one.change.type === 'progress').at(-1);
    if (last?.change.type === 'progress' && last.change.state === 'idle' && heard.some((one) => one.source === source && one.change.type === 'imported')) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`source ${source} never went idle`);
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('context sources over the browser socket', () => {
  it('imports a zip, deciding by the scripted model, with live progress', async () => {
    const view = await sdk.call('addContextSource', { name: 'Handbook', group: 'shared', kind: 'zip', decide: { by: 'model', logic: 'Leave out drafts.' } });
    const zip = new JSZip();
    zip.file('handbook/overtime.md', doc('Overtime'));
    zip.file('drafts/next-year.md', doc('Next year'));
    zip.file('logo.png', 'png');
    const ref = await upload('handbook.zip', await zip.generateAsync({ type: 'uint8array' }), 'application/zip');
    const started = await sdk.call('syncContextSource', { source: view.source.id, upload: ref });
    expect(started.sync?.status).toBe('running');
    await idle(view.source.id);
    const files = await sdk.call('sourceFiles', { source: view.source.id });
    const by = new Map(files.items.map((row) => [row.path, row]));
    expect(by.get('handbook/overtime.md')).toMatchObject({ decision: 'included', import: 'imported' });
    expect(by.get('drafts')).toMatchObject({ dir: true, decision: 'included' });
    expect(by.get('drafts/next-year.md')).toMatchObject({ decision: 'excluded', decidedBy: 'model:source_pick' });
    expect(by.get('logo.png')).toMatchObject({ decision: 'ruled-out' });
    const items = by.get('handbook/overtime.md')?.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    await expect(sdk.call('contextItem', { name: items[0] ?? 'hub/x' })).resolves.toMatchObject({ record: { group: 'shared', origin: { source: view.source.id } } });
    const decided = heard.filter((one) => one.source === view.source.id && one.change.type === 'decided');
    expect(decided.length).toBeGreaterThan(0);
    const after = await sdk.call('contextSource', { id: view.source.id });
    // the two folders count as included: their files are decided one by one
    expect(after).toMatchObject({ counts: { included: 3, excluded: 1, 'ruled-out': 1 }, sync: { status: 'done' } });
  });

  it('syncs a local folder: names in pages, decisions on the hub, uploads of the wanted files only', async () => {
    const view = await sdk.call('addContextSource', { name: 'My docs', group: 'shared', kind: 'local-folder', location: { label: 'Docs' }, decide: { by: 'model', logic: 'No drafts.' } });
    const folder: Readonly<Record<string, string>> = { 'docs/guide.md': doc('Guide'), 'docs/draft-plan.md': doc('Draft plan'), 'docs/photo.jpg': 'jpg' };
    const started = await sdk.call('syncContextSource', { source: view.source.id });
    const sync = started.sync;
    if (sync === undefined) throw new Error('no sync');
    const page = await sdk.call('sourceListPage', { source: view.source.id, sync: sync.id, files: listing(folder), done: true });
    expect(page.counts.listed).toBe(4);
    // the decisions come back live, and with them the files to upload
    let wanted: string[] = [];
    for (let i = 0; i < 400 && wanted.length === 0; i++) {
      wanted = heard.filter((one) => one.source === view.source.id).flatMap((one) => (one.change.type === 'wanted' ? one.change.paths : []));
      if (wanted.length === 0) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(wanted).toEqual(['docs/guide.md']);
    await expect(sdk.call('sourceWanted', { source: view.source.id })).resolves.toMatchObject({ paths: ['docs/guide.md'], sync: sync.id });
    for (const path of wanted) {
      const content = await upload(path.split('/').at(-1) ?? path, bytes(folder[path] ?? ''), 'text/markdown');
      await sdk.call('sourceFileReady', { source: view.source.id, sync: sync.id, path, content });
    }
    await idle(view.source.id);
    const files = await sdk.call('sourceFiles', { source: view.source.id, decision: 'included' });
    expect(files.items.filter((row) => !row.dir).map((row) => [row.path, row.import])).toEqual([['docs/guide.md', 'imported']]);
    const excluded = await sdk.call('sourceFiles', { source: view.source.id, decision: 'excluded' });
    expect(excluded.items.map((row) => row.path)).toEqual(['docs/draft-plan.md']);
    const audit = await sdk.call('sourceAudit', { source: view.source.id });
    expect(audit.items.map((line) => line.action)).toContain('sync-finished');
  });
});
