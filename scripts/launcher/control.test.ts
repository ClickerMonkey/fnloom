import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ControlRequestInput, Json } from '@fnloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { readCurrent } from '../../packages/hub/src/updates/stage.ts';
import { loadControlKey, mintToken } from '../../packages/hub/src/updates/tokens.ts';
import { serveControl } from '../../packages/hub/src/updates/wire.ts';
import { LauncherControl, type HubSlot } from './control.ts';

const temp = (name: string): string => mkdtempSync(join(tmpdir(), `fnloom-${name}-`));
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

/** A runtime folder for a version. */
function runtime(data: string, version: string): string {
  const path = join(data, 'runtimes', version);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'runtime.json'), JSON.stringify({ format: 1, version, hub: ['{root}/hub.mjs'] }));
  writeFileSync(join(path, '.verified'), JSON.stringify({ manifestSha256: `m-${version}` }));
  return path;
}

/** A slot whose hubs are pretend: a version is ready unless it is in `broken`. */
function fakeSlot(broken: readonly string[] = []): HubSlot & { readonly events: string[] } {
  const events: string[] = [];
  let current: HubSlot['current'] = { version: '1.0.0', launch: undefined };
  return {
    events,
    get current() { return current; },
    controlPath: '',
    stop: () => { events.push(`stop ${current.version}`); return Promise.resolve(); },
    start: (launch, version) => { events.push(`start ${version}`); current = { version, launch }; return Promise.resolve(); },
    ready: () => Promise.resolve(!broken.includes(current.version)),
  };
}

async function launcher(slot: HubSlot) {
  const data = temp('launcher');
  const { privateKey } = loadControlKey(data);
  const logs: string[] = [];
  const control = new LauncherControl({ data, slot, log: (event) => { logs.push(event); } });
  await control.start();
  closers.push(() => control.stop());
  const token = (caps: Parameters<typeof mintToken>[1]['caps'] = ['read', 'instances', 'progress'], update = 'upd_1') => mintToken(privateKey, { update, caps, iat: Date.now(), exp: Date.now() + 60_000 });
  const send = async (request: Omit<ControlRequestInput, 'id' | 'token'> & { token?: string }): Promise<Json> => {
    const response = await control.handle({ id: '1', token: request.token ?? token(), command: request.command, args: request.args ?? {}, dryRun: request.dryRun ?? false, ...(request.key === undefined ? {} : { key: request.key }) });
    if (!response.ok) throw new Error(response.error.message);
    return response.result;
  };
  return { control, data, token, send, logs };
}

