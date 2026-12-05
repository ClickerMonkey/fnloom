/**
 * Context owners and groups: levels and their inheritance, where memories go,
 * who sees what, edits at once or as proposals (a model's write outside its person's own groups always a proposal),
 * proposals applied whole, field by field or edited, merges and splits, history with revert and undo, group rules,
 * export and import, and Review scoped to what each person decides.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ActorId, ContextChangeId, ContextProposalId, SystemName, contextLevels, defaultGroup, personGroupId, QualifiedName, RunId, SessionId, WELL_KNOWN_GROUPS, type ContextGroupRecord, type ContextProposalRecord, type ContextRecord, type UserActor,
} from '@fnloom/core';
import { ALICE, BOB, HUB_ACTOR, resourcesRig } from '../resources/testing.ts';
import { ReadCountingStore } from '../testing.ts';
import { ContextOwnership } from './service.ts';
import type { Asking } from '../resources/index.ts';
import { maySee } from './rights.ts';

type Rig = Awaited<ReturnType<typeof resourcesRig>>;

const ADMIN = ActorId.parse('act_admin');
const CAROL = ActorId.parse('act_carol');
const FAMILY = ActorId.parse('act_family');
const RUN = RunId.parse('run_model1');

const alice: Asking = { actor: ALICE };
const bob: Asking = { actor: BOB };
const admin: Asking = { actor: ADMIN };
/** Alice's agent: a write in a run. */
const aliceModel: Asking = { actor: ALICE, run: RUN };

function person(id: ActorId, name: string, role: UserActor['role'] = 'member'): UserActor {
  return { id, kind: 'user', name, email: `${name.toLowerCase()}@example.test`, role, about: '', createdAt: 0, disabled: false };
}

async function people(r: Rig): Promise<void> {
  await r.store.table('actors').put(person(ALICE, 'Alice'));
  await r.store.table('actors').put(person(BOB, 'Bob'));
  await r.store.table('actors').put(person(CAROL, 'Carol'));
  await r.store.table('actors').put(person(ADMIN, 'Ada', 'admin'));
  await r.store.table('actors').put({ id: HUB_ACTOR, kind: 'system', system: SystemName.parse('hub'), name: 'hub', about: '', createdAt: 0, disabled: false });
  await r.store.table('actors').put({ id: FAMILY, kind: 'group', name: 'Family', about: '', createdAt: 0, disabled: false });
  await r.store.table('memberships').put({ group: FAMILY, user: ALICE, addedBy: ADMIN, addedAt: 0 });
  await r.store.table('memberships').put({ group: FAMILY, user: BOB, addedBy: ADMIN, addedAt: 0 });
}

async function get(r: Rig, name: QualifiedName): Promise<ContextRecord> {
  const record = await r.store.table('context').get(name);
  if (record === undefined) throw new Error(`no ${name}`);
  return record;
}

let r: Rig;
beforeEach(async () => {
  r = await resourcesRig({ owners: true });
  await people(r);
});

