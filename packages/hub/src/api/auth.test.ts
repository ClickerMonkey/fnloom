import { verifyJwt } from '@ayepi/auth/server';
import { describe, expect, it } from 'vitest';
import { AccessClaims, ActorId, AuthSessionId, CapabilitySet, type SignInOption, type Tokens, type UserActor } from '@fnloom/core';
import { ACCESS_TOKEN, HubAuthenticator, sweepAuthSessions } from './auth.ts';
import { ONE_PERSON_SIGN_IN, PeopleRules } from '../access/people.ts';
import { findUserByEmail } from './identities.ts';
import { ScryptHasher } from './hash.ts';
import { ReadCountingStore, RecordingBus, testStore } from '../testing.ts';
import { TEST_KEYS } from './testing/rig.ts';

const HOUR = 3_600_000;
const admin = { email: 'Admin@Example.com', name: 'Admin', password: 'correct horse battery', device: 'test' };

/** An authenticator: for one person unless `several` (people.manage on); `options` and `takeover` as identity providers would give them. */
async function make(given: { readonly several?: boolean; readonly options?: readonly SignInOption[]; readonly takeover?: boolean } = {}) {
  const store = await testStore();
  const clock = { now: 1_800_000_000_000 };
  const capabilities = new CapabilitySet(given.several === true ? ['people.manage'] : []);
  const auth = new HubAuthenticator({
    store, hasher: new ScryptHasher(10), secret: TEST_KEYS.jwtSecret, accessTtl: 900_000, refreshTtl: 24 * HOUR,
    people: new PeopleRules({ store, capabilities }), options: () => given.options ?? [], takeover: () => given.takeover ?? false,
    identity: { identity: () => Promise.resolve({ name: 'Harness', source: 'default' as const, version: '1.2.3' }) }, clock: () => clock.now,
  });
  return { store, clock, auth };
}

/** Tokens from a sign-in that must have worked. */
function tokensOf(answer: Tokens | { readonly refused: string } | undefined): Tokens {
  if (answer === undefined || 'refused' in answer) throw new Error('no tokens');
  return answer;
}

/** Make the admin with the setup code the hub would print (none once someone is there). */
async function withSetup(auth: HubAuthenticator, input: typeof admin = admin): Promise<Tokens | undefined> {
  return auth.createAdmin({ ...input, setup: await auth.openSetup() ?? '' });
}

/** Bo, made after the admin, with a password of his own (as a hub from before SSO might have). */
async function passwordUser(store: Awaited<ReturnType<typeof testStore>>, role: 'admin' | 'member'): Promise<ActorId> {
  const bo = ActorId.parse('act_bo');
  await store.table('actors').insert({ id: bo, kind: 'user', name: 'Bo', about: '', email: 'bo@example.com', role, createdAt: 1_800_000_000_001, disabled: false });
  await store.table('credentials').insert({ user: bo, kind: 'password', secretHash: await new ScryptHasher(10).hash('bo password!'), createdAt: 1_800_000_000_001 });
  return bo;
}

/** A person by id, as the store keeps them. */
async function userOf(store: Awaited<ReturnType<typeof testStore>>, id: string): Promise<UserActor> {
  const actor = await store.table('actors').get(id);
  if (actor?.kind !== 'user') throw new Error(`no person ${id}`);
  return actor;
}

const claimsOf = (tokens: Tokens): AccessClaims => AccessClaims.parse(verifyJwt(tokens.access, { secret: TEST_KEYS.jwtSecret, ...ACCESS_TOKEN }));

