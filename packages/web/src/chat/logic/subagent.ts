/**
 * A `hub/subagent` run as its details show it: how its subagent ended, the limits it ran under in words, what it
 * called, and its own run and chat to open.
 */
import { SUBAGENT_FN, SubagentResult, type Json, type RunId, type SessionId } from '@fnloom/core';
import { formatCost, formatDuration } from './format.ts';

/** What a run's details say about its subagent. */
export interface SubagentFacts {
  readonly ended: string;
  readonly reason?: string;
  readonly limits: readonly string[];
  readonly calls: string;
  readonly run: RunId;
  readonly session: SessionId;
}

/** How a subagent ended, in words. */
const ENDED = { done: 'Answered', stopped: 'Stopped early', cancelled: 'Cancelled' } as const;

/** The facts of a finished `hub/subagent` run, or undefined for any other run (or one with no result yet). */
export function subagentFacts(fn: string, result: Json | undefined): SubagentFacts | undefined {
  if (fn !== SUBAGENT_FN || result === undefined) { return undefined; }
  const parsed = SubagentResult.safeParse(result);
  if (!parsed.success) { return undefined; }
  const { status, reason, limits, calls, steps, run, session } = parsed.data;
  const words = [
    `up to ${formatCost(limits.maxSpend)}`,
    `up to ${formatDuration(limits.timeout)}`,
    ...(limits.maxSteps === undefined ? [] : [`${String(limits.maxSteps)} steps`]),
    ...(limits.maxTokens === undefined ? [] : [`${limits.maxTokens.toLocaleString('en-US')} tokens`]),
    ...(limits.maxCalls === undefined ? [] : [`${String(limits.maxCalls)} model calls`]),
    limits.depth === 0 ? 'no subagents of its own' : `subagents ${String(limits.depth)} deep`,
    ...(limits.model === undefined ? [] : [`model ${limits.model}`]),
    ...(limits.fns === undefined ? [] : [`only ${limits.fns.join(', ')}`]),
  ];
  const called = calls.length === 0 ? 'no fns' : calls.map((one) => `${one.fn}${one.count > 1 ? ` ×${String(one.count)}` : ''}${one.failed > 0 ? ` (${String(one.failed)} failed)` : ''}`).join(', ');
  return {
    ended: ENDED[status], ...(reason === undefined ? {} : { reason }), limits: words,
    calls: `${String(steps)} step${steps === 1 ? '' : 's'}, ${called}`, run, session,
  };
}