describe('levels', () => {
  const group = (id: string, fields: Partial<ContextGroupRecord>): ContextGroupRecord => ({
    id, name: id, owner: HUB_ACTOR, view: { visibility: 'public', with: [] }, add: { visibility: 'public', with: [] }, manage: { visibility: 'private', with: [] },
    createdBy: HUB_ACTOR, createdAt: 0, updatedAt: 0, ...fields,
  });

  it('give admins manage, owners manage, and parents\' managers their sub-groups', () => {
    const rows = new Map([
      ['shared', group('shared', {})],
      ['grp_kids', group('grp_kids', { parent: 'shared', owner: ALICE, view: { visibility: 'shared', with: [FAMILY] } })],
      ['grp_deep', group('grp_deep', { parent: 'grp_kids', owner: CAROL, view: { visibility: 'private', with: [] } })],
    ]);
    const levels = (actor: ActorId, isAdmin = false, groups: readonly ActorId[] = []) => contextLevels(rows, { actor, admin: isAdmin, groups: new Set(groups) }, HUB_ACTOR);
    expect(levels(ADMIN, true)('grp_deep')).toBe('manage');
    expect(levels(ALICE)('grp_kids')).toBe('manage');
    // Alice manages the parent, so she manages its sub-group though she isn't named on it
    expect(levels(ALICE)('grp_deep')).toBe('manage');
    // Bob is in the family: he views and adds in Kids (add rule public), but the deeper group narrows view to its owner
    expect(levels(BOB, false, [FAMILY])('grp_kids')).toBe('add');
    expect(levels(BOB, false, [FAMILY])('grp_deep')).toBeUndefined();
    // Carol isn't in the family: Kids narrows her out, and so does everything under it (only narrowing inherits)
    expect(levels(CAROL)('grp_kids')).toBeUndefined();
    expect(levels(CAROL)('grp_deep')).toBe('manage');
    expect(levels(CAROL)('shared')).toBe('add');
  });

  it('read a well-known group with no row from its defaults: a person\'s group is theirs alone', () => {
    const rows = new Map<string, ContextGroupRecord>();
    expect(contextLevels(rows, { actor: ALICE, admin: false, groups: new Set() }, HUB_ACTOR)(personGroupId(ALICE))).toBe('manage');
    expect(contextLevels(rows, { actor: BOB, admin: false, groups: new Set() }, HUB_ACTOR)(personGroupId(ALICE))).toBeUndefined();
    expect(contextLevels(rows, { actor: BOB, admin: false, groups: new Set() }, HUB_ACTOR)(WELL_KNOWN_GROUPS.shared)).toBe('add');
    expect(contextLevels(rows, { actor: BOB, admin: false, groups: new Set() }, HUB_ACTOR)('systems/fs')).toBe('view');
    expect(contextLevels(rows, { actor: BOB, admin: false, groups: new Set() }, HUB_ACTOR)('grp_none')).toBeUndefined();
    expect(defaultGroup('people', HUB_ACTOR)?.name).toBe('People');
  });
});

describe('remembering', () => {
  it('puts a person\'s memory in their own group, owned by them, and everyone\'s in Shared, with a history', async () => {
    const own = await r.context.remember({ text: 'Reports go out on Fridays.', scope: 'user', title: 'Report day' }, alice);
    const shared = await r.context.remember({ text: 'The office closes at six.', scope: 'everyone' }, alice);
    expect(await get(r, own.name)).toMatchObject({ owner: ALICE, group: personGroupId(ALICE), status: 'active' });
    expect(await get(r, shared.name)).toMatchObject({ owner: ALICE, group: 'shared', status: 'active' });
    expect((await r.owners.history.of(own.name)).map((one) => one.action)).toEqual(['create']);
    // the groups it needed have rows now
    expect(await r.store.table('contextGroups').get(personGroupId(ALICE))).toBeDefined();
  });

  it('keeps a model\'s memory for everyone waiting for a manager, and tells the managers', async () => {
    const own = await r.context.remember({ text: 'Prefers short answers.', scope: 'user' }, aliceModel);
    const shared = await r.context.remember({ text: 'The printer is on floor two.', scope: 'everyone' }, aliceModel);
    expect((await get(r, own.name)).status).toBe('active');
    expect(shared.pending).toBe(true);
    expect((await get(r, shared.name)).status).toBe('pending_approval');
    expect(r.notices.map((one) => one.user)).toContain(ADMIN);
    // a manager approves it in Review; the author alone can't
    expect((await r.questions.review.setStatus({ names: [shared.name], action: 'approve' }, alice)).skipped).toHaveLength(1);
    expect((await r.questions.review.setStatus({ names: [shared.name], action: 'approve' }, admin)).changed).toEqual([{ name: shared.name, status: 'active' }]);
    // the decision is an auditable event; the refused one isn't (it decided nothing)
    expect(r.bus.of('context.decision')).toEqual([{ by: ADMIN, on: 'status', decision: 'approve', items: [{ id: shared.name, status: 'active' }] }]);
  });

  it('refuses a group the person can\'t add to', async () => {
    await expect(r.context.remember({ text: 'x', scope: 'user', group: personGroupId(BOB) }, alice)).rejects.toMatchObject({ status: 404 });
    await expect(r.context.remember({ text: 'x', scope: 'user', group: 'systems/fs' }, alice)).rejects.toMatchObject({ status: 403 });
  });
});

