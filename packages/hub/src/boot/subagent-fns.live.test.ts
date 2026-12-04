/**
 * Live: `hub/subagent` end to end on a real hub (every real module, an in-memory database) and a cheap OpenRouter model
 * (`liveModels()`). A chat is asked, as a person would ask, for something a helper can look up on its own; the chat
 * hands it to a subagent kept to the hub's context fns, the subagent finds and reads the item in its own chat and
 * answers, and the chat answers the person with it. Its spend is in the chat's turn, and everything spends under
 * $0.05. Skipped without `OPENROUTER_API_KEY`. Run with `npm run test:live`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActorId, mintId, QualifiedName, SubagentResult, SUBAGENT_KEY } from '@fnloom/core';
import { liveModels } from '@fnloom/sdk/server/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { recordingPush, testSettings } from '../api/testing/rig.ts';
import { openRouterProviders } from '../execution/providers.ts';
import { memoryLog } from '../testing.ts';
import { modelEnv } from './env.ts';
import type { RunningHub } from './index.ts';
import { hubModules } from './modules.ts';
import { startHub } from './start.ts';

/** The most the whole test may spend, in USD. */
const CAP = 0.05;
const dir = mkdtempSync(join(tmpdir(), 'harness-subagent-live-'));
const ADA = ActorId.parse(mintId('actor'));
let running: RunningHub | undefined;

afterAll(async () => {
  await running?.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('subagents (live)', () => {
  const key = modelEnv.get('OPENROUTER_API_KEY');
  it.skipIf(key === undefined)('the chat hands a lookup to a subagent kept to some fns, which answers back', { timeout: 300_000 }, async () => {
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
    const { store, chat } = hub.services;
    await store.table('actors').insert({ id: ADA, kind: 'user', name: 'Ada', about: '', email: 'ada@example.com', role: 'admin', createdAt: 1, disabled: false });

    // a plain request, as a person would put it; the chat decides to hand it on
    const session = (await chat.sessions.create({ owner: ADA })).id;
    const sent = await chat.turns.send({
      session, author: ADA, client: { timeZone: 'UTC', locale: 'en', now: Date.now() },
      parts: [{ type: 'text', text: 'Please have a helper look up what this app says about undoing things, using only the context fns, and tell me in two sentences.' }],
    });
    for (let i = 0; i < 2_400 && (await store.table('turns').get(sent.turn))?.status === 'running'; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    const turn = await store.table('turns').get(sent.turn);
    expect(turn?.status).toBe('done');
    const call = (await store.table('runs').find({ where: { turn: sent.turn, fn: QualifiedName.parse('hub/subagent') }, limit: 5 })).items[0];
    expect(call, 'the chat did not start a subagent').toBeDefined();
    const result = SubagentResult.parse(call?.outcome?.status === 'done' ? call.outcome.result : undefined);
    const agent = (await store.table('runs').find({ where: { parent: call?.id ?? 'none', key: SUBAGENT_KEY }, limit: 1 })).items[0];
    const own = agent?.session === undefined ? undefined : await store.table('sessions').get(agent.session);

    // the subagent: its own hidden chat, its answer back, its spend in the chat's turn
    expect(result.status).toBe('done');
    expect(result.answer.length).toBeGreaterThan(0);
    expect(own?.subagent?.chat).toBe(session);
    expect(result.cost).toBeGreaterThan(0);
    expect(turn?.cost ?? 0).toBeGreaterThanOrEqual(result.cost);
    const spent = (await store.table('llmInteractions').find({ limit: 500 })).items.reduce((sum, one) => sum + one.cost, 0);
    const report = { model, spent, subagent: { status: result.status, steps: result.steps, calls: result.calls, fns: result.limits.fns, cost: result.cost } };
    console.info('live.subagent', report);
    const out = process.env['FNLOOM_LIVE_REPORT'];
    if (out !== undefined && out !== '') writeFileSync(out, JSON.stringify(report, null, 2));
    expect(spent).toBeLessThan(CAP);
  });
});
