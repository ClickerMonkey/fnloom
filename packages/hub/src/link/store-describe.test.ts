/**
 * A kind system with a store, and a saved fn of its kind: the catalog re-describes that fn whenever the system's status
 * changes, and the store's readiness reports (and the handshake) wait on that. So the catalog's `check` must never
 * wait for the store to be ready, or a restart and every store move stalled until the hold ran out (2 minutes each).
 * The rig keeps the real 2-minute hold; every step here must take well under a second.
 */
import { MAIN_INSTANCE, QualifiedName, SystemName, type KindDescription, type LinkSession, type StoreStatusReport } from '@fnloom/core';
import { g, kind, store, system, wireType } from '@fnloom/sdk';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADMIN, declOf, manifestFor } from '../catalog/fixtures.ts';
import { settle } from '../testing.ts';
import { FakeSystem, linkRig, pairDirectly, type LinkRig } from './rig.ts';

/** A kind system with a store, as schedule is. */
const planner = system('planner', { description: 'Reminders.' }).with({
  store: store({ description: 'Reminders and when they fire.' }),
  kinds: { reminder: kind({ description: 'A reminder.', applicability: 'When someone wants reminding.', payload: g.obj({ at: g.text() }) }) },
});
/** A saved fn of its kind. */
const desk = system('desk', { description: 'A desk.' }).with({
  fns: { lunch: planner.kinds.reminder.fn({ description: 'Lunch at noon.', payload: { at: '12:00' } }) },
});

const LUNCH = QualifiedName.parse('desk/lunch');
/** Far below the 2-minute hold: a step that waited on it fails. */
const QUICK = 2_000;

/** A description of a reminder returning `returns`. */
function described(returns: Parameters<typeof wireType>[0]): KindDescription {
  return { args: wireType(g.obj({})), returns: wireType(returns), deps: [], operations: { cancel: true, pause: false, undo: false, background: true }, examples: [{ args: {} }] };
}

/** A store report in `state`. */
function report(state: StoreStatusReport['state']): StoreStatusReport {
  return { state, engine: 'sqlite', migrations: { applied: [], pending: [] } };
}

/** How long `work` takes, in ms. */
async function timed(work: () => Promise<unknown>): Promise<number> {
  const started = Date.now();
  await work();
  return Date.now() - started;
}

let rig: LinkRig;
let plannerSystem: FakeSystem;
/** What the planner's kind says a reminder returns now. */
let returns: Parameters<typeof wireType>[0];
const ref = { system: SystemName.parse(planner.name), instance: MAIN_INSTANCE };
const link = (): LinkSession => ({ ...ref, boot: plannerSystem.boot });

beforeEach(async () => {
  rig = await linkRig();
  plannerSystem = new FakeSystem(rig.app, 'planner', await manifestFor(planner));
  returns = g.num();
  plannerSystem.behaviour.describe = (kind) => (kind === 'reminder' ? { problems: [], description: described(returns) } : { problems: ['unknown kind'] });
  await pairDirectly(rig, plannerSystem);
  await plannerSystem.start();
  await rig.stores.report(link(), report('ready'));
  // a saved fn of the planner's kind, described by the planner
  await rig.catalog.importManifest(await manifestFor(desk));
  expect((await rig.catalog.fn(LUNCH))?.decl.returns).toEqual(wireType(g.num()));
});
afterEach(() => rig.stop());

describe('a kind system with a store', () => {
  it('restarts and gets its store ready in moments, its fns described again once it is', { timeout: 10_000 }, async () => {
    plannerSystem.drop();
    await settle();
    plannerSystem.boot = 'b-2';
    returns = g.text();
    // the handshake syncs the instance's status, which re-describes desk/lunch: the store isn't ready yet
    expect(await timed(() => plannerSystem.start())).toBeLessThan(QUICK);
    expect(rig.stores.liveState(ref)).toBeUndefined();
    expect(rig.records.some((r) => r.msg === 'stores.held-refused')).toBe(false);
    expect(await timed(() => rig.stores.report(link(), report('preparing')))).toBeLessThan(QUICK);
    // the last description is kept while the store gets ready
    expect((await rig.catalog.fn(LUNCH))?.decl.returns).toEqual(wireType(g.num()));
    expect(await timed(() => rig.stores.report(link(), report('ready')))).toBeLessThan(QUICK);
    expect((await rig.catalog.fn(LUNCH))?.decl.returns).toEqual(wireType(g.text()));
  });

  it('moves its store in moments: the hub\'s writes and the system\'s reports while it moves never wait on the hold', { timeout: 10_000 }, async () => {
    returns = g.text();
    rig.stores.moving(ref, true);
    // what a move does: the system reports as it switches, and the hub writes the new placement on the instance's row
    expect(await timed(() => rig.stores.report(link(), report('moving')))).toBeLessThan(QUICK);
    expect(await timed(() => rig.instances.sync(ref, (record) => ({ ...record, store: { ...record.store, placement: { placement: 'hub' } } })))).toBeLessThan(QUICK);
    expect(await timed(() => rig.stores.report(link(), report('preparing')))).toBeLessThan(QUICK);
    rig.stores.moving(ref, false);
    expect(await timed(() => rig.stores.report(link(), report('ready')))).toBeLessThan(QUICK);
    expect((await rig.catalog.fn(LUNCH))?.decl.returns).toEqual(wireType(g.text()));
    expect(rig.records.some((r) => r.msg === 'stores.held-refused')).toBe(false);
  });

  it('still holds someone authoring a fn of its kind until the store is ready', { timeout: 10_000 }, async () => {
    await rig.stores.report(link(), report('preparing'));
    const saving = rig.catalog.declare(SystemName.parse(desk.name), { ...declOf(await manifestFor(desk), 'lunch'), name: 'tea' }, ADMIN);
    const state = { saved: false };
    void saving.then(() => { state.saved = true; });
    await settle(5);
    expect(state.saved).toBe(false);
    await rig.stores.report(link(), report('ready'));
    expect((await saving).added).toEqual(['desk/tea']);
  });
});