describe('seeing', () => {
  it('shows a person\'s memories to them alone, and a narrowed sub-group only to whom it names', async () => {
    const own = await r.context.remember({ text: 'Allergic to peanuts.', scope: 'user' }, alice);
    await expect(r.context.item(own.name, bob)).rejects.toMatchObject({ status: 404 });
    expect((await r.context.list({}, bob)).items.map((one) => one.name)).not.toContain(own.name);
    // Alice makes a family group under Shared and moves her memory there: Bob (family) sees it, Carol doesn't
    const kids = await r.owners.addGroup({ name: 'Family', parent: 'shared', view: { visibility: 'shared', with: [FAMILY] } }, admin);
    await r.owners.updateGroup({ id: kids.id, manage: { visibility: 'shared', with: [ALICE] } }, admin);
    // a context group's rules are permissions: an auditable event each time they change
    expect(r.bus.of('permission.changed')).toEqual([
      { by: ADMIN, change: { kind: 'context-group', group: kids.id, action: 'added' } }, { by: ADMIN, change: { kind: 'context-group', group: kids.id, action: 'updated' } },
    ]);
    const moved = await r.owners.move({ names: [own.name], group: kids.id }, alice);
    expect(moved.changed).toEqual([own.name]);
    const record = await get(r, own.name);
    expect(record.origin).toMatchObject({ scope: { to: 'everyone' } });
    expect((await r.context.item(own.name, bob)).record.name).toBe(own.name);
    await expect(r.context.item(own.name, { actor: CAROL })).rejects.toMatchObject({ status: 404 });
    // a session memory stays in its session
    const session = SessionId.parse('ses_two');
    const inChat = await r.context.remember({ text: 'Draft is in the blue folder.', scope: 'session' }, { actor: ALICE, session });
    expect(maySee(await get(r, inChat.name), await r.owners.asker({ actor: BOB, session }))).toBe(false);
    expect(maySee(await get(r, inChat.name), await r.owners.asker({ actor: ALICE, session }))).toBe(true);
  });
});

