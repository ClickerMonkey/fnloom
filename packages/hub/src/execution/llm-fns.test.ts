/**
 * Saved llm fns as runs: a `hub/llm` fn whose payload carries its own
 * signature runs on the agent loop with only its args and its prompt, answers with a value of its result type, keeps
 * to its spend limit, waits on its fns' approvals, picks up after a restart, reports progress, and is refused when it
 * would nest too deep or call itself more than it allows.
 */
import { agent, fn, fnDecl, g, type AnyFnDef } from '@fnloom/sdk';
import { JsonObject, QualifiedName, type Run, type RunId, type RunSettled, type Turn } from '@fnloom/core';
import { afterEach, describe, expect, it } from 'vitest';
import { argsMessage, resultProblems, stateOf } from './agent.ts';
import { AGENT_KIND, type AgentKind, type RunInput } from './index.ts';
import { AGENT_DEPTH, selfCallsOf } from './runs.ts';
import { fnSignature } from '../catalog/signature.ts';
import { ginTypeOf } from '@fnloom/sdk';
import { ALICE, AGENT, calls, executionRig, says, testSettings, until, type ExecutionRig } from './testing.ts';

let rig: ExecutionRig;
afterEach(async () => { await rig.module.stop(); });

const readDef = fn({ description: 'Read a file.', args: g.obj({ path: g.text() }), returns: g.text(), tags: ['read'] });
const writeDef = fn({ description: 'Write a file.', args: g.obj({ path: g.text(), text: g.text() }), returns: g.bool() });

/** Declare a saved llm fn on the rig: an agent whose payload carries its signature, as `hub/llm_save` writes it. */
function saved(r: ExecutionRig, name: string, def: AnyFnDef, payload: Record<string, unknown> = {}): QualifiedName {
  const record = r.catalog.add('hub', name, def);
  const base = JsonObject.parse(record.decl.payload);
  r.catalog.set(record.name, { decl: { ...record.decl, payload: JsonObject.parse({ ...base, args: record.decl.args, returns: record.decl.returns, injected: 'none', ...payload }) } });
  return record.name;
}

const triage = agent({
  description: 'Sorts a support message.', args: g.obj({ message: g.text() }), returns: g.obj({ category: g.enum(['billing', 'bug', 'question']), urgency: g.num({ min: 1, max: 5 }) }),
  instructions: 'Sort this message: {{args.message}}', maxIterations: 4,
});
const reader = agent({ description: 'Reads a file and says what it holds.', args: g.obj({ path: g.text() }), returns: g.text(), instructions: 'Read {{args.path}} and say what it holds.', maxIterations: 4 });
const writer = agent({ description: 'Writes a note.', args: g.obj({ text: g.text() }), returns: g.text(), instructions: 'Write {{args.text}} to notes.txt.', maxIterations: 4 });

async function started(settings = testSettings()): Promise<ExecutionRig> {
  rig = await executionRig({ settings });
  rig.catalog.add('fs', 'read', readDef);
  rig.catalog.add('fs', 'write', writeDef);
  saved(rig, 'triage', triage);
  saved(rig, 'reader', reader, { tools: ['fs/read'] });
  saved(rig, 'writer', writer, { tools: ['fs/write'] });
  await rig.module.start();
  return rig;
}

function input(turn: Turn, fnName: QualifiedName, args: RunInput['args']): RunInput & { kind: AgentKind } {
  return { kind: AGENT_KIND, fn: fnName, args, turn: turn.id, key: 'call', actor: ALICE, caller: AGENT, priority: 'interactive', background: false, handlers: [] };
}

async function runTo(r: ExecutionRig, run: RunId): Promise<{ settled: RunSettled; row: Run }> {
  const settled = await r.module.runs.wait(run);
  const row = await r.module.runs.get(run);
  if (row === undefined) throw new Error('no run');
  return { settled, row };
}

const json = (value: unknown) => says(JSON.stringify(value));

