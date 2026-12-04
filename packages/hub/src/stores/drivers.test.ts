/**
 * The database drivers an external store needs, installed by the hub on demand: nothing when the system's folder
 * already resolves them (the repository, a zip's own `node_modules`) or the hub didn't install it; otherwise the
 * engine's packages go into the drivers folder at the versions the system's `system.json` names, one install at a
 * time; a failed install is refused saying what to do.
 */
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError } from '@ayepi/core';
import { InstanceName, SystemName, type InstanceRecord, type InstanceRef } from '@fnloom/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '../testing.ts';
import { STORE_DRIVER_MISSING, StoreDrivers, type DriverInstaller } from './drivers.ts';

const REF: InstanceRef = { system: SystemName.parse('schedule'), instance: InstanceName.parse('main') };
const SCHEDULE_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'systems', 'schedule');

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'harness-drivers-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** An instance row the hub installed from `cwd`. */
function installedAt(cwd: string): Pick<InstanceRecord, 'system' | 'instance' | 'installed'> {
  return {
    system: REF.system, instance: REF.instance,
    installed: {
      name: REF.system, instance: REF.instance, source: { path: cwd }, dir: cwd, command: { run: 'node', args: [], env: {}, cwd }, version: '0.1.0',
      autoStart: true, restart: { policy: 'on-failure', backoff: 1_000, maxPerHour: 5 }, status: 'stopped', installedBy: 'actor_test', installedAt: 0,
    },
  };
}

/** An installer that records what it was asked for, and fails when told to. */
function recording(fail?: string): DriverInstaller & { readonly asked: Array<{ dir: string; specs: readonly string[] }> } {
  const asked: Array<{ dir: string; specs: readonly string[] }> = [];
  return {
    asked,
    installPackages: (into, specs) => {
      asked.push({ dir: into, specs });
      return fail === undefined ? Promise.resolve() : Promise.reject(new Error(`${fail}\nnpm ERR! more detail`));
    },
  };
}

/** A system folder outside the repository (no node_modules above it to resolve from), with schedule's system.json. */
async function lonelySystem(): Promise<string> {
  const folder = join(dir, 'system');
  await mkdir(folder);
  await copyFile(join(SCHEDULE_DIR, 'system.json'), join(folder, 'system.json'));
  return folder;
}

describe('store drivers', () => {
  it('installs nothing when the system resolves the drivers itself, or when the hub did not install it', async () => {
    const installer = recording();
    const drivers = new StoreDrivers({ dir: join(dir, 'drivers'), installer, log: memoryLog().log });
    // in the repository, pg, tedious and tarn are the SDK's dev dependencies
    await drivers.ensure(installedAt(SCHEDULE_DIR), REF, 'postgres');
    await drivers.ensure(installedAt(SCHEDULE_DIR), REF, 'sqlserver');
    await drivers.ensure({ system: REF.system, instance: REF.instance }, REF, 'postgres');
    expect(installer.asked).toEqual([]);
  });

  it('installs the engine\'s drivers into the drivers folder, at the versions system.json names', async () => {
    const installer = recording();
    const folder = join(dir, 'drivers');
    const drivers = new StoreDrivers({ dir: folder, installer, log: memoryLog().log });
    const system = await lonelySystem();
    await drivers.ensure(installedAt(system), REF, 'sqlserver');
    expect(installer.asked).toEqual([{ dir: folder, specs: ['tedious@^20.0.0', 'tarn@^3.0.2'] }]);
    // a package.json of its own, so npm installs into this folder
    expect(JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'))).toMatchObject({ private: true });
  });

  it('refuses with what to do when the install fails', async () => {
    const drivers = new StoreDrivers({ dir: join(dir, 'drivers'), installer: recording('npm ERR! network unreachable'), log: memoryLog().log });
    const system = await lonelySystem();
    const refused = await drivers.ensure(installedAt(system), REF, 'postgres').catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused instanceof ApiError ? refused.code : '').toBe(STORE_DRIVER_MISSING);
    expect(refused instanceof Error ? refused.message : '').toMatch(/couldn't install the Postgres driver schedule@main's store needs \(pg@\^8\.23\.1\): npm ERR! network unreachable\. .*npm install --prefix/);
  });
});
