/**
 * The context sweep and the owner-aware background check: what it compares
 * (never two people's personal items; a person's own against shared only for them), what it proposes (a merge with a
 * combined text, a contradiction, a link, a split, a move, a recheck), its options, and that no finding ever shows one
 * person's private item to another.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ActorId, personGroupId, QualifiedName, RunId, SystemName, type ContextRecord, type UserActor } from '@fnloom/core';
import { ALICE, BOB, HUB_ACTOR, resourcesRig } from '../resources/testing.ts';
import { RuleDecider } from '../questions/testing.ts';
import type { Asking } from '../resources/index.ts';
import { comparison, withDefaults } from './sweep.ts';

type Rig = Awaited<ReturnType<typeof resourcesRig>>;

const ADMIN = ActorId.parse('act_admin');
const alice: Asking = { actor: ALICE };
const bob: Asking = { actor: BOB };
const admin: Asking = { actor: ADMIN };
const signal = AbortSignal.timeout(60_000);

function person(id: ActorId, name: string, role: UserActor['role'] = 'member'): UserActor {
  return { id, kind: 'user', name, email: `${name.toLowerCase()}@example.test`, role, about: '', createdAt: 0, disabled: false };
}

/** The decision model: yes for pairs whose texts are named together, by question. */
function decider(pairs: { same?: ReadonlyArray<readonly [string, string]>; disagree?: ReadonlyArray<readonly [string, string]>; related?: ReadonlyArray<readonly [string, string]>; split?: readonly string[] }): RuleDecider {
  const both = (list: ReadonlyArray<readonly [string, string]> | undefined, instructions: string, input: string): boolean =>
    (list ?? []).some(([x, y]) => (input.includes(x) && instructions.includes(y)) || (input.includes(y) && instructions.includes(x)));
  return new RuleDecider((instructions, input) => {
    if (instructions.includes('one combined item would be enough')) return both(pairs.same, instructions, input) ? 0.9 : 0.1;
    if (instructions.includes('cannot both be true')) return both(pairs.disagree, instructions, input) ? 0.9 : 0.1;
    if (instructions.includes('closely related')) return both(pairs.related, instructions, input) ? 0.9 : 0.1;
    if (instructions.includes('several separate pieces')) return (pairs.split ?? []).some((text) => input.includes(text)) ? 0.9 : 0.1;
    return 0.1;
  });
}

let r: Rig;

/** An item that must be there. */
async function got(name: QualifiedName): Promise<ContextRecord> {
  const record = await r.store.table('context').get(name);
  if (record === undefined) throw new Error(`no ${name}`);
  return record;
}
type Names = Record<'aliceCoffee' | 'bobCoffee' | 'aliceOpens' | 'order1' | 'order2' | 'opens' | 'opens9' | 'parking' | 'mixed', QualifiedName>;
let names: Names;
beforeEach(async () => {
  r = await resourcesRig({ owners: true });
  await r.store.table('actors').put(person(ALICE, 'Alice'));
  await r.store.table('actors').put(person(BOB, 'Bob'));
  await r.store.table('actors').put(person(ADMIN, 'Ada', 'admin'));
  await r.store.table('actors').put({ id: HUB_ACTOR, kind: 'system', system: SystemName.parse('hub'), name: 'hub', about: '', createdAt: 0, disabled: false });
  const write = async (text: string, who: Asking, scope: 'user' | 'everyone'): Promise<QualifiedName> => {
    r.time.now += 1000;
    return (await r.context.remember({ text, scope }, who)).name;
  };
  names = {
    aliceCoffee: await write('I take my coffee black.', alice, 'user'),
    bobCoffee: await write('I take my coffee with milk.', bob, 'user'),
    aliceOpens: await write('For me the office opens at 7.', alice, 'user'),
    order1: await write('Team coffee is ordered on Mondays.', admin, 'everyone'),
    order2: await write('The team orders coffee every Monday.', admin, 'everyone'),
    opens: await write('The office opens at 8.', admin, 'everyone'),
    opens9: await write('The office opens at 9 on Fridays only.', admin, 'everyone'),
    parking: await write('Visitors park in bay C.', admin, 'everyone'),
    mixed: await write('Wifi password is on the fridge. Bins go out on Thursday.', admin, 'everyone'),
  };
  r.metadataModel.model = { model: 'writer', provider: 'test' };
});

