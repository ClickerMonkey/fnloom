/**
 * A turn's tree reads its LLM calls without their requests and responses (whole prompts and answers), which it never
 * shows; and a subagent's steps and model calls are counted by the database, not by reading its calls.
 */
import { describe, expect, it } from 'vitest';
import { IDS, type LlmInteraction } from '@fnloom/core';
import { ReadCountingStore, testStore } from '../../testing.ts';
import { callsOf } from '../../boot/subagent-fns.ts';
import { treeRuns } from './runs.ts';

const TURN = IDS.turn.parse('trn_t');
const RUN = IDS.run.parse('run_t');

/** An LLM call of the run with a long prompt, in an iteration. */
function call(n: number, iteration: number): LlmInteraction {
  return {
    id: IDS.llmInteraction.parse(`llm_${String(n)}`), turn: TURN, run: RUN, iteration, provider: 'p', model: 'm', request: { messages: [{ role: 'user', content: 'x'.repeat(2000) }] },
    cost: 0.01, status: 'done', priority: 'interactive', queuedAt: n,
  };
}

describe('reading a turn’s calls', () => {
  it('leaves the calls’ requests and responses out of the tree', async () => {
    const store = await testStore();
    await store.table('llmInteractions').putAll([call(1, 0), call(2, 1)]);
    const counting = new ReadCountingStore(store);
    const { calls } = await treeRuns(counting, TURN);
    expect(calls.map((one) => [one.id, one.model, one.cost, one.status])).toEqual([['llm_1', 'm', 0.01, 'done'], ['llm_2', 'm', 0.01, 'done']]);
    expect(counting.finds.filter((find) => find.table === 'llmInteractions').map((find) => find.unread)).toEqual([['request', 'response']]);
  });

  it('counts a subagent’s steps (distinct iterations) and model calls without reading them', async () => {
    const store = await testStore();
    await store.table('llmInteractions').putAll([call(1, 0), call(2, 0), call(3, 1), call(4, 2), call(5, 2)]);
    const counting = new ReadCountingStore(store);
    expect(await callsOf(counting, RUN)).toEqual({ steps: 3, calls: 5 });
    expect(counting.read('llmInteractions')).toBe(0);
  });
});