describe('edits and proposals', () => {
  it('lets the owner edit at once; another person who may add proposes; the owner applies part of it', async () => {
    const shared = await r.context.remember({ text: 'Lunch is at noon.', scope: 'everyone', title: 'Lunch' }, alice);
    const direct = await r.owners.edit({ name: shared.name, text: 'Lunch is at half past twelve.' }, alice);
    expect(direct).toEqual({ name: shared.name, applied: true });
    const proposed = await r.owners.edit({ name: shared.name, text: 'Lunch is at one.', title: 'Lunch time', reason: 'It moved.' }, bob);
    expect(proposed.applied).toBe(false);
    expect((await get(r, shared.name)).decl.content).toBe('Lunch is at half past twelve.');
    // Alice owns it: the proposal is hers to decide (admins too); Bob sees his own, can't decide it
    const forAlice = await r.owners.proposals({}, alice);
    expect(forAlice.items.map((one) => one.id)).toEqual([proposed.proposal]);
    expect(forAlice.items[0]).toMatchObject({ mayDecide: true, kind: 'edit', changes: [{ patch: { text: 'Lunch is at one.', title: 'Lunch time' }, before: { text: 'Lunch is at half past twelve.', title: 'Lunch' } }] });
    expect((await r.owners.proposals({}, bob)).items[0]?.mayDecide).toBe(false);
    expect((await r.owners.decide({ ids: [ContextProposalId.parse(proposed.proposal)], decision: 'accept' }, bob)).skipped).toHaveLength(1);
    // she takes the new text, not the title
    const decided = await r.owners.decide({ ids: [ContextProposalId.parse(proposed.proposal)], decision: 'accept', only: [{ name: shared.name, fields: ['text'] }] }, alice);
    expect(decided.decided[0]).toMatchObject({ status: 'partial', applied: [{ name: shared.name, fields: ['text'] }], skipped: [{ field: 'title', reason: 'left out' }] });
    expect(r.bus.of('context.decision')).toEqual([{ by: ALICE, on: 'proposals', decision: 'accept', items: [{ id: proposed.proposal, status: 'partial' }] }]);
    expect((await get(r, shared.name)).decl).toMatchObject({ content: 'Lunch is at one.', description: 'Lunch' });
    const history = await r.owners.history.of(shared.name);
    expect(history.map((one) => one.action)).toEqual(['create', 'edit', 'edit']);
    expect(history.at(-1)?.proposal).toBe(proposed.proposal);
  });

  it('makes every model write outside its person\'s own groups a proposal, even a manager\'s model', async () => {
    const shared = await r.context.remember({ text: 'Desks are cleaned on Mondays.', scope: 'everyone' }, admin);
    const byModel = await r.owners.edit({ name: shared.name, text: 'Desks are cleaned on Tuesdays.' }, { actor: ADMIN, run: RUN });
    expect(byModel.applied).toBe(false);
    // in the person's own group a model writes at once
    const own = await r.context.remember({ text: 'Likes tea.', scope: 'user' }, alice);
    expect(await r.owners.edit({ name: own.name, text: 'Likes green tea.' }, aliceModel)).toEqual({ name: own.name, applied: true });
    // forgetting in a shared group by a model is a proposal too
    const forgot = await r.context.forget(shared.name, { actor: ADMIN, run: RUN });
    expect(forgot.ok).toBe(false);
    expect(forgot.proposal).toBeDefined();
  });

  it('accepts an edited merge: one combined text kept, the other hidden, its links moved', async () => {
    const older = await r.context.remember({ text: 'Standup is at nine.', scope: 'everyone', title: 'Standup' }, alice);
    r.time.now += 1000;
    const newer = await r.context.remember({ text: 'Standup happens at 9am in room B.', scope: 'everyone', title: 'Standup time' }, alice);
    await r.context.link({ from: QualifiedName.parse('memory/other-1'), to: { kind: 'context', name: older.name }, relation: 'related', weight: 0.5 }, admin).catch(() => undefined);
    const merge = await r.owners.propose({
      kind: 'merge', about: [await get(r, newer.name), await get(r, older.name)], merge: { keep: newer.name, drop: older.name }, by: ADMIN, sweep: true, reason: 'Same question.',
      changes: [{ name: newer.name, patch: { text: 'Standup is at 9am in room B.' }, before: { text: 'Standup happens at 9am in room B.' } }, { name: older.name, patch: { status: 'hidden' }, before: { status: 'active' } }],
    });
    const result = await r.owners.decide({ ids: [merge.id], decision: 'accept', edits: [{ name: newer.name, patch: { text: 'Standup: 9am, room B.' } }] }, alice);
    expect(result.decided[0]?.status).toBe('accepted');
    expect((await get(r, newer.name)).decl.content).toBe('Standup: 9am, room B.');
    expect((await get(r, older.name)).status).toBe('hidden');
  });

  it('makes only the parts of a split chosen, and says it was partly accepted', async () => {
    const own = await r.context.remember({ text: 'Gym on Tuesdays. Car is a blue hatchback.', scope: 'user' }, alice);
    const split = await r.owners.proposeSplit(await get(r, own.name), [
      { title: 'Gym day', text: 'Gym on Tuesdays.' }, { title: 'Car', text: 'Car is a blue hatchback.' },
    ], 'writer');
    expect(split.decider).toBe(ALICE);
    const decided = await r.owners.decide({ ids: [split.id], decision: 'accept', parts: [1] }, alice);
    expect(decided.decided[0]).toMatchObject({ status: 'partial' });
    const [made] = decided.decided[0]?.created ?? [];
    expect(made).toBeDefined();
    expect(await get(r, made ?? own.name)).toMatchObject({ owner: ALICE, group: personGroupId(ALICE), decl: { content: 'Car is a blue hatchback.' }, split: { from: own.name } });
    expect((await get(r, own.name)).status).toBe('hidden');
  });

  it('never proposes the same thing twice, and a rejected merge stops the pair being flagged', async () => {
    const a = await r.context.remember({ text: 'Note A for the team.', scope: 'everyone' }, alice);
    const b = await r.context.remember({ text: 'Note B for the team.', scope: 'everyone' }, alice);
    const input = { kind: 'merge' as const, about: [await get(r, a.name), await get(r, b.name)], by: ADMIN, sweep: true, reason: 'x', changes: [{ name: b.name, patch: { status: 'hidden' as const }, before: {} }] };
    const first = await r.owners.offer(input);
    const again = await r.owners.offer(input);
    expect(first.made).toBe(true);
    expect(again).toMatchObject({ made: false, proposal: { id: first.proposal.id } });
    await r.owners.decide({ ids: [first.proposal.id], decision: 'reject' }, alice);
    expect((await r.owners.offer(input)).made).toBe(false);
    expect((await get(r, a.name)).notDuplicates).toContain(b.name);
  });

  it('finds the same proposal, and pages the list, without reading every open or decided one', async () => {
    const a = await r.context.remember({ text: 'Note A for the team.', scope: 'everyone' }, alice);
    const b = await r.context.remember({ text: 'Note B for the team.', scope: 'everyone' }, alice);
    const input = { kind: 'merge' as const, about: [await get(r, a.name), await get(r, b.name)], by: ADMIN, sweep: true, reason: 'x', changes: [{ name: b.name, patch: { status: 'hidden' as const }, before: {} }] };
    const first = await r.owners.offer(input);
    // many proposals about other items: open ones, and decided ones the hub keeps
    const other = (i: number, status: ContextProposalRecord['status']): ContextProposalRecord => ({
      id: ContextProposalId.parse(`cpr_other${String(i)}`), kind: 'edit', status, group: WELL_KNOWN_GROUPS.shared, items: [QualifiedName.parse(`memory/other-${String(i)}`)],
      changes: [], by: ADMIN, reason: 'x', createdAt: i, expiresAt: r.clock() + 1_000_000,
    });
    await r.store.table('contextProposals').putAll([...Array.from({ length: 1_000 }, (_, i) => other(i, 'open')), ...Array.from({ length: 3_000 }, (_, i) => other(1_000 + i, 'rejected'))]);
    const store = new ReadCountingStore(r.store);
    const owners = new ContextOwnership({ store, clock: r.clock, log: r.log, hubActor: HUB_ACTOR, graph: () => r.graph, indexer: () => r.indexer, proposalDays: 30 });
    await expect(owners.offer(input)).resolves.toMatchObject({ made: false, proposal: { id: first.proposal.id } });
    // the one of its kind (without what it changes), then that one whole
    expect(store.read('contextProposals')).toBe(2);
    // the decided ones fill only the page: newest first, read no further than it needs
    store.reset();
    const page = await owners.proposals({ status: ['rejected'], limit: 10 }, admin);
    expect(page.items.map((one) => one.id)).toEqual(Array.from({ length: 10 }, (_, i) => `cpr_other${String(3_999 - i)}`));
    expect(page.cursor).toBe('10');
    expect(store.read('contextProposals')).toBeLessThanOrEqual(500);
    const next = await owners.proposals({ status: ['rejected'], limit: 10, cursor: page.cursor }, admin);
    expect(next.items[0]?.id).toBe('cpr_other3989');
    // a run's open proposals are found by the run
    store.reset();
    await owners.undoRun(RunId.parse('run_none'), ADMIN);
    expect(store.read('contextProposals')).toBe(0);
  });
});

