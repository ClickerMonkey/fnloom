/**
 * The schedule system with the SDK test kit: it connects with the default limits and sends its manifest, and a fresh
 * person has no schedules and no history yet.
 */
import { readFileSync } from 'node:fs';
import { SystemPackageManifest } from '@fnloom/core';
import { packageProblems } from '@fnloom/sdk/server';
import { testHub, type TestSystem } from '@fnloom/sdk/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { schedule } from '../shared/index.ts';
import { scheduleEnv } from './env.ts';
import { createScheduleImpl } from './impl.ts';
import { scheduleMigrations } from './store.ts';

const packageManifest = SystemPackageManifest.parse(JSON.parse(readFileSync(new URL('../system.json', import.meta.url), 'utf8')));

describe('schedule', () => {
  let kit: TestSystem<'schedule', (typeof schedule)['defs']> | undefined;
  afterEach(async () => {
    await kit?.stop();
    kit = undefined;
  });

  it('is named as system.json says, which lists the store\'s drivers', () => {
    expect(schedule.name).toBe(packageManifest.name);
    expect(packageProblems(schedule, packageManifest)).toEqual([]);
  });

  it('connects with the default limits, sends its manifest, and a fresh person has no schedules or runs', async () => {
    kit = await testHub(schedule, createScheduleImpl({ settings: scheduleEnv.parse() }), { config: {}, serve: { store: { migrations: scheduleMigrations } } });
    expect(kit.hub.storeStatuses.at(-1)).toMatchObject({ state: 'ready', engine: 'sqlite' });
    expect(kit.hub.manifests).toHaveLength(1);
    expect((await kit.call('list', {})).result).toEqual({ items: [] });
    expect((await kit.call('history', {})).result).toEqual({ items: [] });
  });
});