const proposalsOf = async (who: Asking): Promise<Array<{ kind: string; items: readonly string[] }>> => (await r.owners.proposals({ mine: false }, who)).items.map((one) => ({ kind: one.kind, items: one.items }));

describe('the sweep', () => {
  it('proposes a merge with one combined text, a contradiction, a link and a split in a shared group', async () => {
    r.decisions.decider = decider({
      same: [['ordered on Mondays', 'every Monday']], disagree: [['opens at 8', 'opens at 9']], related: [['opens at 8', 'park in bay C']], split: ['Wifi password'],
    });
    // the writing model: a combined text for the merge, the parts for the split (whichever comes first)
    const write = (prompt: string): string => (prompt.includes('Wifi password') ? JSON.stringify({ questions: [
      { question: 'Where is the wifi password?', when: 'When joining the wifi.', askedBy: 'person', validUntil: '', answer: 'Wifi password is on the fridge.' },
      { question: 'Which day do the bins go out?', when: 'When taking the bins out.', askedBy: 'person', validUntil: '', answer: 'Bins go out on Thursday.' },
    ] }) : 'Team coffee is ordered every Monday.');
    r.chat.answer(write, write);
    const summary = await r.sweep.sweep({ groups: ['shared'] }, admin, signal);
    expect(summary.proposed).toMatchObject({ merge: 1, contradiction: 1, link: 1, split: 1 });
    const page = await r.owners.proposals({}, admin);
    const merge = page.items.find((one) => one.kind === 'merge');
    expect(merge?.changes).toEqual(expect.arrayContaining([expect.objectContaining({ name: names.order2, patch: { text: 'Team coffee is ordered every Monday.' } })]));
    expect(merge?.merge).toEqual({ keep: names.order2, drop: names.order1 });
    // both texts are there to compare with the combined one
    expect(merge?.details.map((one) => one.text)).toEqual(expect.arrayContaining(['Team coffee is ordered on Mondays.', 'The team orders coffee every Monday.']));
    const split = page.items.find((one) => one.kind === 'split');
    expect(split?.parts?.map((one) => one.text)).toEqual(['Wifi password is on the fridge.', 'Bins go out on Thursday.']);
    // the group keeps its last sweep
    expect((await r.owners.tree(admin)).groups.find((one) => one.id === 'shared')?.sweep?.last?.items).toBe(summary.items);
    // swept again (since the last sweep): nothing new to start from, nothing proposed twice
    const again = await r.sweep.sweep({ groups: ['shared'] }, admin, signal);
    expect(again.proposals).toEqual([]);
  });

  it('never compares two people\'s own items, and shows a person\'s finding against shared to them alone', async () => {
    const decided = decider({ disagree: [['coffee black', 'with milk'], ['opens at 7', 'opens at 8']] });
    r.decisions.decider = decided;
    // Alice sweeps her own memories against what is shared
    await r.sweep.sweep({ groups: [personGroupId(ALICE)], since: 'all' }, alice, signal);
    // Bob sweeps his
    await r.sweep.sweep({ groups: [personGroupId(BOB)], since: 'all' }, bob, signal);
    const all = await r.store.table('contextProposals').find({ limit: 100 });
    // Alice's and Bob's coffee were never compared
    for (const one of all.items) expect(one.items.includes(names.aliceCoffee) && one.items.includes(names.bobCoffee)).toBe(false);
    const asked = decided.calls.map((call) => `${String(call.input)} ${JSON.stringify(call.questions)}`);
    expect(asked.some((text) => text.includes('coffee black') && text.includes('with milk'))).toBe(false);
    // her own item against the shared one: a proposal for her, about her item only
    const hers = (await r.owners.proposals({}, alice)).items;
    expect(hers).toHaveLength(1);
    expect(hers[0]).toMatchObject({ kind: 'contradiction', decider: ALICE, changes: [{ name: names.aliceOpens, patch: { status: 'hidden' } }] });
    // Bob sees nothing of hers, the admin can't see her personal memory either
    expect(await proposalsOf(bob)).toEqual([]);
    expect((await r.owners.proposals({}, admin)).items.flatMap((one) => one.items)).not.toContain(names.aliceOpens);
  });

  it('keeps to what the person running it manages, by its options', async () => {
    r.decisions.decider = decider({ same: [['ordered on Mondays', 'every Monday']] });
    await expect(r.sweep.sweep({ groups: ['shared'] }, bob, signal)).rejects.toMatchObject({ status: 403 });
    await expect(r.sweep.sweep({ groups: [personGroupId(ALICE)] }, bob, signal)).rejects.toMatchObject({ status: 404 });
    // only contradictions asked for: the duplicate is not proposed
    const only = await r.sweep.sweep({ groups: ['shared'], findings: ['contradiction'] }, admin, signal);
    expect(only.proposals).toEqual([]);
    expect(withDefaults({}, { since: 'all', nearest: 3 }, { nearest: 6, max: 100 })).toMatchObject({ since: 'all', nearest: 3, max: 100, compare: ['same_owner', 'same_group', 'own_vs_shared'] });
  });

  it('proposes a recheck for an answer past its date, with no model', async () => {
    r.decisions.decider = new RuleDecider(() => 0, 'none');
    const parking = await got(names.parking);
    await r.store.table('context').put({ ...parking, validUntil: r.time.now - 1 });
    const summary = await r.sweep.sweep({ groups: ['shared'], since: 'all' }, admin, signal);
    expect(summary.problem).toContain('No decision model');
    expect(summary.proposed).toEqual({ recheck: 1 });
  });

  it('compares by the comparisons allowed', async () => {
    const rows = await r.owners.rows();
    const asker = await r.owners.asker(admin);
    const get = got;
    const all = new Set(['same_owner', 'same_group', 'own_vs_shared', 'across_groups'] as const);
    expect(comparison(await get(names.aliceCoffee), await get(names.bobCoffee), r.owners, rows, asker, all)).toBeUndefined();
    expect(comparison(await get(names.aliceCoffee), await get(names.aliceOpens), r.owners, rows, asker, all)).toBe('same_owner');
    expect(comparison(await get(names.aliceOpens), await get(names.opens), r.owners, rows, asker, all)).toBe('own_vs_shared');
    expect(comparison(await get(names.aliceOpens), await get(names.opens), r.owners, rows, asker, new Set(['same_group']))).toBeUndefined();
  });
});

