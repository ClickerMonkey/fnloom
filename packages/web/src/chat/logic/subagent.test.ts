import { describe, expect, it } from 'vitest';
import { subagentFacts } from './subagent.ts';

const RESULT = {
  answer: 'Three files read it.', status: 'stopped', reason: 'It stopped after 4 iterations without an answer.',
  calls: [{ fn: 'fs/read', count: 3, failed: 1 }, { fn: 'fs/grep', count: 1, failed: 0 }], steps: 4, modelCalls: 4, tokens: 900, cost: 0.004, time: 12_000,
  run: 'run_child', session: 'ses_child',
  limits: { maxSpend: 0.05, timeout: 120_000, maxSteps: 4, depth: 0, fns: ['fs/*'] },
};

describe('a hub/subagent run in its details', () => {
  it('says how it ended, the limits it ran under and what it called, with its run and chat', () => {
    expect(subagentFacts('hub/subagent', RESULT)).toEqual({
      ended: 'Stopped early', reason: 'It stopped after 4 iterations without an answer.',
      limits: ['up to $0.05', 'up to 2m 00s', '4 steps', 'no subagents of its own', 'only fs/*'],
      calls: '4 steps, fs/read ×3 (1 failed), fs/grep', run: 'run_child', session: 'ses_child',
    });
  });

  it('says nothing for another fn, or before it has a result', () => {
    expect(subagentFacts('hub/run_status', RESULT)).toBeUndefined();
    expect(subagentFacts('hub/subagent', undefined)).toBeUndefined();
    expect(subagentFacts('hub/subagent', { answer: 'not a result' })).toBeUndefined();
  });
});