describe('HubAuthenticator', () => {
  it('needs an admin until one is made, then refuses a second', async () => {
    const { auth } = await make();
    await expect(auth.setup()).resolves.toEqual({ needsAdmin: true, name: 'Harness', version: '1.2.3', signInOptions: [] });
    const tokens = await withSetup(auth);
    expect(tokens?.user).toMatchObject({ email: 'admin@example.com', name: 'Admin', role: 'admin', kind: 'user' });
    expect(tokens?.expiresIn).toBe(900_000);
    await expect(auth.setup()).resolves.toMatchObject({ needsAdmin: false });
    await expect(withSetup(auth, { ...admin, email: 'other@example.com' })).resolves.toBeUndefined();
  });

  it('issues an access token for the session, that its user resolves to', async () => {
    const { auth } = await make();
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    const claims = claimsOf(tokens);
    expect(claims.actor).toBe(tokens.user.id);
    expect(claims.version).toBe(1);
    await expect(auth.user(claims)).resolves.toEqual(tokens.user);
  });

  it('signs in with the right password (any case of email) and not otherwise', async () => {
    const { auth } = await make();
    await withSetup(auth);
    await expect(auth.signIn({ email: ' ADMIN@example.com ', password: admin.password, device: 'phone' })).resolves.toMatchObject({ user: { role: 'admin' } });
    await expect(auth.signIn({ email: admin.email, password: 'wrong', device: 'phone' })).resolves.toBeUndefined();
    await expect(auth.signIn({ email: 'nobody@example.com', password: admin.password, device: 'phone' })).resolves.toBeUndefined();
  });

  it('refuses a disabled user', async () => {
    const { auth, store } = await make();
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    await store.table('actors').update(tokens.user.id, { disabled: true });
    await expect(auth.signIn(admin)).resolves.toBeUndefined();
    await expect(auth.user(claimsOf(tokens))).resolves.toBeUndefined();
    await expect(auth.refresh(tokens.refresh)).resolves.toBeUndefined();
  });

  it('rotates the refresh token, and a reused one ends the session', async () => {
    const { auth } = await make();
    const first = await withSetup(auth);
    if (first === undefined) { throw new Error('no tokens'); }
    const second = await auth.refresh(first.refresh);
    expect(second?.refresh).toBeDefined();
    expect(second?.refresh).not.toBe(first.refresh);
    await expect(auth.refresh(first.refresh)).resolves.toBeUndefined();
    if (second === undefined) { throw new Error('no tokens'); }
    await expect(auth.refresh(second.refresh)).resolves.toBeUndefined();
    await expect(auth.user(claimsOf(second))).resolves.toBeUndefined();
  });

  it('refuses a wrong secret for a real session without ending it (a guessed session id signs nobody out)', async () => {
    const { auth } = await make();
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    const session = claimsOf(tokens).session;
    await expect(auth.refresh(`${session}.not-the-secret`)).resolves.toBeUndefined();
    await expect(auth.user(claimsOf(tokens))).resolves.toBeDefined();
    await expect(auth.refresh(tokens.refresh)).resolves.toMatchObject({ user: { id: tokens.user.id } });
  });

  it('ends the session when a refresh token rotated away from some time ago is used again', async () => {
    const { auth } = await make();
    const first = await withSetup(auth);
    if (first === undefined) { throw new Error('no tokens'); }
    const second = await auth.refresh(first.refresh);
    const third = second === undefined ? undefined : await auth.refresh(second.refresh);
    if (third === undefined) { throw new Error('no tokens'); }
    await expect(auth.refresh(first.refresh)).resolves.toBeUndefined();
    await expect(auth.refresh(third.refresh)).resolves.toBeUndefined();
    await expect(auth.user(claimsOf(third))).resolves.toBeUndefined();
  });

  it('makes the first admin only with the current setup code', async () => {
    const { auth } = await make();
    // no code made yet: nothing works, not even an empty one
    await expect(auth.createAdmin({ ...admin, setup: '' })).resolves.toBeUndefined();
    const code = await auth.openSetup();
    expect(code).toMatch(/^[0-9a-f]{20}$/);
    await expect(auth.createAdmin({ ...admin, setup: 'wrong' })).resolves.toBeUndefined();
    const newer = await auth.openSetup();
    // a new code replaces the last
    await expect(auth.createAdmin({ ...admin, setup: code ?? '' })).resolves.toBeUndefined();
    await expect(auth.setup()).resolves.toMatchObject({ needsAdmin: true });
    await expect(auth.createAdmin({ ...admin, setup: ` ${newer ?? ''} ` })).resolves.toMatchObject({ user: { role: 'admin' } });
    // spent: once the admin is there, no code is made and the old one is gone
    await expect(auth.openSetup()).resolves.toBeUndefined();
    expect(auth.setupMatches(newer ?? '')).toBe(false);
  });

  it('ends a session not refreshed within the refresh lifetime', async () => {
    const { auth, clock } = await make();
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    clock.now += 25 * HOUR;
    await expect(auth.refresh(tokens.refresh)).resolves.toBeUndefined();
  });

  it.each(['', 'nodot', '.secret', 'session.', 'aus_missing.secret'])('refuses a malformed or unknown refresh token %j', async (refresh) => {
    const { auth } = await make();
    await withSetup(auth);
    await expect(auth.refresh(refresh)).resolves.toBeUndefined();
  });

  it('signing out and revoking access end the tokens at once', async () => {
    const { auth } = await make();
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    const other = tokensOf(await auth.signIn(admin));
    await auth.signOut(claimsOf(tokens));
    await expect(auth.user(claimsOf(tokens))).resolves.toBeUndefined();
    await expect(auth.user(claimsOf(other))).resolves.toBeDefined();
    await auth.revokeAccess(claimsOf(other).session);
    await expect(auth.user(claimsOf(other))).resolves.toBeUndefined();
    const renewed = await auth.refresh(other.refresh);
    expect(renewed === undefined ? undefined : claimsOf(renewed).version).toBe(2);
  });

  it('makes the admin from the environment only once', async () => {
    const { auth } = await make();
    await expect(auth.bootstrap({ email: 'boot@example.com', password: 'a long password' })).resolves.toBe(true);
    await expect(auth.bootstrap({ email: 'boot@example.com', password: 'a long password' })).resolves.toBe(false);
    await expect(auth.signIn({ email: 'boot@example.com', password: 'a long password', device: 'x' })).resolves.toMatchObject({ user: { name: 'boot' } });
  });

  it('makes the admin from the environment in the machine\'s time zone, leaving out one the platform does not know', async () => {
    const made = await make();
    await made.auth.bootstrap({ email: 'boot@example.com', password: 'a long password', timeZone: 'America/New_York' });
    expect((await findUserByEmail(made.store, 'boot@example.com'))?.timeZone).toBe('America/New_York');
    const other = await make();
    await other.auth.bootstrap({ email: 'boot@example.com', password: 'a long password', timeZone: 'Mars/Olympus_Mons' });
    expect((await findUserByEmail(other.store, 'boot@example.com'))?.timeZone).toBeUndefined();
  });

  it('rotates once when two refreshes race with the same token', async () => {
    const { auth } = await make();
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    const results = await Promise.all([auth.refresh(tokens.refresh), auth.refresh(tokens.refresh)]);
    expect(results.filter((r) => r !== undefined)).toHaveLength(1);
  });

  it('keeps passwords for the break-glass admin only while an identity provider takes over sign-in', async () => {
    const acme: SignInOption = { id: 'acme', label: 'Acme', href: '/auth/acme/start' };
    const { auth, store } = await make({ several: true, options: [acme], takeover: true });
    await expect(auth.setup()).resolves.toMatchObject({ signInOptions: [acme] });
    const tokens = await withSetup(auth);
    if (tokens === undefined) { throw new Error('no tokens'); }
    // the bootstrap admin keeps a password, as a break-glass sign-in
    await expect(auth.signIn(admin)).resolves.toMatchObject({ user: { id: tokens.user.id } });
    await expect(auth.passwordAllowed(tokens.user)).resolves.toBe(true);
    // anyone else holding a password (made before a provider took over) can no longer use it
    const bo = await passwordUser(store, 'admin');
    await expect(auth.passwordAllowed({ id: bo })).resolves.toBe(false);
    await expect(auth.signIn({ email: 'bo@example.com', password: 'bo password!', device: 'x' })).resolves.toBeUndefined();
  });

  it('lets everyone with a password sign in with it on a hub for several people', async () => {
    const { auth, store } = await make({ several: true });
    await withSetup(auth);
    const bo = await passwordUser(store, 'member');
    await expect(auth.signIn({ email: 'bo@example.com', password: 'bo password!', device: 'x' })).resolves.toMatchObject({ user: { id: bo } });
  });

  it('signs only its owner in on a hub for one person, telling anyone else why once their password is right', async () => {
    const { auth, store } = await make();
    await expect(auth.setup()).resolves.toMatchObject({ signInOptions: [] });
    tokensOf(await withSetup(auth));
    await passwordUser(store, 'admin');
    // a wrong password says nothing more than for anyone
    await expect(auth.signIn({ email: 'bo@example.com', password: 'wrong password', device: 'x' })).resolves.toBeUndefined();
    await expect(auth.signIn({ email: 'bo@example.com', password: 'bo password!', device: 'x' })).resolves.toEqual({ refused: ONE_PERSON_SIGN_IN });
    await expect(auth.signIn(admin)).resolves.toMatchObject({ user: { name: 'Admin' } });
  });

  it('ends the sessions of anyone but the owner when the hub turns into one for one person', async () => {
    const several = await make({ several: true });
    tokensOf(await withSetup(several.auth));
    await passwordUser(several.store, 'member');
    const bo = tokensOf(await several.auth.signIn({ email: 'bo@example.com', password: 'bo password!', device: 'x' }));
    // the same store, now without people.manage: Bo's sign-in ends at his next call (tokens stop working, his live
    // events end), and nothing of his is removed
    const bus = new RecordingBus();
    const one = new HubAuthenticator({ bus,
      store: several.store, hasher: new ScryptHasher(10), secret: TEST_KEYS.jwtSecret, accessTtl: 900_000, refreshTtl: 24 * HOUR,
      people: new PeopleRules({ store: several.store, capabilities: new CapabilitySet([]) }),
      identity: { identity: () => Promise.resolve({ name: 'Harness', source: 'default' as const, version: '1.2.3' }) }, clock: () => several.clock.now,
    });
    await expect(one.user(claimsOf(bo))).resolves.toBeUndefined();
    expect(bus.of('access.ended')).toEqual([{ user: bo.user.id, session: claimsOf(bo).session }]);
    await expect(several.store.table('authSessions').get(claimsOf(bo).session)).resolves.toBeUndefined();
    await expect(one.refresh(bo.refresh)).resolves.toBeUndefined();
    await expect(several.store.table('actors').get(bo.user.id)).resolves.toMatchObject({ name: 'Bo', disabled: false });
  });

  it('signs in whoever an identity provider links, as the hub\'s people rules allow', async () => {
    const one = await make();
    const owner = tokensOf(await withSetup(one.auth));
    const ownerActor = await userOf(one.store, owner.user.id);
    await expect(one.auth.signInWith(() => Promise.resolve({ user: ownerActor }), 'phone')).resolves.toMatchObject({ tokens: { user: { id: owner.user.id } } });
    const boId = await passwordUser(one.store, 'member');
    const bo = await userOf(one.store, boId);
    await expect(one.auth.signInWith(() => Promise.resolve({ user: bo }), 'phone')).resolves.toEqual({ refused: ONE_PERSON_SIGN_IN });
    await expect(one.auth.signInWith(() => Promise.resolve({ refused: 'not in a group that may sign in' }), 'phone')).resolves.toEqual({ refused: 'not in a group that may sign in' });
    const several = await make({ several: true });
    tokensOf(await withSetup(several.auth));
    const cy = await userOf(several.store, await passwordUser(several.store, 'member'));
    await expect(several.auth.signInWith(() => Promise.resolve({ user: cy }), 'phone')).resolves.toMatchObject({ tokens: { user: { id: cy.id } } });
    await expect(several.auth.signInWith(() => Promise.resolve({ user: { ...cy, disabled: true } }), 'phone')).resolves.toEqual({ refused: 'Bo\'s account is turned off. Ask an admin to turn it back on.' });
  });

  it('keeps nothing a refused external sign-in wrote: the new account and identity roll back', async () => {
    const one = await make();
    tokensOf(await withSetup(one.auth));
    const dee = ActorId.parse('act_dee');
    const refused = await one.auth.signInWith(async (store) => {
      const made: UserActor = { id: dee, kind: 'user', name: 'Dee', about: '', email: 'dee@example.com', role: 'member', createdAt: 1_800_000_000_002, disabled: false };
      await store.table('actors').insert(made);
      await store.table('externalIdentities').put({ issuer: 'https://id.example.test', sub: 'dee', provider: 'acme', user: dee, linkedAt: 1, lastSignInAt: 1 });
      return { user: made };
    }, 'phone');
    expect(refused).toEqual({ refused: ONE_PERSON_SIGN_IN });
    await expect(one.store.table('actors').get(dee)).resolves.toBeUndefined();
    await expect(one.store.table('externalIdentities').get({ issuer: 'https://id.example.test', sub: 'dee' })).resolves.toBeUndefined();
  });

  it('refuses a refresh token that is malformed or names no session', async () => {
    const { auth } = await make();
    await expect(auth.refresh('no-dot')).resolves.toBeUndefined();
    await expect(auth.refresh('aus_missing.secret')).resolves.toBeUndefined();
    await expect(auth.refresh('.secret')).resolves.toBeUndefined();
  });
});

describe('the sign-in sweep', () => {
  it('removes only the sign-ins past the refresh lifetime, in one statement a step, reading none', async () => {
    const base = await testStore();
    const day = 86_400_000;
    const row = (n: number, lastSeenAt: number) => ({
      id: AuthSessionId.parse(`aus_${n}`), user: ActorId.parse('act_ada'), version: 1, refreshHash: 'h', device: 'd', createdAt: 0, lastSeenAt,
    });
    await base.table('authSessions').putAll([...Array.from({ length: 25 }, (_, i) => row(i, 1_000)), row(99, 40 * day)]);
    const store = new ReadCountingStore(base);
    expect(await sweepAuthSessions(store, 41 * day, 30 * day)).toBe(25);
    expect(store.read('authSessions')).toBe(0);
    expect((await base.table('authSessions').find({ limit: 10 })).items.map((s) => s.id)).toEqual(['aus_99']);
  });
});