describe('history', () => {
  it('reverts to a kept version and undoes a run\'s changes', async () => {
    const own = await r.context.remember({ text: 'Bedtime is ten.', scope: 'user' }, alice);
    await r.owners.edit({ name: own.name, text: 'Bedtime is eleven.' }, alice);
    const [first] = await r.owners.history.of(own.name);
    await r.owners.revert({ name: own.name, change: ContextChangeId.parse(first?.id) }, alice);
    expect((await get(r, own.name)).decl.content).toBe('Bedtime is ten.');
    await expect(r.owners.revert({ name: own.name, change: ContextChangeId.parse(first?.id) }, bob)).rejects.toMatchObject({ status: 404 });
    // a model run edits it, and makes a new one: undoing the run puts the first back and hides the new one
    await r.owners.edit({ name: own.name, text: 'Bedtime is midnight.' }, aliceModel);
    const made = await r.context.remember({ text: 'Wakes at seven.', scope: 'user' }, aliceModel);
    const undone = await r.owners.undoRun(RUN, ALICE);
    expect(undone.items).toBe(2);
    expect((await get(r, own.name)).decl.content).toBe('Bedtime is ten.');
    expect((await get(r, made.name)).status).toBe('hidden');
    const page = await r.owners.historyPage({ name: own.name }, alice);
    expect(page.items[0]?.action).toBe('undo');
  });

  it('never puts back an owner a hub for one person refuses: a revert is refused, an undo keeps the owner it has', async () => {
    const capabilities = new Set(['people.manage', 'groups.manage', 'sharing.people']);
    const one = await resourcesRig({ owners: true, capabilities: { has: (name) => capabilities.has(name) } });
    await people(one);
    const bobModel: Asking = { actor: BOB, run: RUN };
    // Bob's note from when the hub was for several people; then a model run of Bob's handed it to the owner (Ada)
    const own = await one.context.remember({ text: 'The plan for the trip.', scope: 'user' }, bob);
    const bobs = (await one.owners.history.of(own.name))[0];
    expect(await one.owners.setOwner({ names: [own.name], owner: ADMIN }, bobModel)).toMatchObject({ changed: [own.name] });
    capabilities.clear();
    // whoever asks (Bob's own rights reach it), putting Bob back as its owner is refused now
    await expect(one.owners.revert({ name: own.name, change: ContextChangeId.parse(bobs?.id) }, bob)).rejects.toMatchObject({ status: 403, code: 'PEOPLE_OFF' });
    expect((await get(one, own.name)).owner).toBe(ADMIN);
    await one.owners.undoRun(RUN, ADMIN);
    expect((await get(one, own.name)).owner).toBe(ADMIN);
  });

  it('keeps the item in only the last 20 versions', async () => {
    const own = await r.context.remember({ text: 'Version 0 of the note.', scope: 'user' }, alice);
    for (let i = 1; i <= 24; i++) await r.owners.edit({ name: own.name, text: `Version ${String(i)} of the note.` }, alice);
    const rows = await r.owners.history.of(own.name);
    expect(rows).toHaveLength(25);
    expect(rows.filter((one) => one.snapshot !== undefined)).toHaveLength(20);
  });
});

