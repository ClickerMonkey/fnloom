/**
 * A system store's admin operations (`store-ops.ts`), over fake store, move and backup services: each names the
 * instance asked for, else the system's default instance (its own default, else `main`, else the first paired), and
 * refuses a system the hub doesn't know; the backups list keeps "every instance" when none is named.
 */
import { ActorId, InstanceName, StoreMove, StoreView, SystemName, type InstanceRef, type StoreBackup } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { instanceRow, systemRow } from '../catalog/fixtures.ts';
import { testStore } from '../testing.ts';
import { storeInstance, storeOps, type StoreOpsHub } from './store-ops.ts';

const NOTES = SystemName.parse('notes');
const LAPTOP = InstanceName.parse('laptop');
const DESK = InstanceName.parse('desk');
const ADMIN = ActorId.parse('act_admin');
const key = (ref: InstanceRef) => `${ref.system}@${ref.instance}`;

/** An instance's move from the system to the hub, just started. */
const moveOf = (ref: InstanceRef): StoreMove => StoreMove.parse({
  move: 'move_abcdefgh', system: ref.system, instance: ref.instance, from: { placement: 'system' }, to: { placement: 'hub' }, phase: 'draining', runs: 'ask',
  running: [], progress: { tables: { done: 0, total: 0 }, rows: 0, bytes: { done: 0, total: 0 } }, startedAt: 1, by: ADMIN, backups: [],
});

/** The hub's store with a notes system and its instances, and services that say what they were asked. */
async function setup(defaultInstance?: InstanceName) {
  const store = await testStore();
  await store.table('systems').put(systemRow('notes', 'connected', defaultInstance === undefined ? {} : { defaultInstance }));
  await store.table('instances').put(instanceRow('notes', 'connected', { instance: LAPTOP, pairedAt: 2 }));
  await store.table('instances').put(instanceRow('notes', 'connected', { instance: DESK, pairedAt: 1 }));
  const asked: string[] = [];
  const hub: StoreOpsHub = {
    store,
    link: {
      stores: {
        view: (ref) => {
          asked.push(`view ${key(ref)}`);
          return Promise.resolve(StoreView.parse({ system: ref.system, instance: ref.instance, decl: { description: 'Notes.' }, placement: { placement: 'system' }, holding: false, backups: [] }));
        },
      },
      moves: {
        start: (ref, to, runs, by) => { asked.push(`move ${key(ref)} to ${to.placement} runs ${runs} by ${by}`); return Promise.resolve(moveOf(ref)); },
        state: (ref) => { asked.push(`state ${key(ref)}`); return ref.instance === LAPTOP ? moveOf(ref) : undefined; },
        answer: (ref, answer) => { asked.push(`answer ${key(ref)} ${answer}`); return moveOf(ref); },
      },
      storeBackups: {
        list: (system, instance) => { asked.push(`backups ${system}@${instance ?? 'every'}`); return Promise.resolve<StoreBackup[]>([]); },
        remove: (ref, backup, by) => { asked.push(`delete ${key(ref)} ${backup} by ${by}`); return Promise.resolve({ deleted: true }); },
      },
    },
  };
  return { hub, asked, ops: storeOps(hub) };
}

describe('a system store\'s admin operations', () => {
  it('acts on the instance asked for, else the default instance, and refuses a system it doesn\'t know', async () => {
    const { hub, asked, ops } = await setup();
    await ops.view({ system: NOTES, instance: LAPTOP });
    // no `main` and no default set: the first one paired
    await ops.view({ system: NOTES });
    expect(asked).toEqual(['view notes@laptop', 'view notes@desk']);
    expect(await storeInstance((await setup(LAPTOP)).hub, NOTES, undefined)).toEqual({ system: NOTES, instance: LAPTOP });
    await expect(storeInstance(hub, SystemName.parse('ghost'), undefined)).rejects.toThrow('no system ghost');
  });

  it('starts a move (asking about runs by default), reads its state, answers it, and lists and deletes backups', async () => {
    const { asked, ops } = await setup(LAPTOP);
    await ops.move({ system: NOTES, to: { placement: 'hub' } }, ADMIN);
    await ops.move({ system: NOTES, instance: DESK, to: { placement: 'system' }, runs: 'cancel' }, ADMIN);
    expect(await ops.moveState({ system: NOTES })).toMatchObject({ move: { instance: 'laptop' } });
    expect(await ops.moveState({ system: NOTES, instance: DESK })).toEqual({});
    expect(await ops.answer({ system: NOTES, answer: 'wait' })).toMatchObject({ instance: 'laptop' });
    await ops.backups({ system: NOTES });
    await ops.backups({ system: NOTES, instance: LAPTOP });
    expect(await ops.backupDelete({ system: NOTES, backup: 'old.db' }, ADMIN)).toEqual({ deleted: true });
    expect(asked).toEqual([
      'move notes@laptop to hub runs ask by act_admin', 'move notes@desk to system runs cancel by act_admin', 'state notes@laptop', 'state notes@desk',
      'answer notes@laptop wait', 'backups notes@every', 'backups notes@laptop', 'delete notes@laptop old.db by act_admin',
    ]);
  });
});