describe('the launcher control', () => {
  it('stops the old hub, starts the new runtime and keeps it once it is ready, then makes it current', async () => {
    const slot = fakeSlot();
    const { data, send } = await launcher(slot);
    const path = runtime(data, '1.1.0');
    expect(await send({ command: 'instance.start', args: { runtime: path, version: '1.1.0', start: 10, ready: 10 }, key: 'k1' })).toEqual({ ok: true, version: '1.1.0' });
    expect(slot.events).toEqual(['stop 1.0.0', 'start 1.1.0']);
    // the same key answers again without a second swap
    await send({ command: 'instance.start', args: { runtime: path, version: '1.1.0' }, key: 'k1' });
    expect(slot.events).toHaveLength(2);
    expect(await send({ command: 'runtime.current', args: { version: '1.1.0' } })).toEqual({ version: '1.1.0' });
    expect(readCurrent(data)).toMatchObject({ version: '1.1.0', manifestSha256: 'm-1.1.0', previous: { version: '1.0.0', path: '' } });
    expect(await send({ command: 'launcher.instances' })).toEqual([{ id: 'active', version: '1.1.0', control: '' }]);
    expect(await send({ command: 'instance.ready' })).toEqual({ ready: true });
  });

  it('starts the old one again by itself when the new one is not ready', async () => {
    const slot = fakeSlot(['1.1.0']);
    const { data, send } = await launcher(slot);
    const result = await send({ command: 'instance.start', args: { runtime: runtime(data, '1.1.0'), version: '1.1.0', start: 10, ready: 10 } });
    expect(result).toMatchObject({ ok: false, restored: true });
    expect(slot.events).toEqual(['stop 1.0.0', 'start 1.1.0', 'stop 1.1.0', 'start 1.0.0']);
    expect(slot.current.version).toBe('1.0.0');
    await expect(send({ command: 'runtime.current', args: { version: '1.1.0' } })).rejects.toThrow("isn't the version running");
  });

  it('goes back to the runtime before and tells the hub', async () => {
    const slot = fakeSlot();
    const { data, send, token } = await launcher(slot);
    const path = runtime(data, '1.1.0');
    await send({ command: 'instance.start', args: { runtime: path, version: '1.1.0', start: 10, ready: 10 } });
    await send({ command: 'runtime.current', args: { version: '1.1.0' } });
    const told: string[] = [];
    const hub = await serveControl(join(data, 'run', 'h.sock').length < 100 && process.platform !== 'win32' ? join(data, 'run', 'h.sock') : `\\\\.\\pipe\\fnloom-lt-${String(Date.now())}`, (request) => {
      told.push(`${request.command} ${JSON.stringify(request.args)}`);
      return Promise.resolve({ id: request.id, ok: true, result: null });
    });
    closers.push(() => hub.close());
    Object.defineProperty(slot, 'controlPath', { value: hub.address });
    expect(await send({ command: 'runtime.rollback', token: token(['read', 'instances', 'progress'], 'upd_back') })).toMatchObject({ ok: true, version: '1.0.0' });
    expect(slot.current.launch).toBeUndefined();
    expect(readCurrent(data)?.version).toBe('1.0.0');
    expect(told[0]).toContain('update.finish');
  });

  it('refuses tokens it did not get, capabilities a token lacks, unknown commands, and a dry run only describes', async () => {
    const { send, token } = await launcher(fakeSlot());
    await expect(send({ command: 'instance.stop', token: 'x.y' })).rejects.toThrow('not signed');
    await expect(send({ command: 'instance.stop', token: token(['read']) })).rejects.toThrow('may not');
    await expect(send({ command: 'facts.read' })).rejects.toThrow('no command');
    expect(await send({ command: 'instance.stop', dryRun: true })).toMatchObject({ dryRun: true, would: 'instance.stop' });
    expect(await send({ command: 'instance.stop' })).toEqual({ stopped: true });
    await expect(send({ command: 'runtime.rollback' })).rejects.toThrow('no earlier version');
  });

  it('runs an installer only when its file is the one the release names, sandboxed, passing its commands on', async () => {
    const slot = fakeSlot();
    const { data, send, logs, control } = await launcher(slot);
    const dir = join(data, 'updates', 'upd_1');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'updater.mjs');
    writeFileSync(file, `
      process.on('message', (m) => {
        if (m.type === 'fnloom.updater.start') process.send({ type: 'fnloom.control', id: 'c1', to: 'launcher', command: 'launcher.instances', args: {}, token: m.token });
        if (m.type === 'fnloom.control.result') { process.send({ type: 'fnloom.updater.done', state: m.ok ? 'done' : 'failed' }); setTimeout(() => process.exit(0), 20); }
      });
    `);
    const sha512 = createHash('sha512').update(readFileSync(file)).digest('base64');
    await expect(send({ command: 'updater.run', args: { update: 'upd_1', file, dir, sha512: 'wrong' } })).rejects.toThrow('not the one');
    await expect(send({ command: 'updater.run', args: { update: 'upd_2', file, dir, sha512 } })).rejects.toThrow('another update');
    expect(await send({ command: 'updater.run', args: { update: 'upd_1', file, dir, sha512 } })).toEqual({ started: true });
    for (let i = 0; i < 100 && control.running('upd_1'); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(control.running('upd_1')).toBe(false);
    expect(logs).toContain('launcher.updater.done');
  });
});