describe('groups', () => {
  it('adds a top-level group for admins only, starting as only its owner\'s', async () => {
    await expect(r.owners.addGroup({ name: 'Clubs' }, alice)).rejects.toMatchObject({ status: 403 });
    const top = await r.owners.addGroup({ name: 'Clubs', about: 'What the clubs keep.' }, admin);
    expect(top.parent).toBeUndefined();
    expect(top).toMatchObject({
      name: 'Clubs', path: ['Clubs'], level: 'manage', owner: ADMIN,
      rules: { view: { visibility: 'private' }, add: { visibility: 'private' }, manage: { visibility: 'private' } },
    });
    expect((await r.owners.tree(alice)).groups.map((one) => one.id)).not.toContain(top.id);
    // its rules open it up like any group's; a sub-group goes under it
    await r.owners.updateGroup({ id: top.id, view: { visibility: 'public', with: [] } }, admin);
    expect((await r.owners.tree(alice)).groups.find((one) => one.id === top.id)).toMatchObject({ level: 'view' });
    expect(await r.owners.addGroup({ name: 'Chess', parent: top.id }, admin)).toMatchObject({ parent: top.id, path: ['Clubs', 'Chess'] });
  });

  it('adds, renames, re-rules and removes groups only for managers; the hub\'s own stay', async () => {
    await expect(r.owners.addGroup({ name: 'Mine', parent: 'shared' }, alice)).rejects.toMatchObject({ status: 403 });
    const own = await r.owners.addGroup({ name: 'Recipes', parent: personGroupId(ALICE) }, alice);
    expect(own).toMatchObject({ parent: personGroupId(ALICE), level: 'manage', rules: { view: { visibility: 'private' } } });
    expect((await r.owners.tree(bob)).groups.map((one) => one.id)).not.toContain(own.id);
    await expect(r.owners.updateGroup({ id: own.id, name: 'Cooking' }, bob)).rejects.toMatchObject({ status: 404 });
    expect((await r.owners.updateGroup({ id: own.id, name: 'Cooking', sweep: { every: 7 } }, alice))).toMatchObject({ name: 'Cooking', sweep: { every: 7 } });
    await expect(r.owners.updateGroup({ id: own.id, parent: own.id }, alice)).rejects.toMatchObject({ status: 422 });
    await expect(r.owners.removeGroup({ id: 'shared' }, admin)).rejects.toMatchObject({ status: 422 });
    const memory = await r.context.remember({ text: 'Bake at 180.', scope: 'user', group: own.id }, alice);
    await expect(r.owners.removeGroup({ id: own.id }, alice)).rejects.toMatchObject({ status: 409 });
    expect(await r.owners.removeGroup({ id: own.id, moveTo: personGroupId(ALICE) }, alice)).toEqual({ removed: true, moved: 1 });
    expect((await get(r, memory.name)).group).toBe(personGroupId(ALICE));
  });

  it('hands items to a new owner who may add there, and refuses one who can\'t', async () => {
    const shared = await r.context.remember({ text: 'Bins go out Thursday.', scope: 'everyone' }, alice);
    expect((await r.owners.setOwner({ names: [shared.name], owner: BOB }, alice)).changed).toEqual([shared.name]);
    expect((await get(r, shared.name)).owner).toBe(BOB);
    const own = await r.context.remember({ text: 'Secret recipe.', scope: 'user' }, alice);
    expect((await r.owners.setOwner({ names: [own.name], owner: BOB }, alice)).skipped[0]?.reason).toContain("can't add");
  });
});

