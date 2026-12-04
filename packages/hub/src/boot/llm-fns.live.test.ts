/**
 * Live: a saved llm fn end to end on a real hub (every real module, an in-memory database) and a cheap OpenRouter model
 * (`liveModels()`). `hub/make_llm` writes the fn from a plain request (its args, answer and the one read fn it calls),
 * checks it with `hub/llm_try` and saves it with `hub/llm_save`; the fn is then run with args, calls that read fn, and
 * answers with a value of its result type; its run keeps a transcript. Everything spends under $0.05. Skipped without
 * `OPENROUTER_API_KEY`. Run with `npm run test:live`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActorId, declaredArgs, mintId, QualifiedName, type Json, type UserView } from '@fnloom/core';
import { liveModels } from '@fnloom/sdk/server/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { recordingPush, testSettings } from '../api/testing/rig.ts';
import { openPersonTurn } from '../api/web/access.ts';
import { runTranscript } from '../api/web/llm-fns.ts';
import { openRouterProviders } from '../execution/providers.ts';
import { memoryLog } from '../testing.ts';
import { modelEnv } from './env.ts';
import type { RunningHub } from './index.ts';
import { hubModules } from './modules.ts';
import { startHub } from './start.ts';

/** The most the whole test may spend, in USD. */
const CAP = 0.05;
const dir = mkdtempSync(join(tmpdir(), 'harness-llm-fns-live-'));
const ADA = ActorId.parse(mintId('actor'));
const ADA_VIEW: UserView = { id: ADA, kind: 'user', name: 'Ada', email: 'ada@example.com', role: 'admin', timeZone: 'UTC' };
let running: RunningHub | undefined;

afterAll(async () => {
  await running?.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Run a hub fn as Ada in a turn of hers (spend capped), and wait for it. */
async function asAda(hub: RunningHub, fn: string, args: Json) {
  const turn = await openPersonTurn(hub.services, ADA_VIEW);
  const started = await hub.services.execution.runs.start({ fn: QualifiedName.parse(fn), args, turn: turn.id, key: 'live', actor: ADA, caller: ADA, priority: turn.priority, background: false, handlers: [] });
  const settled = await started.settled;
  await turn.finish(settled.status === 'done');
  return { run: started.run, settled, row: await hub.services.execution.runs.get(started.run) };
}

describe('saved llm fns (live)', () => {
  const key = modelEnv.get('OPENROUTER_API_KEY');
  it.skipIf(key === undefined)('makes an llm fn with hub/make_llm, runs it calling a read fn, and keeps its transcript', { timeout: 300_000 }, async () => {
    const model = liveModels()[0] ?? 'openai/gpt-6-luna';
    const base = testSettings();
    const hub = await startHub({
      port: 0, log: memoryLog().log, pushSender: recordingPush(), signals: false,
      keyMaker: { secret: () => 'k'.repeat(48), vapid: () => ({ publicKey: 'pub', privateKey: 'priv' }) },
      settings: {
        ...base,
        hubEnv: { ...base.hubEnv, FNLOOM_DB_FILE: ':memory:', FNLOOM_KEYS_FILE: join(dir, 'keys.json'), FNLOOM_FILES_DIR: join(dir, 'files'), FNLOOM_SYSTEMS_DIR: join(dir, 'systems') },
        logEnv: { ...base.logEnv, FNLOOM_LOG_FILES: false },
        modelEnv: { ...base.modelEnv, FNLOOM_DEFAULT_MODEL: model },
        queueEnv: { ...base.queueEnv, FNLOOM_TURN_COST: CAP },
      },
      modules: hubModules({ llm: () => ({ providers: openRouterProviders(key) }) }),
    });
    running = hub;
    await hub.services.store.table('actors').insert({ id: ADA, kind: 'user', name: 'Ada', about: '', email: 'ada@example.com', role: 'admin', createdAt: 1, disabled: false });

    // 1. make it, as the chat would ask for it
    const made = await asAda(hub, 'hub/make_llm', {
      request: [
        'Make an llm fn that explains a hub context item in a sentence.',
        'Arg: item (text), the full name of a context item, like hub/llm_guide.',
        'It must read the item with hub/ctx_get (arg name = the item) and answer an object with title (text, the item\'s title) and summary (text, one sentence about what the item says).',
        'Example: item hub/llm_guide gives title "Llm fns" and a sentence about keeping language work as an llm fn.',
      ].join(' '),
    });
    expect(made.settled, made.settled.status === 'failed' ? made.settled.error.message : '').toMatchObject({ status: 'done' });
    const fnName = made.settled.status === 'done' && typeof made.settled.result === 'object' && made.settled.result !== null && !Array.isArray(made.settled.result) ? made.settled.result['fn'] : '';
    if (typeof fnName !== 'string') throw new Error('make_llm gave no fn name');
    const fn = await hub.services.catalog.fn(QualifiedName.parse(fnName));
    expect(fn?.decl.kind).toBe('hub/llm');
    expect(fn?.decl.deps).toContain('hub/ctx_get');

    // 2. run it: it calls the read fn and answers with a value of its type
    const argName = (fn === undefined ? [] : declaredArgs(fn.decl.args))[0] ?? 'item';
    const ran = await asAda(hub, fnName, { [argName]: 'hub/llm_guide' });
    expect(ran.settled, ran.settled.status === 'failed' ? ran.settled.error.message : '').toMatchObject({ status: 'done' });
    const answer = ran.settled.status === 'done' ? ran.settled.result : null;
    const text: unknown = expect.any(String);
    expect(answer).toMatchObject({ title: text, summary: text });

    // 3. its transcript: the prompt, the args, the read fn's call and the answer
    const transcript = await runTranscript(hub.services, ran.run, ADA_VIEW);
    expect(transcript.prompt).toBeDefined();
    expect(transcript.calls.map((call) => call.fn)).toContain('hub/ctx_get');
    expect(transcript.answer).toEqual(answer);

    // spend: recorded on the runs, and under the cap
    const spent = (await hub.services.store.table('llmInteractions').find({ limit: 200 })).items.reduce((sum, call) => sum + call.cost, 0);
    const report = { model, fn: fnName, spent, answer, steps: transcript.llmCalls.length, makeCost: made.row?.totalCost, runCost: ran.row?.totalCost };
    console.info('live.llm-fns', report);
    // where a run of it is asked to say what it spent (`FNLOOM_LIVE_REPORT`, a file path)
    const out = process.env['FNLOOM_LIVE_REPORT'];
    if (out !== undefined && out !== '') writeFileSync(out, JSON.stringify(report, null, 2));
    expect(ran.row?.totalCost).toBeGreaterThan(0);
    expect(spent).toBeLessThan(CAP);
  });
});
