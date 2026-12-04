/**
 * The entry bundled into `check-<version>.mjs`: the compatibility checker as a process. It reads nothing itself:
 * over its IPC channel it gets `{ type: 'facts', facts, target }` and answers `{ type: 'probes', probes }`, then gets
 * `{ type: 'answers', answers }` and answers `{ type: 'report', report }`; or `{ type: 'system', system, target }` and
 * answers `{ type: 'report', report }`. Run with Node's permission model by whoever starts it.
 */
import type { CheckFacts, ProbeAnswer, SystemFacts } from '@fnloom/core';
import { checkSystem, evaluate, probes, type CheckTarget } from './checker.ts';

let pending: { facts: CheckFacts; target: CheckTarget } | undefined;
process.on('message', (message: { type?: string; facts?: CheckFacts; target?: CheckTarget; answers?: ProbeAnswer[]; system?: SystemFacts }) => {
  if (message.type === 'facts' && message.facts !== undefined && message.target !== undefined) {
    pending = { facts: message.facts, target: message.target };
    process.send?.({ type: 'probes', probes: probes(message.facts, message.target) });
  } else if (message.type === 'answers' && pending !== undefined) {
    process.send?.({ type: 'report', report: evaluate(pending.facts, message.answers ?? [], pending.target) });
    setTimeout(() => process.exit(0), 20);
  } else if (message.type === 'system' && message.system !== undefined && message.target !== undefined) {
    process.send?.({ type: 'report', report: checkSystem(message.system, message.target) });
    setTimeout(() => process.exit(0), 20);
  }
});