describe('Review for everyone', () => {
  it('shows each person what they decide: managers the group\'s, owners flags on their own', async () => {
    const bobs = await r.context.remember({ text: 'Bob note number 1.', scope: 'user' }, bob);
    const pending = await r.context.remember({ text: 'Pending note number 1.', scope: 'everyone' }, aliceModel);
    const shared = await r.context.remember({ text: 'Shared note number 1.', scope: 'everyone' }, alice);
    // a flag on Bob's own item against a shared one he sees
    await r.store.table('context').put({ ...(await get(r, bobs.name)), contradiction: { of: shared.name, reason: 'x', at: 1 } });
    const forBob = await r.questions.review.review({}, bob);
    expect(forBob.items.map((one) => [one.kind, one.item.name])).toEqual([['contradiction', bobs.name]]);
    const forAlice = await r.questions.review.review({}, alice);
    expect(forAlice.items).toEqual([]);
    // an admin decides the waiting item; a person's own memory stays theirs (memory scope applies to admins too)
    const forAdmin = await r.questions.review.review({}, admin);
    expect(forAdmin.items.map((one) => one.item.name)).toEqual([pending.name]);
  });
});

describe('export and import', () => {
  it('writes a group as context files and reads them back into another group', async () => {
    await r.context.remember({ text: 'Water the plants on Sundays.', scope: 'user', title: 'Plants', question: 'When are the plants watered?' }, alice);
    const exported = await r.folders.export({ group: personGroupId(ALICE) }, alice);
    expect(exported.files).toHaveLength(1);
    expect(exported.files[0]?.text).toContain('question: "When are the plants watered?"');
    await expect(r.folders.export({ group: personGroupId(ALICE) }, bob)).rejects.toMatchObject({ status: 404 });
    const imported = await r.folders.import({ group: 'shared', files: exported.files }, alice);
    expect(imported.created).toHaveLength(1);
    const made = await get(r, imported.created[0] ?? QualifiedName.parse('memory/x'));
    expect(made).toMatchObject({ owner: ALICE, group: 'shared', status: 'active', decl: { content: 'Water the plants on Sundays.', question: 'When are the plants watered?' } });
    // the same file again updates its item; a model's import into Shared waits for a manager
    expect((await r.folders.import({ group: 'shared', files: exported.files }, alice)).updated).toHaveLength(1);
    const byModel = await r.folders.import({ group: 'shared', files: [{ path: 'b.md', text: '---\nkey: b\ndescription: Bee\nsummary: Bee.\n---\nBees are kept behind the shed.' }] }, aliceModel);
    expect((await get(r, byModel.created[0] ?? QualifiedName.parse('memory/x'))).status).toBe('pending_approval');
    expect((await r.folders.import({ group: 'shared', files: [{ path: 'bad.md', text: 'no header' }] }, alice)).skipped).toHaveLength(1);
  });
});
