/**
 * Hub fns an extension adds (`HubExtension.hubFns`): the load refuses one that would replace or shadow a fn, or that is
 * declared wrong; the hub's executor keeps the admin and capability rules; and on a whole hub with every real module
 * (an in-memory database, a scripted model) a contributed fn is listed with the hub's own, called from chat, waits for
 * its approval, is recorded as a run, and is left out or refused while its capability is off.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActorId, exportLicenseKey, mintId, QualifiedName, readOnlyCapabilities, SessionId, signLicense, SystemName, type CapabilityName, type Json, type OutcomeWire, type TurnId } from '@fnloom/core';
import { endpoint, spec } from '@ayepi/core';
import { adminEndpointFn, fn, g, toolArgsOf } from '@fnloom/sdk';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recordingPush, testSettings } from '../api/testing/rig.ts';
import type { HubServices, RunningHub } from '../boot/index.ts';
import { hubFnNames } from '../boot/hub-manifest.ts';
import { hubModules } from '../boot/modules.ts';
import { startHub } from '../boot/start.ts';
import { HubFns } from '../execution/executors.ts';
import type { ExecutionJob } from '../execution/ports.ts';
import { SCRIPTED_AS, ScriptedProvider, TEST_MODEL, calls, says, type ScriptedReply } from '../execution/testing.ts';
import { memoryLog } from '../testing.ts';
import { ExtensionHubFns, hubFnProblems, type ExtensionHubFn } from './hub-fns.ts';
import type { HubExtension, LoadedExtension } from './index.ts';
import { prepareExtensions } from './load.ts';
import { recorded, testExtension, type Recorded } from './test-fixtures/test-extension.ts';

/** A fn declared right, by this name. */
function named(name: string, overrides: Partial<ExtensionHubFn> = {}): ExtensionHubFn {
  return {
    name,
    def: fn({ description: `The ${name} fn.`, args: g.obj({}), returns: g.obj({}), examples: [{ args: {}, note: 'Nothing to give.' }] }),
    implement: () => ({ run: () => Promise.resolve({}) }),
    ...overrides,
  };
}

/** An extension adding these hub fns and nothing else. */
function adding(name: string, hubFns: readonly ExtensionHubFn[]): HubExtension {
  return { name, version: '1.0.0', hubFns };
}