describe('a saved llm fn as a run', () => {
  it('sees only its args and its prompt, and answers with a value of its result type', async () => {
    const r = await started();
    const turn = await r.turn();
    r.provider.script(json({ category: 'billing', urgency: 4 }));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/triage'), { message: 'Charged twice.' }));
    const { settled, row } = await runTo(r, run);
    expect(settled).toEqual({ status: 'done', result: { category: 'billing', urgency: 4 } });
    const request = r.provider.requests[0];
    expect(request?.messages[0]?.content).toContain('Sort this message: Charged twice.');
    // its conversation opens with its args, and holds no chat
    expect(request?.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([argsMessage({ message: 'Charged twice.' })]);
    expect(stateOf(row).messages?.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(r.chat.begun).toHaveLength(0);
  });

  it('sends an answer that does not fit its result type back to the model, and keeps the one that fits', async () => {
    const r = await started();
    const turn = await r.turn();
    r.provider.script(json({ category: 'billing', urgency: 4, mood: 'cross' }), json({ category: 'billing', urgency: 4 }));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/triage'), { message: 'Charged twice.' }));
    const { settled, row } = await runTo(r, run);
    expect(settled).toEqual({ status: 'done', result: { category: 'billing', urgency: 4 } });
    expect(JSON.stringify(stateOf(row).messages)).toContain('does not fit the result type');
  });

  it('fails output-invalid once the retries are used up', async () => {
    const r = await started();
    const turn = await r.turn();
    const bad = { category: 'billing', urgency: 4, mood: 'cross' };
    r.provider.script(json(bad), json(bad), json(bad));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/triage'), { message: 'Charged twice.' }));
    expect((await runTo(r, run)).settled).toMatchObject({ status: 'failed', error: { class: 'retry', code: 'output-invalid' } });
    expect(r.provider.requests).toHaveLength(3);
  });

  it('reports its progress and streams its text on its run, not into a chat message', async () => {
    const r = await started();
    r.connect('fs');
    const turn = await r.turn();
    r.provider.script(calls([['fs__read', { path: 'a.txt' }]]), says('It holds a list of cats.'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/reader'), { path: 'a.txt' }));
    expect((await runTo(r, run)).settled).toEqual({ status: 'done', result: 'It holds a list of cats.' });
    const updates = r.bus.of('run.update').filter((u) => u.run === run).map((u) => u.update);
    const progress = updates.flatMap((u) => (u.type === 'progress' ? [u.progress] : []));
    expect(progress.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(progress)).toContain('Asking fs/read');
    const streamed = updates.flatMap((u) => (u.type === 'stream' && u.text !== undefined ? [u.text] : [])).join('');
    expect(streamed).toBe('It holds a list of cats.');
    expect(r.chat.streamed).toHaveLength(0);
  });

  it('stops at its spend limit, before the model call that would pass it', async () => {
    const r = await started();
    r.connect('fs');
    saved(r, 'thrifty', reader, { tools: ['fs/read'], limits: { maxSpend: 0.0015 } });
    const turn = await r.turn();
    r.provider.script(calls([['fs__read', { path: 'a.txt' }]], 0.002), says('never asked'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/thrifty'), { path: 'a.txt' }));
    const { settled } = await runTo(r, run);
    expect(settled).toMatchObject({ status: 'failed', error: { code: 'budget' } });
    expect(r.provider.requests).toHaveLength(1);
  });

  it('waits for the approval one of its fns asks for, and finishes once it is given', async () => {
    const r = await started();
    r.connect('fs');
    const turn = await r.turn();
    r.provider.script(calls([['fs__write', { path: 'notes.txt', text: 'hi' }]]), says('Written.'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/writer'), { text: 'hi' }));
    await until(() => r.bus.of('approval').length > 0, 'the approval');
    expect((await r.module.runs.get(run))?.status).toBe('waiting');
    const approval = r.bus.of('approval')[0]?.approval;
    if (approval === undefined) throw new Error('no approval');
    await r.module.policies.answer(approval.id, { by: ALICE, approve: true, remember: 'once' });
    expect((await runTo(r, run)).settled).toEqual({ status: 'done', result: 'Written.' });
  });

  it('picks up after a hub restart while it waits, with no step run twice', async () => {
    const r = await started();
    r.connect('fs');
    const turn = await r.turn();
    r.provider.script(calls([['fs__write', { path: 'notes.txt', text: 'hi' }]]), says('Written after the restart.'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/writer'), { text: 'hi' }));
    await until(() => r.bus.of('approval').length > 0, 'the approval');
    await r.restart();
    const approval = (await r.store.table('approvals').find({ where: { status: 'pending' }, limit: 1 })).items[0];
    if (approval === undefined) throw new Error('no approval');
    await r.module.policies.answer(approval.id, { by: ALICE, approve: true, remember: 'once' });
    await until(async () => (await r.module.runs.get(run))?.status === 'done', 'the run to finish');
    expect((await r.module.runs.get(run))?.outcome).toEqual({ status: 'done', result: 'Written after the restart.' });
    expect(r.provider.requests).toHaveLength(2);
  });
});

describe('nesting agents', () => {
  const a = agent({ description: 'A.', args: g.obj({ q: g.text() }), returns: g.text(), instructions: 'A {{args.q}}', maxIterations: 3 });
  const b = agent({ description: 'B.', args: g.obj({ q: g.text() }), returns: g.text(), instructions: 'B {{args.q}}', maxIterations: 3 });

  it('refuses A → B → A when A may not call itself, with no run made, and says why', async () => {
    const r = await started();
    saved(r, 'a', a, { tools: ['hub/b'] });
    saved(r, 'b', b, { tools: ['hub/a'] });
    const turn = await r.turn();
    r.provider.script(calls([['hub__b', { q: 'x' }]]), calls([['hub__a', { q: 'y' }]]), says('B gave up on A.'), says('A done.'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/a'), { q: 'go' }));
    expect((await runTo(r, run)).settled).toEqual({ status: 'done', result: 'A done.' });
    const runs = (await r.store.table('runs').find({ where: { turn: turn.id }, limit: 50 })).items;
    expect(runs.map((one) => one.fn).sort()).toEqual(['hub/a', 'hub/b']);
    const told = r.provider.requests[2]?.messages.find((m) => m.role === 'tool')?.content;
    expect(told).toContain('can\'t call itself');
  });

  it('lets A call itself once when its selfCalls is 1, and no deeper', async () => {
    const r = await started();
    saved(r, 'a', a, { tools: ['hub/a'], selfCalls: 1 });
    const turn = await r.turn();
    r.provider.script(calls([['hub__a', { q: 'again' }]]), calls([['hub__a', { q: 'and again' }]]), says('inner done'), says('outer done'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/a'), { q: 'go' }));
    expect((await runTo(r, run)).settled).toEqual({ status: 'done', result: 'outer done' });
    const runs = (await r.store.table('runs').find({ where: { turn: turn.id }, limit: 50 })).items;
    expect(runs.filter((one) => one.fn === 'hub/a')).toHaveLength(2);
  });

  it('refuses a call past the hub\'s agent depth', async () => {
    const r = await started(testSettings({}, { FNLOOM_AGENT_MAX_DEPTH: 1 }));
    saved(r, 'a', a, { tools: ['hub/b'] });
    saved(r, 'b', b);
    const turn = await r.turn();
    r.provider.script(calls([['hub__b', { q: 'x' }]]), says('A alone.'));
    const { run } = await r.module.agents.start(input(turn, QualifiedName.parse('hub/a'), { q: 'go' }));
    expect((await runTo(r, run)).settled).toEqual({ status: 'done', result: 'A alone.' });
    const told = r.provider.requests[1]?.messages.find((m) => m.role === 'tool')?.content;
    expect(told).toContain('the hub\'s limit');
    expect((await r.store.table('runs').find({ where: { turn: turn.id }, limit: 50 })).items.map((one) => one.fn)).toEqual(['hub/a']);
    expect(r.bus.of('approval')).toHaveLength(0);
  });

  it('reads selfCalls off a payload, 0 when absent', () => {
    const decl = fnDecl('a', a);
    expect(selfCallsOf({ decl: { ...decl, payload: { selfCalls: 2 } } })).toBe(2);
    expect(selfCallsOf({ decl: { ...decl, payload: {} } })).toBe(0);
    expect(AGENT_DEPTH).toBe('agent-depth');
  });
});

describe('checking an answer against its result type', () => {
  const returns = g.obj({ category: g.enum(['billing', 'bug']), urgency: g.num({ min: 1, max: 5 }) });
  const signature = fnSignature(QualifiedName.parse('hub/t'), ginTypeOf(g.obj({}).toJSON()), ginTypeOf(returns.toJSON()));

  it('finds nothing wrong with an answer that fits', () => {
    expect(resultProblems(signature, { category: 'bug', urgency: 2 })).toEqual([]);
  });

  it('names what does not fit', () => {
    expect(resultProblems(signature, { category: 'other', urgency: 9 }).join(' ')).toMatch(/category|urgency/);
    expect(resultProblems(signature, { category: 'bug', urgency: 2, extra: true }).length).toBeGreaterThan(0);
  });
});

describe('a code fn waiting on a saved llm fn across a hub restart', () => {
  /** A code-like system's run that calls hub/writer with a key, as a program's `ctx.call` does; `key` per attempt. */
  async function codeRun(r: ExecutionRig, keyFor: (attempt: number) => string | undefined) {
    r.catalog.add('code', 'note', fn({ description: 'Writes a note through an llm fn.', args: g.obj({}), returns: g.text() }));
    const record = r.catalog.records.get(QualifiedName.parse('code/note'));
    if (record !== undefined) r.catalog.set(record.name, { decl: { ...record.decl, deps: [QualifiedName.parse('hub/writer')] } });
    const code = r.connect('code');
    let attempt = 0;
    code.behaviour.run = async (request) => {
      attempt += 1;
      const key = keyFor(attempt);
      if (key === undefined) return { status: 'failed', error: { class: 'caller', message: 'its calls moved' } };
      const { settled } = await r.module.runs.start({
        fn: QualifiedName.parse('hub/writer'), args: { text: 'hi' }, turn: request.run.turn, parent: request.run.id, key, actor: ALICE, caller: ALICE, priority: 'interactive', background: false, handlers: [],
      });
      const out = await settled;
      return out.status === 'done' ? { status: 'done', result: out.result } : { status: 'failed', error: { class: 'caller', message: 'the llm fn failed' } };
    };
    return code;
  }

  async function startCode(r: ExecutionRig): Promise<{ turn: Turn; run: RunId }> {
    const turn = await r.turn();
    const { run } = await r.module.runs.start({ fn: QualifiedName.parse('code/note'), args: {}, turn: turn.id, key: 'top', actor: ALICE, caller: ALICE, priority: 'interactive', background: false, handlers: [] });
    await until(() => r.bus.of('approval').length > 0, 'the llm fn\'s approval');
    return { turn, run };
  }

  async function approve(r: ExecutionRig): Promise<void> {
    const approval = (await r.store.table('approvals').find({ where: { status: 'pending' }, limit: 1 })).items[0];
    if (approval === undefined) throw new Error('no approval');
    await r.module.policies.answer(approval.id, { by: ALICE, approve: true, remember: 'once' });
  }

  it('replays its call with the same key and picks up the same llm fn run, ending with its result', async () => {
    const r = await started();
    r.connect('fs');
    const code = await codeRun(r, () => 'hub/writer#1');
    r.provider.script(calls([['fs__write', { path: 'notes.txt', text: 'hi' }]]), says('Written.'));
    const { run } = await startCode(r);
    await r.restart();
    r.bus.publish('system.status', { system: code.name, status: 'connected' });
    await until(() => code.requests.length >= 2, 'the restart');
    expect(code.requests[1]?.resume?.reason).toBe('restart');
    await approve(r);
    await until(async () => (await r.module.runs.get(run))?.status === 'done', 'the code run');
    expect((await r.module.runs.get(run))?.outcome).toEqual({ status: 'done', result: 'Written.' });
    expect((await r.store.table('runs').find({ where: { parent: run }, limit: 10 })).items).toHaveLength(1);
  });

  it('fails saying a hub restart stopped it when it can\'t pick up where it was, and cancels the llm fn run', async () => {
    const r = await started();
    r.connect('fs');
    const code = await codeRun(r, (attempt) => (attempt === 1 ? 'hub/writer#1' : undefined));
    r.provider.script(calls([['fs__write', { path: 'notes.txt', text: 'hi' }]]));
    const { run } = await startCode(r);
    const child = (await r.store.table('runs').find({ where: { parent: run }, limit: 1 })).items[0];
    await r.restart();
    r.bus.publish('system.status', { system: code.name, status: 'connected' });
    await until(async () => (await r.module.runs.get(run))?.status === 'failed', 'the code run to fail');
    const outcome = (await r.module.runs.get(run))?.outcome;
    expect(outcome).toMatchObject({ status: 'failed', error: { class: 'caller', code: 'interrupted' } });
    expect(outcome?.status === 'failed' ? outcome.error.message : '').toContain('was stopped by a hub restart while it waited on hub/writer. Run it again.');
    await until(async () => (await r.module.runs.get(child?.id ?? run))?.status === 'cancelled', 'the llm fn run to be cancelled');
  });
});
