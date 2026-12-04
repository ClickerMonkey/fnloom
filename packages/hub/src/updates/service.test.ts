import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mintId, type Json, type RunId, type UserActor } from '@fnloom/core';
import { z } from 'zod';
import type { NotificationInput } from '../chat/index.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLog, testStore } from '../testing.ts';
import { UpdateService } from './service.ts';
import { packTarGz } from './tar.ts';
import { callControl, serveControl } from './wire.ts';

const pair = generateKeyPairSync('ed25519');
const KEY = { keyId: 'unit-test-key', publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
const temp = (name: string): string => mkdtempSync(join(tmpdir(), `fnloom-${name}-`));
const signedFile = (path: string, bytes: Buffer): void => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, bytes); writeFileSync(`${path}.sig`, sign(null, bytes, pair.privateKey).toString('base64')); };
const hashes = (bytes: Buffer) => ({ size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') });

/** A feed folder with one version, its runtime bundle and a stand-in installer. */
function feed(version: string, extra: { destructive?: boolean } = {}): string {
  const dir = temp('svc-feed');
  const bundle = temp('svc-bundle');
  writeFileSync(join(bundle, 'runtime.json'), JSON.stringify({ format: 1, version }));
  const tar = packTarGz(bundle);
  writeFileSync(join(dir, 'runtime.tar.gz'), tar);
  writeFileSync(join(dir, 'updater.mjs'), 'export {};');
  const artifacts = [
    { id: `runtime-${process.platform}-${process.arch}`, name: 'runtime.tar.gz', url: pathToFileURL(join(dir, 'runtime.tar.gz')).href, ...hashes(tar) },
    { id: 'updater', name: 'updater.mjs', url: pathToFileURL(join(dir, 'updater.mjs')).href, ...hashes(Buffer.from('export {};')) },
  ];
  const manifest = {
    format: 1, product: 'fnloom', version, channel: 'stable', date: 'x', keyId: KEY.keyId, notes: { title: 'New things' },
    update: {
      fromAtLeast: '1.0.0', rolling: true, frontendRefresh: 'soft', apiEpoch: 1, apiAccepts: [1], schema: { epoch: 1, readsFrom: 0, minReader: 1 }, systems: { protocol: { min: 1, max: 2 } },
      runtime: { nodeRange: '>=22' }, actions: [{ id: 'after', when: 'after', who: 'admin', text: 'Look around.' }],
      destructive: extra.destructive === true ? [{ id: 'd', what: 'Something goes.' }] : [],
    },
    artifacts,
  };
  signedFile(join(dir, 'releases', version, 'manifest.json'), Buffer.from(JSON.stringify(manifest)));
  signedFile(join(dir, 'channels', 'stable.json'), Buffer.from(JSON.stringify({ format: 1, channel: 'stable', latest: version, versions: [{ version, date: 'x', fromAtLeast: '1.0.0', rolling: true, frontendRefresh: 'soft', destructive: false, actions: 1, title: version }], generatedAt: 'x' })));
  return pathToFileURL(dir).href;
}

const ADMIN = mintId('actor');
const RUN = mintId('run');
const Asked = z.object({ id: z.string() });
const Backup = z.object({ made: z.boolean(), file: z.string() });

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

async function service(options: { feedUrl: string; launcher?: boolean }) {
  const data = temp('svc-data');
  const store = await testStore();
  const { log, records } = memoryLog();
  const notified: NotificationInput[] = [];
  const intake = { isHeld: false, hold() { this.isHeld = true; }, resume() { this.isHeld = false; }, held() { return this.isHeld; } };
  const cancelled: RunId[] = [];
  const queued: { leased: number; byType: Record<string, number> } = { leased: 0, byType: {} };
  let launcher: { address: string; requests: Array<{ command: string; token: string; args: Record<string, Json> }> } | undefined;
  if (options.launcher === true) {
    const requests: Array<{ command: string; token: string; args: Record<string, Json> }> = [];
    const server = await serveControl(join(data, 'run', 'launcher.sock').length < 100 && process.platform !== 'win32' ? join(data, 'run', 'launcher.sock') : `\\\\.\\pipe\\fnloom-test-${String(Date.now())}-${String(Math.random()).slice(2)}`, (request) => {
      requests.push({ command: request.command, token: request.token, args: request.args });
      return Promise.resolve({ id: request.id, ok: true, result: { started: true } });
    });
    closers.push(() => server.close());
    launcher = { address: server.address, requests };
  }
  const admin: UserActor = { id: ADMIN, kind: 'user', name: 'Admin', about: '', email: 'a@example.com', role: 'admin', createdAt: 1, disabled: false };
  await store.table('actors').insert(admin);
  const updates = new UpdateService({
    store, log, clock: () => Date.now(), data, version: '1.0.0', boot: 'boot_1', intake,
    settings: { baseUrl: options.feedUrl, keysFile: '', checkEvery: 60_000, drainSoft: 1_000, holdFor: 5_000, controlPath: '', launcher: launcher?.address ?? '' },
    notify: (input) => { notified.push(input); return Promise.resolve(); },
    checkType: (_type, value) => Promise.resolve(value === 'install' || value === 'cancel' ? [] : ['not one of the choices']),
    cancelRun: (run) => { cancelled.push(run); return Promise.resolve(); },
    backup: (file) => { writeFileSync(file, 'copy'); return Promise.resolve(true); },
    facts: () => Promise.resolve({ hub: { version: '1.0.0', steps: [], driver: 'sqlite', node: process.versions.node, platform: process.platform, arch: process.arch, launcher: false }, systems: [], extensions: [], settings: [] }),
    keys: [KEY], queue: () => Promise.resolve(queued),
  });
  await updates.start();
  closers.push(() => updates.stop());
  return { updates, store, data, notified, intake, cancelled, launcher, records, queued };
}

describe('the update service', () => {
  it('finds an update, tells the admins once, and keeps the settings', async () => {
    const { updates, notified } = await service({ feedUrl: feed('1.1.0') });
    await updates.check();
    await updates.check();
    const view = await updates.view();
    expect(view.available?.version).toBe('1.1.0');
    expect(view.lastCheck?.ok).toBe(true);
    expect(view.install.ok).toBe(false);
    expect(notified.filter((n) => n.key === 'update:available')).toHaveLength(1);
    await updates.setSettings({ check: false, channel: 'beta' });
    expect(updates.settings).toEqual({ check: false, autoInstall: false, channel: 'beta' });
    await updates.check();
  });

  it('says why a check failed', async () => {
    const { updates } = await service({ feedUrl: pathToFileURL(temp('empty')).href });
    await updates.check(true);
    expect((await updates.view()).lastCheck?.ok).toBe(false);
  });

  it('installs through the launcher with a token, and serves the installer the commands its token allows', async () => {
    const { updates, launcher, intake, store, notified, data } = await service({ feedUrl: feed('1.1.0', { destructive: true }), launcher: true });
    await updates.check();
    const row = await updates.install({ version: '1.1.0', allowData: false, dryRun: false }, ADMIN);
    const run = launcher?.requests.find((r) => r.command === 'updater.run');
    expect(run?.args['update']).toBe(row.id);
    const token = run?.token ?? '';
    const send = (command: string, args: Record<string, Json> = {}, key?: string): Promise<Json> => callControl(updates.address ?? '', { id: '1', token, command, args, ...(key === undefined ? {} : { key }) });

    expect(await send('plan.read')).toMatchObject({ update: row.id, to: '1.1.0' });
    expect(await send('instance.health')).toMatchObject({ ok: true, version: '1.0.0' });
    expect(await send('facts.read')).toMatchObject({ hub: { launcher: true } });
    expect(await send('db.probe', { id: 'runs.count', op: 'count', table: 'runs' })).toEqual({ id: 'runs.count', ok: true, value: 0 });
    expect(await send('db.probe', { id: 's', op: 'count', table: 'secrets' })).toMatchObject({ ok: false });
    expect(await send('db.probe', { id: 'x', op: 'exists', table: 'gone' })).toMatchObject({ ok: true, value: false });
    expect(await send('db.probe', { id: 'm', op: 'meta' })).toMatchObject({ ok: true });
    expect(await send('db.probe', { id: 'z', op: 'size' })).toMatchObject({ ok: true });

    // a question, answered in the app with its type checked
    const asked = await send('person.ask', { id: 'go', title: 'Install now?', why: 'A copy is made.', type: { name: 'text' } }, `${row.id}:confirm:1`).then((value) => Asked.parse(value));
    expect(notified.some((n) => n.key === `update-ask:${asked.id}`)).toBe(true);
    expect(await send('person.answer', { ask: asked.id })).toEqual({ status: 'open' });
    await expect(updates.answer(asked.id, 'maybe', ADMIN)).rejects.toThrow('not one of the choices');
    await updates.answer(asked.id, 'install', ADMIN);
    expect(await send('person.answer', { ask: asked.id })).toEqual({ status: 'answered', answer: 'install' });

    // the same key answers the stored result, once
    const again = await send('person.ask', { id: 'go', title: 'Install now?', type: { name: 'text' } }, `${row.id}:confirm:1`).then((value) => Asked.parse(value));
    expect(again.id).toBe(asked.id);

    expect(await send('runtime.stage', { version: '1.1.0' })).toMatchObject({ version: '1.1.0' });
    await expect(send('runtime.stage', { version: '9.9.9' })).rejects.toThrow('verified release notes');
    const backup = Backup.parse(await send('backup.make'));
    expect(existsSync(backup.file)).toBe(true);
    expect(await send('backup.list')).toHaveLength(1);
    await send('intake.hold', { what: 'work' });
    expect(intake.held()).toBe(true);
    expect(await send('drain.start', { soft: 1000 })).toEqual({ started: true });
    expect(await send('drain.status')).toMatchObject({ settled: true, left: 0 });
    await send('progress.report', { step: 'switch' });
    expect((await updates.view()).current?.state).toBe('starting');
    await send('update.heartbeat');
    await send('update.finish', { state: 'done', outcome: 'Updated to 1.1.0.' });
    expect(intake.held()).toBe(false);
    const done = await store.table('updates').get(row.id);
    expect(done?.state).toBe('done');
    expect((await updates.view()).actions.map((a) => a.id)).toEqual(['1.1.0:after']);
    // the audit
    expect((await store.table('updateCommands').find({ limit: 100 })).items.some((c) => c.command === 'backup.make' && c.ok)).toBe(true);
    // a finished update's token changes nothing more
    await expect(send('intake.hold')).rejects.toThrow('done');
    expect(existsSync(join(data, 'runtimes', '1.1.0', '.verified'))).toBe(true);
  });

  it('refuses a token from elsewhere, a capability it lacks and a command it does not know', async () => {
    const { updates, launcher } = await service({ feedUrl: feed('1.1.0'), launcher: true });
    await updates.check();
    const row = await updates.install({ version: '1.1.0', allowData: false, dryRun: false }, ADMIN);
    await expect(callControl(updates.address ?? '', { id: '1', token: 'forged.token', command: 'facts.read' })).rejects.toThrow('not signed');
    const weak = updates.mint(row.id, ['read'], Date.now() + 60_000);
    await expect(callControl(updates.address ?? '', { id: '1', token: weak, command: 'backup.make' })).rejects.toThrow('needs backup');
    await expect(callControl(updates.address ?? '', { id: '1', token: weak, command: 'instance.start' })).rejects.toThrow('no command');
    await expect(callControl(updates.address ?? '', { id: '1', token: updates.mint('upd_none', ['read'], Date.now() + 60_000), command: 'facts.read' })).rejects.toThrow('no such update');
    expect(launcher?.requests).toHaveLength(1);
    await expect(updates.install({ version: '1.1.0', allowData: false, dryRun: false }, ADMIN)).rejects.toThrow('under way');
  });

  it('only describes changes in a dry run, and lets holds lapse when the installer stops answering', async () => {
    const { updates, launcher, intake } = await service({ feedUrl: feed('1.1.0'), launcher: true });
    await updates.check();
    await updates.install({ version: '1.1.0', allowData: false, dryRun: true }, ADMIN);
    const token = launcher?.requests[0]?.token ?? '';
    expect(await callControl(updates.address ?? '', { id: '1', token, command: 'backup.make' })).toMatchObject({ dryRun: true, would: 'backup.make' });
    expect(intake.held()).toBe(false);
    const row2 = await updates.view();
    await callControl(updates.address ?? '', { id: '1', token, command: 'update.finish', args: { state: 'done' } });
    expect(row2.current?.dryRun).toBe(true);

    // a real hold that is never renewed
    const { updates: other, launcher: l2, intake: i2 } = await service({ feedUrl: feed('1.1.0'), launcher: true });
    await other.check();
    await other.install({ version: '1.1.0', allowData: false, dryRun: false }, ADMIN);
    await callControl(other.address ?? '', { id: '1', token: l2?.requests[0]?.token ?? '', command: 'intake.hold', args: { what: 'work' } });
    expect(i2.held()).toBe(true);
    const realNow = Date.now;
    Date.now = () => realNow() + 10_000;
    try { other.lapse(); } finally { Date.now = realNow; }
    expect(i2.held()).toBe(false);
  });

  it('refuses to install without a launcher, an update not found, or capabilities beyond the standard set', async () => {
    const { updates } = await service({ feedUrl: feed('1.1.0') });
    await expect(updates.install({ version: '1.1.0', allowData: false, dryRun: false }, ADMIN)).rejects.toThrow("isn't the update found");
    await updates.check();
    await expect(updates.install({ version: '1.1.0', allowData: false, dryRun: false }, ADMIN)).rejects.toThrow('fnloom start');
    await expect(updates.rollback(ADMIN)).rejects.toThrow('fnloom start');
    await expect(updates.checkCompatibility()).rejects.toThrow('no checker');
  });

  it('lists running runs and stops one, and marks actions done', async () => {
    const { updates, cancelled, store, queued } = await service({ feedUrl: feed('1.1.0') });
    await store.table('updateActions').insert({ id: 'v:a', version: 'v', action: { id: 'a', when: 'after', who: 'admin', blocking: true, text: 'Do it.' }, status: 'open' });
    await expect(updates.actionDone('v:a', true, ADMIN)).rejects.toThrow('needs doing');
    await updates.actionDone('v:a', false, ADMIN);
    await expect(updates.actionDone('nope', false, ADMIN)).rejects.toThrow('No such');
    await updates.stopWork(RUN, ADMIN);
    expect(cancelled).toEqual([RUN]);
    expect(await updates.activity()).toEqual([]);
    Object.assign(queued, { leased: 1, byType: { llm: 2 } });
    expect(await updates.activity()).toEqual([{ kind: 'model-call', id: 'model-calls', label: '2 model calls', stoppable: false }]);
  });
});