describe('the background check, owner-aware', () => {
  it('never flags two people\'s items, and proposes a person\'s newer fact replaces their older one', async () => {
    r.decisions.decider = decider({ disagree: [['coffee black', 'with milk'], ['coffee black', 'tea only']] });
    await r.questions.checker.check(names.bobCoffee, signal);
    expect((await r.store.table('context').get(names.aliceCoffee))?.contradiction).toBeUndefined();
    expect((await r.store.table('context').get(names.bobCoffee))?.contradiction).toBeUndefined();
    r.time.now += 1000;
    const tea = (await r.context.remember({ text: 'I drink tea only now.', scope: 'user' }, { actor: ALICE, run: RunId.parse('run_x1') })).name;
    await r.questions.checker.check(tea, signal);
    const supersede = (await r.owners.proposals({}, alice)).items.find((one) => one.kind === 'supersede');
    expect(supersede).toMatchObject({ decider: ALICE, changes: [{ name: names.aliceCoffee, patch: { status: 'hidden' } }] });
    expect((await r.store.table('context').get(tea))?.contradiction).toBeUndefined();
  });
});

describe('the sweep and context too small to be useful', () => {
  it('proposes merging an item that is only a title into a neighbour, with no model needed', async () => {
    r.decisions.decider = decider({});
    const parking = await got(names.parking);
    // kept before the check existed: a title with nothing under it
    const thin = { ...parking, name: QualifiedName.parse('memory/parking-title-1a2b3c4d'), decl: { ...parking.decl, name: 'parking-title-1a2b3c4d', description: 'Parking', content: '## Parking' } } satisfies ContextRecord;
    await r.store.table('context').put(thin);
    const summary = await r.sweep.sweep({ groups: ['shared'], since: 'all' }, admin, signal);
    const page = await r.owners.proposals({}, admin);
    const merge = page.items.find((one) => one.kind === 'merge' && one.merge?.drop === thin.name);
    expect(summary.proposed['merge']).toBeGreaterThanOrEqual(1);
    expect(merge?.reason).toContain('only a title');
    expect(merge?.changes).toEqual(expect.arrayContaining([expect.objectContaining({ name: thin.name, patch: { status: 'hidden' } })]));
  });
});
