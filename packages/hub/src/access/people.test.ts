/**
 * One person or several (`people.ts`): who the owner is, what naming other people and groups needs, and the admin's
 * notice on a one-person hub that has other people.
 */
import { describe, expect, it } from 'vitest';
import { ActorId, CapabilitySet, HUB_OWNER_OPTION, IDS, personalCapabilities, type CapabilityName } from '@fnloom/core';
import { ReadCountingStore, RecordingBus, testStore } from '../testing.ts';
import { hubOwner, PeopleRules } from './people.ts';

const ADA = ActorId.parse('act_ada');
const BO = ActorId.parse('act_bo');
const TEAM = ActorId.parse('act_team');
const AGENT = ActorId.parse('act_agent');

/** A store with Ada (the first account, with a password), Bo (made later), a group and an agent. */
async function people() {
  const store = await testStore();
  const actors = store.table('actors');
  await actors.insert({ id: BO, kind: 'user', name: 'Bo', about: '', email: 'bo@example.com', role: 'member', createdAt: 5, disabled: false });
  await actors.insert({ id: ADA, kind: 'user', name: 'Ada', about: '', email: 'ada@example.com', role: 'admin', createdAt: 10, disabled: false });
  await store.table('credentials').insert({ user: ADA, kind: 'password', secretHash: 'x', createdAt: 10 });
  await actors.insert({ id: TEAM, kind: 'group', name: 'Team', about: '', createdAt: 11, disabled: false });
  await actors.insert({ id: AGENT, kind: 'agent', name: 'Helper', about: '', fn: 'hub/agent', createdAt: 12, disabled: false });
  return store;
}

const rules = (store: Awaited<ReturnType<typeof people>>, names: readonly CapabilityName[] = []) =>
  new PeopleRules({ store, capabilities: names.length === 0 ? personalCapabilities() : new CapabilitySet(names) });

describe('the hub owner', () => {
  it('is the first account made with a password, else the first person made', async () => {
    const store = await people();
    await expect(hubOwner(store)).resolves.toMatchObject({ id: ADA });
    const bare = await testStore();
    await expect(hubOwner(bare)).resolves.toBeUndefined();
    await bare.table('actors').insert({ id: BO, kind: 'user', name: 'Bo', about: '', email: 'bo@example.com', role: 'member', createdAt: 5, disabled: false });
    await expect(hubOwner(bare)).resolves.toMatchObject({ id: BO });
  });
});

describe('the kept owner', () => {
  it('is found once by the old rule on a hub from before, then kept, so a later account never takes it over', async () => {
    const store = await people();
    await expect(store.table('hubOptions').get(HUB_OWNER_OPTION)).resolves.toBeUndefined();
    await expect(hubOwner(store)).resolves.toMatchObject({ id: ADA });
    await expect(store.table('hubOptions').get(HUB_OWNER_OPTION)).resolves.toMatchObject({ value: { user: ADA } });
    // an older password (a restore, a hand edit) would change the old rule's answer; the kept owner stays
    await store.table('credentials').insert({ user: BO, kind: 'password', secretHash: 'y', createdAt: 1 });
    await expect(hubOwner(store)).resolves.toMatchObject({ id: ADA });
  });

  it('is turned back on when found turned off, and the notice counts only the others', async () => {
    const store = await people();
    await store.table('actors').update(ADA, { disabled: true });
    const one = rules(store);
    expect((await one.notice())?.text).toContain('This hub has 1 other person besides you');
    await expect(one.keepOwnerOn()).resolves.toBe(true);
    await expect(store.table('actors').get(ADA)).resolves.toMatchObject({ disabled: false });
    await expect(one.maySignIn(ADA)).resolves.toBe(true);
    await expect(one.keepOwnerOn()).resolves.toBe(false);
    await expect(rules(store, ['people.manage']).keepOwnerOn()).resolves.toBe(false);
  });
});