describe('loading hub fns', () => {
  it('refuses a fn that would replace or shadow another, or is declared wrong, naming each', async () => {
    const builtIn = await hubFnNames();
    expect(builtIn.has('set_budget')).toBe(true);
    const problems = hubFnProblems([
      adding('one', [named('set_budget'), named('shared'), named('bad__name'), named('no_examples', { def: fn({ description: 'No examples.', args: g.obj({}), returns: g.obj({}) }) })]),
      adding('two', [named('shared'), named('grouped', { def: fn({ description: 'Grouped.', args: g.obj({}), returns: g.obj({}), examples: [{ args: {} }], group: 'nowhere' }) })]),
    ], builtIn);
    expect(problems).toEqual([
      expect.stringContaining('one\'s hub fn set_budget is already the hub\'s own hub/set_budget: an extension can\'t replace or shadow a built-in fn'),
      expect.stringContaining('one\'s hub fn bad__name: bad__name holds `__`'),
      expect.stringContaining('one\'s hub fn no_examples has no example'),
      expect.stringContaining('two\'s hub fn shared is already one\'s hub/shared: two extensions can\'t add one fn'),
      expect.stringContaining('two\'s hub fn grouped is in API group nowhere, which the hub doesn\'t have'),
    ]);
    expect(hubFnProblems([adding('one', [named('fine'), named('people_fine', { def: fn({ description: 'In a group.', args: g.obj({}), returns: g.obj({}), examples: [{ args: {} }], group: 'people' }) })])], builtIn)).toEqual([]);
  });

  it('fails the load with every problem listed', async () => {
    const loading = prepareExtensions([adding('one', [named('set_budget'), named('remember')])], { env: {}, hubKeys: new Set(), now: Date.now(), log: memoryLog().log });
    await expect(loading).rejects.toThrow(/the extensions can't start:\n- one's hub fn set_budget is already the hub's own hub\/set_budget[^]*\n- one's hub fn remember is already the hub's own hub\/remember/);
  });

  it('is checked again where the hub adds them, so a hub never starts with a clash', async () => {
    const loaded: LoadedExtension[] = [{ extension: adding('one', [named('set_budget')]), settings: {}, granted: [] }];
    expect(() => new ExtensionHubFns(loaded, { has: () => true }, new Set(['set_budget']))).toThrow(/can't replace or shadow a built-in fn/);
  });
});

describe('the example in docs/extending.md § Hub fns', () => {
  // the example as the guide gives it, so it keeps compiling and loading
  const teamsSlice = spec({ endpoints: {
    addTeam: endpoint({ body: z.object({ name: z.string() }), response: z.object({ id: z.string() }), ws: 'addTeam' }),
  } });
  const { addTeam } = teamsSlice.endpoints;
  async function addTeamFor(hub: HubServices, data: { name: string }, by: ActorId): Promise<{ id: string }> {
    const id = mintId('actor');
    await hub.store.table('actors').insert({ id, kind: 'group', name: data.name, about: '', createdAt: hub.clock(), disabled: false });
    hub.log.info('team.added', { actor: id, by });
    return { id };
  }
  const addTeamFn: ExtensionHubFn = {
    name: 'add_team', capability: ['people.manage', 'groups.manage'],
    def: adminEndpointFn('Add a team: a group of people with this name. Answers its actor id.', 'Use it when an admin makes a team.', addTeam,
      [{ args: { name: 'Finance' }, note: 'A team called Finance.' }], 'people'),
    implement: ({ hub }) => ({ run: (args, call) => addTeamFor(hub, toolArgsOf(addTeam.cfg.body).read(args), call.user.id) }),
  };

  it('loads, declared as an admin fn in the people group', async () => {
    expect(hubFnProblems([adding('teams', [addTeamFn])], await hubFnNames())).toEqual([]);
    expect(addTeamFn.def).toMatchObject({ tags: ['admin'], group: 'people' });
  });
});

describe('running a contributed fn on the hub\'s executor', () => {
  const ADA = ActorId.parse(mintId('actor'));
  const BO = ActorId.parse(mintId('actor'));
  /** Capabilities a test turns on and off. */
  const on = new Set<CapabilityName>(['people.manage']);
  const made: string[] = [];
  const seen: Array<{ args: unknown; user: string; session: SessionId | undefined }> = [];
  const extension = adding('one', [{
    name: 'note_it', capability: 'people.manage',
    def: fn({ description: 'Keep a note.', args: g.obj({ text: g.text() }), returns: g.obj({ kept: g.num() }), examples: [{ args: { text: 'hi' } }], tags: ['admin'] }),
    implement: (context) => {
      made.push(context.capabilities.has('people.manage') ? 'with people' : 'without people');
      return { run: (args, call) => { seen.push({ args, user: call.user.id, session: call.session }); return Promise.resolve({ kept: seen.length }); } };
    },
  }]);
  const fns = new HubFns();
  const capabilities = { has: (name: CapabilityName) => on.has(name) };
  /** The hub services the context reads: the capabilities and the log. */
  const services = {
    capabilities: readOnlyCapabilities({ has: capabilities.has, list: () => [...on], seats: 1, notices: () => [], view: () => ({ capabilities: [...on], seats: 1, notices: [] }) }), log: memoryLog().log,
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the context reads only these
  new ExtensionHubFns([{ extension, settings: {}, granted: ['people.manage'] }], capabilities, new Set()).register(fns, services as unknown as HubServices);
  const session = SessionId.parse(mintId('session'));
  const run = (role: 'admin' | 'member', args: Json): Promise<OutcomeWire> => {
    const job = { run: { id: mintId('run'), fn: QualifiedName.parse('hub/note_it') }, request: { args, run: { id: mintId('run'), session, user: { id: role === 'admin' ? ADA : BO, role } } } };
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the hub fns read only these
    return fns.execute(job as unknown as ExecutionJob, new AbortController().signal);
  };

  it('runs for an admin, with the run\'s person and chat, its implementation made once with the extension\'s context', async () => {
    expect(await run('admin', { text: 'one' })).toEqual({ status: 'done', result: { kept: 1 } });
    expect(await run('admin', { text: 'two' })).toEqual({ status: 'done', result: { kept: 2 } });
    expect(made).toEqual(['with people']);
    expect(seen).toEqual([{ args: { text: 'one' }, user: ADA, session }, { args: { text: 'two' }, user: ADA, session }]);
  });

  it('refuses anyone but an admin for a fn tagged admin, as the hub\'s own admin fns do', async () => {
    expect(await run('member', { text: 'three' })).toMatchObject({ status: 'failed', error: { message: 'only an admin can change this' } });
    expect(seen).toHaveLength(2);
  });

  it('refuses a run while its capability is off, saying why', async () => {
    on.delete('people.manage');
    const outcome = await run('admin', { text: 'four' });
    expect(outcome).toMatchObject({ status: 'failed', error: { class: 'caller', code: 'capability-off' } });
    expect(outcome.status === 'failed' ? outcome.error.message : '').toBe('hub/note_it can\'t run: it needs the capability people.manage, which is off on this hub now (one\'s license doesn\'t turn it on). Tell the person; an admin can renew the license.');
    expect(seen).toHaveLength(2);
    on.add('people.manage');
  });

  it('says before anyone is asked why a run would be refused: a capability off, or not an admin', async () => {
    const user = (role: 'admin' | 'member') => ({ id: role === 'admin' ? ADA : BO, name: role, email: `${role}@example.com`, role, groups: [], timeZone: 'UTC', locale: 'en' });
    const fn = QualifiedName.parse('hub/note_it');
    expect(await fns.refusal({ fn }, user('admin'))).toBeUndefined();
    expect(await fns.refusal({ fn }, user('member'))).toEqual({ class: 'caller', message: 'only an admin can change this' });
    on.delete('people.manage');
    expect(await fns.refusal({ fn }, user('admin'))).toMatchObject({ class: 'caller', code: 'capability-off' });
    on.add('people.manage');
  });
});

describe('which contributed fns a hub offers', () => {
  const on = new Set<CapabilityName>(['people.manage']);
  const capabilities = { has: (name: CapabilityName) => on.has(name) };
  const extension = adding('one', [
    named('people_only', { capability: 'people.manage' }),
    named('people_and_groups', { capability: ['people.manage', 'groups.manage'] }),
    named('always'),
  ]);

  it('declares and implements only the fns whose capabilities are all on at start, never one turned on later', () => {
    const contributed = new ExtensionHubFns([{ extension, settings: {}, granted: ['people.manage'] }], capabilities, new Set());
    const fns = new HubFns();
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- nothing reads the services while registering
    contributed.register(fns, {} as unknown as HubServices);
    expect(contributed.decls().map((decl) => decl.name)).toEqual(['people_only', 'always']);
    expect(contributed.off()).toEqual([{ fn: 'hub/people_and_groups', capability: 'groups.manage' }]);
    on.add('groups.manage');
    expect(contributed.decls().map((decl) => decl.name)).toEqual(['people_only', 'always']);
    expect(fns.has(QualifiedName.parse('hub/people_and_groups'))).toBe(false);
    expect(fns.has(QualifiedName.parse('hub/people_only'))).toBe(true);
    // a hub started now offers it
    expect(new ExtensionHubFns([{ extension, settings: {}, granted: [] }], capabilities, new Set()).decls().map((decl) => decl.name)).toEqual(['people_only', 'people_and_groups', 'always']);
  });

  it('refuses a capability that is not a capability name, in a list too', () => {
    expect(hubFnProblems([adding('one', [named('odd', { capability: ['people.manage', 'Not A Name'] })])], new Set())).toEqual([
      expect.stringContaining('one\'s hub fn odd needs Not A Name, which is not a capability name'),
    ]);
  });
});

describe('a contributed fn on a whole hub', { timeout: 120_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'harness-hub-fns-'));
  const provider = new ScriptedProvider();
  const record: Recorded = recorded();
  const ADA = ActorId.parse(mintId('actor'));
  let running: RunningHub;
  let refresh: (now: number) => Promise<void>;
  const now = Date.now();

  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
    if (!('privateKey' in pair)) throw new Error('not a key pair');
    // audit.export only: the fn that needs telemetry.export stays out
    const license = await signLicense({
      customer: 'Example Co', seats: 5, capabilities: ['audit.export'], issued: new Date(now - 60_000).toISOString(), expires: new Date(now + 86_400_000).toISOString(),
    }, pair.privateKey);
    const extension: HubExtension = testExtension(await exportLicenseKey(pair.publicKey), record);
    const extensions = await prepareExtensions([extension], { env: { TEST_EXTENSION_LICENSE: license }, hubKeys: new Set(), now, log: memoryLog().log });
    refresh = (at) => extensions.refresh(at);
    const base = testSettings();
    running = await startHub({
      port: 0, log: memoryLog().log, pushSender: recordingPush(), signals: false, extensions,
      keyMaker: { secret: () => 'k'.repeat(48), vapid: () => ({ publicKey: 'pub', privateKey: 'priv' }) },
      settings: {
        ...base,
        hubEnv: { ...base.hubEnv, FNLOOM_DB_FILE: ':memory:', FNLOOM_KEYS_FILE: join(dir, 'keys.json'), FNLOOM_FILES_DIR: join(dir, 'files'), FNLOOM_SYSTEMS_DIR: join(dir, 'systems') },
        logEnv: { ...base.logEnv, FNLOOM_LOG_FILES: false },
      },
      modules: hubModules({ llm: () => ({ providers: { [SCRIPTED_AS]: provider }, models: [TEST_MODEL] }) }),
    });
    await running.services.store.table('actors').insert({ id: ADA, kind: 'user', name: 'Ada', about: '', email: 'ada@example.com', role: 'admin', createdAt: 1, disabled: false });
  }, 120_000);

  afterAll(async () => {
    await running.stop();
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  /** Send a message and run its turn to the end with the model's scripted replies, approving what it waits on. */
  async function chat(text: string, replies: ScriptedReply[], approve = true): Promise<{ turn: TurnId; results: string[]; asked: string[] }> {
    const { chat: service, store, execution } = running.services;
    const session = (await service.sessions.create({ owner: ADA })).id;
    provider.script(...replies);
    const sent = await service.turns.send({ session, author: ADA, parts: [{ type: 'text', text }], client: { timeZone: 'UTC', locale: 'en', now: 0 } });
    const asked: string[] = [];
    for (let i = 0; i < 1_000 && (await store.table('turns').get(sent.turn))?.status === 'running'; i += 1) {
      const pending = (await store.table('approvals').find({ where: { status: 'pending' }, limit: 1 })).items[0];
      if (pending !== undefined) {
        asked.push(pending.fn);
        await execution.policies.answer(pending.id, { by: ADA, approve, remember: 'once' });
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect((await store.table('turns').get(sent.turn))?.status).toBe('done');
    const last = provider.requests.at(-1);
    const results = (last?.messages ?? []).filter((message) => message.role === 'tool').map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)));
    return { turn: sent.turn, results, asked };
  }

  /** The runs of a turn as fn and status, oldest first. */
  async function runsOf(turn: TurnId): Promise<Array<{ fn: string; status: string }>> {
    const runs = (await running.services.store.table('runs').find({ where: { turn }, limit: 50 })).items;
    return runs.filter((one) => one.fn !== 'hub/chat').sort((a, b) => a.createdAt - b.createdAt).map((one) => ({ fn: one.fn, status: one.status }));
  }

  it('lists it with the hub\'s own fns, with its description, tags and API group; one whose capability is off is left out', async () => {
    const { catalog } = running.services;
    const note = await catalog.fn(QualifiedName.parse('hub/test_note'));
    expect(note?.decl).toMatchObject({ description: 'Keep a note for the test extension: a line of text it records.', tags: ['admin'], group: 'rules', examples: [expect.objectContaining({ args: { text: 'Buy milk.' } })] });
    expect(note?.available).toBe(true);
    expect((await catalog.fn(QualifiedName.parse('hub/test_peek')))?.decl.tags).toEqual(['read']);
    expect(await catalog.fn(QualifiedName.parse('hub/test_locked'))).toBeUndefined();
    const names = (await catalog.fns({ system: SystemName.parse('hub') })).map((one) => one.name);
    expect(names).toEqual(expect.arrayContaining(['hub/test_note', 'hub/test_peek', 'hub/set_budget']));
    expect(names).not.toContain('hub/test_locked');
  });

  it('runs from chat after the person approves it, recorded as a run like the hub\'s own fns', async () => {
    const { turn, results, asked } = await chat('Note that we need milk', [
      calls([['hub__fns_load', { fns: ['hub/test_note'] }]]),
      calls([['hub__test_note', { text: 'Buy milk.' }]]),
      says('Noted.'),
    ]);
    expect(asked).toEqual(['hub/test_note']);
    expect(await runsOf(turn)).toEqual([{ fn: 'hub/fns_load', status: 'done' }, { fn: 'hub/test_note', status: 'done' }]);
    expect(record.notes).toEqual([{ text: 'Buy milk.', user: ADA }]);
    expect(results.at(-1)).toContain('"kept":1');
  });

  it('runs a fn tagged read without asking', async () => {
    const { turn, asked } = await chat('How many notes?', [
      calls([['hub__fns_load', { fns: ['hub/test_peek'] }]]),
      calls([['hub__test_peek', {}]]),
      says('One.'),
    ]);
    expect(asked).toEqual([]);
    expect(await runsOf(turn)).toEqual([{ fn: 'hub/fns_load', status: 'done' }, { fn: 'hub/test_peek', status: 'done' }]);
  });

  it('runs nothing when the person declines', async () => {
    const { turn, asked } = await chat('Note that we need eggs', [
      calls([['hub__fns_load', { fns: ['hub/test_note'] }]]),
      calls([['hub__test_note', { text: 'Buy eggs.' }]]),
      says('Not noted.'),
    ], false);
    expect(asked).toEqual(['hub/test_note']);
    expect((await runsOf(turn)).at(-1)).toMatchObject({ fn: 'hub/test_note' });
    expect(record.notes).toHaveLength(1);
  });

  it('refuses it once its capability turns off (the license expired), saying why', async () => {
    await refresh(now + 2 * 86_400_000);
    expect(running.services.capabilities.has('audit.export')).toBe(false);
    const { turn, results } = await chat('Note that we need bread', [
      calls([['hub__fns_load', { fns: ['hub/test_note'] }]]),
      calls([['hub__test_note', { text: 'Buy bread.' }]]),
      says('I can\'t.'),
    ]);
    expect((await runsOf(turn)).at(-1)).toEqual({ fn: 'hub/test_note', status: 'failed' });
    expect(results.at(-1)).toContain('it needs the capability audit.export, which is off on this hub now');
    expect(record.notes).toHaveLength(1);
  });
});