describe('a hub for one person', () => {
  it('signs only the owner in', async () => {
    const one = rules(await people());
    expect(one.onePerson).toBe(true);
    await expect(one.maySignIn(ADA)).resolves.toBe(true);
    await expect(one.maySignIn(BO)).resolves.toBe(false);
    await expect(rules(await people(), ['people.manage']).maySignIn(BO)).resolves.toBe(true);
  });

  it('refuses naming another person or a group, never the owner, agents or the hub', async () => {
    const one = rules(await people());
    await expect(one.othersRefusal([ADA, AGENT])).resolves.toBeUndefined();
    await expect(one.othersRefusal([BO])).resolves.toBe('This hub is for one person, so other people can\'t be named here.');
    await expect(one.othersRefusal([TEAM])).resolves.toBe('This hub is for one person, so it has no groups.');
    await expect(one.onlyOwn([ADA, BO])).rejects.toMatchObject({ status: 403, code: 'PEOPLE_OFF' });
    await expect(one.onlyOwn([])).resolves.toBeUndefined();
  });

  it('needs sharing.people too to share with named people or groups', async () => {
    const managed = rules(await people(), ['people.manage', 'groups.manage']);
    await expect(managed.othersRefusal([BO, TEAM])).resolves.toBeUndefined();
    await expect(managed.othersRefusal([BO], { sharing: true })).resolves.toBe('This hub is for one person, so things can\'t be shared with other people.');
    await expect(managed.othersRefusal([TEAM], { sharing: true })).resolves.toBe('This hub is for one person, so things can\'t be shared with groups.');
    await expect(rules(await people(), ['people.manage', 'groups.manage', 'sharing.people']).othersRefusal([BO, TEAM], { sharing: true })).resolves.toBeUndefined();
  });

  it('ends the sign-ins of everyone but the owner, telling their live events, and none with people.manage', async () => {
    const store = await people();
    const session = (id: string, user: typeof ADA) => store.table('authSessions').insert({ id: IDS.authSession.parse(id), user, version: 1, refreshHash: 'h', device: 'd', createdAt: 1, lastSeenAt: 1 });
    await session('aus_ada', ADA);
    await session('aus_bo', BO);
    await expect(rules(store, ['people.manage']).endKeptSessions(new RecordingBus())).resolves.toBe(0);
    const bus = new RecordingBus();
    await expect(rules(store).endKeptSessions(bus)).resolves.toBe(1);
    expect(bus.of('access.ended')).toEqual([{ user: BO, session: 'aus_bo' }]);
    await expect(store.table('authSessions').get(IDS.authSession.parse('aus_bo'))).resolves.toBeUndefined();
    await expect(store.table('authSessions').get(IDS.authSession.parse('aus_ada'))).resolves.toBeDefined();
  });

  it('never reads the owner\'s own sign-ins to end the others\' (the user index, before and after the owner)', async () => {
    const base = await people();
    const at = (n: number) => ({ version: 1, refreshHash: 'h', device: 'd', createdAt: n, lastSeenAt: n });
    await base.table('authSessions').putAll(Array.from({ length: 1_200 }, (_, i) => ({ id: IDS.authSession.parse(`aus_ada${String(i)}`), user: ADA, ...at(i) })));
    // people before and after the owner by id, more than a page of them
    const kept = [ActorId.parse('act_aaa'), BO];
    await base.table('authSessions').putAll(Array.from({ length: 700 }, (_, i) => ({ id: IDS.authSession.parse(`aus_k${String(i)}`), user: kept[i % 2] ?? BO, ...at(i) })));
    const store = new ReadCountingStore(base);
    const bus = new RecordingBus();
    await expect(new PeopleRules({ store, capabilities: personalCapabilities() }).endKeptSessions(bus)).resolves.toBe(700);
    expect(bus.of('access.ended')).toHaveLength(700);
    expect(store.read('authSessions')).toBe(700);
    await expect(base.table('authSessions').count()).resolves.toBe(1_200);
  });

  it('shows only the owner of the people, no groups, and every other actor, in what anyone reads', async () => {
    const store = await people();
    const shown = await rules(store).shownActors();
    expect([ADA, BO, TEAM, AGENT].map((id) => shown({ id, kind: id === TEAM ? 'group' : id === AGENT ? 'agent' : 'user' }))).toEqual([true, false, false, true]);
    const all = await rules(store, ['people.manage', 'groups.manage']).shownActors();
    expect([ADA, BO].map((id) => all({ id, kind: 'user' })).concat(all({ id: TEAM, kind: 'group' }))).toEqual([true, true, true]);
  });

  it('shows who-can-see controls only while several people can sign in', async () => {
    await expect(rules(await people()).severalPeople()).resolves.toBe(false);
    await expect(rules(await people(), ['people.manage']).severalPeople()).resolves.toBe(true);
  });

  it('tells the admin it keeps other people it already has, and says nothing on a hub for one person alone', async () => {
    const notice = await rules(await people()).notice();
    expect(notice).toMatchObject({ level: 'warning' });
    expect(notice?.text).toContain('This hub has 1 other person besides you');
    expect(notice?.text).toContain('nothing is removed');
    expect(notice?.extension).toBeUndefined();
    await expect(rules(await people(), ['people.manage']).notice()).resolves.toBeUndefined();
    const alone = await testStore();
    await alone.table('actors').insert({ id: ADA, kind: 'user', name: 'Ada', about: '', email: 'ada@example.com', role: 'admin', createdAt: 10, disabled: false });
    await expect(rules(alone).notice()).resolves.toBeUndefined();
  });
});
