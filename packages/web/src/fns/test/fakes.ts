/**
 * Test doubles for a fn's view: callers that answer with a fn found by search, its facts and its examples, paged.
 */
import { ActorId, ApprovalId, QualifiedName, RunId, SystemName, TurnId, type FnExampleView, type FnFacts, type FnSearchHit, type LlmFnSpec, type MyFn, type RunTranscript } from '@fnloom/core';
import { fakeCaller } from '../../test/fakes.ts';

/** The fn the fakes answer about. */
export const SAMPLE_FN = QualifiedName.parse('fs/bash');

/** Its search hit. */
export const SAMPLE_HIT: FnSearchHit = {
  item: 'fn', name: SAMPLE_FN, system: SystemName.parse('fs'), description: 'Run a shell command in a root.', kind: 'native', mode: 'delete',
  signature: 'bash(command: text, timeout?: num) → { output: text, code: num }', available: true,
};

/** Its facts: it spends nothing and usually takes a few seconds. */
export const SAMPLE_FACTS: FnFacts = {
  fn: SAMPLE_FN, kind: 'native', mode: 'delete', reads: ['fs/Entry'], writes: ['fs/Entry'], uses: [SAMPLE_FN], free: true, registry: [],
  cost: { min: 0, typical: 0, max: 0, basis: 'free', runs: 42 }, times: { runs: 42, typical: 2_400, slow: 18_000, longest: 61_000 }, longRunning: false,
};

/** Seven examples, so a page of five leaves two. */
export const SAMPLE_EXAMPLES: readonly FnExampleView[] = Array.from({ length: 7 }, (_, i) => ({
  id: `fex_${i}`, args: { command: `ls -la src/${i}` }, ...(i === 0 ? { note: 'List a folder.', result: { output: 'a.ts\nb.ts', code: 0 } } : {}),
}));

/** The fns a person saved, newest first: an llm fn, and a code fn waiting on an admin's host approval. */
export const SAMPLE_MY_FNS: readonly MyFn[] = [
  { name: QualifiedName.parse('hub/triage_ticket'), system: SystemName.parse('hub'), kind: 'hub/llm', description: 'Sort a support ticket into a queue.', visibility: 'private', available: true, updatedAt: 2_000 },
  {
    name: QualifiedName.parse('code/price_with_tax'), system: SystemName.parse('code'), kind: 'code/program', description: 'A price with tax added.', visibility: 'public', available: false,
    blocked: 'waiting for an admin to allow api.tax.example for tax_key', updatedAt: 1_000,
  },
];

/** The fn view's callers, answering with the samples. */
export function fakeFnsApi() {
  return {
    searchFns: fakeCaller<'searchFns'>(() => Promise.resolve({ items: [SAMPLE_HIT] })),
    modelCategoryList: fakeCaller<'modelCategoryList'>(() => Promise.resolve([{ name: 'fast', description: 'Quick and cheap.', models: ['openrouter/gpt-mini', 'qwen2.5:3b'] }, { name: 'best', description: '', models: ['openrouter/claude'] }])),
    myFns: fakeCaller<'myFns'>(() => Promise.resolve([...SAMPLE_MY_FNS])),
    fnFacts: fakeCaller<'fnFacts'>(() => Promise.resolve(SAMPLE_FACTS)),
    fnExamples: fakeCaller<'fnExamples'>((query) => {
      const offset = query.offset ?? 0;
      const limit = query.limit ?? 5;
      const items = SAMPLE_EXAMPLES.slice(offset, offset + limit);
      const next = offset + limit < SAMPLE_EXAMPLES.length ? offset + limit : undefined;
      return Promise.resolve({ fn: SAMPLE_FN, items: [...items], total: SAMPLE_EXAMPLES.length, ...(next === undefined ? {} : { next }) });
    }),
    fnsOfModelNames: fakeCaller<'fnsOfModelNames'>(() => Promise.resolve({})),
    llmFnGet: fakeCaller<'llmFnGet'>(({ fn }) => (fn === SAMPLE_LLM_FN ? Promise.resolve({ spec: SAMPLE_LLM_SPEC, owner: ActorId.parse('act_ada'), editable: true }) : Promise.reject(new Error('not a saved llm fn')))),
    llmFnTry: fakeCaller<'llmFnTry'>((args) => Promise.resolve({
      prompt: args.instructions.replaceAll('{{args.ticket}}', 'My card was charged twice'), args: { ticket: 'My card was charged twice' },
      fns: (args.fns ?? []).map((fn) => ({ fn, available: true })), model: 'openai/gpt-test', returns: args.returns ?? { name: 'text' }, problems: [], warnings: [],
    })),
    llmFnSave: fakeCaller<'llmFnSave'>((spec) => Promise.resolve({ saved: { fn: QualifiedName.parse(`hub/${spec.name}`), version: 1, created: spec.replace !== true, warnings: [] } })),
    llmFnRemove: fakeCaller<'llmFnRemove'>(({ fn }) => Promise.resolve({ fn, version: 2 })),
    llmFnRun: fakeCaller<'llmFnRun'>(() => Promise.resolve({ run: SAMPLE_TRANSCRIPT.run, turn: TurnId.parse('trn_llm1') })),
    runTranscript: fakeCaller<'runTranscript'>(() => Promise.resolve(SAMPLE_TRANSCRIPT)),
  };
}

/** A saved llm fn the fakes know. */
export const SAMPLE_LLM_FN = QualifiedName.parse('hub/triage_ticket');

/** Its spec: one text arg, a structured answer, one fn it may call. */
export const SAMPLE_LLM_SPEC: LlmFnSpec = {
  name: 'triage_ticket', description: 'Sort a support ticket into a queue.', usage: 'Give it the ticket text.',
  args: { name: 'obj', props: { ticket: { type: { name: 'text' }, docs: 'The ticket text' } } },
  returns: { name: 'obj', props: { queue: { type: { name: 'enum', generic: { V: { name: 'text' } }, options: { values: { billing: 'billing', bug: 'bug' } } } } } },
  instructions: 'Sort this ticket: {{args.ticket}}', fns: [SAMPLE_FN],
};

/** A finished run of it: one fn call that waited for an approval, then its answer. */
export const SAMPLE_TRANSCRIPT: RunTranscript = {
  run: RunId.parse('run_llm1'), fn: SAMPLE_LLM_FN, status: 'done', args: { ticket: 'My card was charged twice' },
  prompt: 'Sort this ticket: My card was charged twice',
  messages: [
    { role: 'user', content: '{"ticket":"My card was charged twice"}' },
    { role: 'assistant', content: 'Let me look.', toolCalls: [{ id: 'call_1', name: 'fs__bash', arguments: '{"command":"grep refund"}' }] },
    { role: 'tool', content: '{"output":"refunds.md"}', toolCallId: 'call_1' },
    { role: 'assistant', content: '{"queue":"billing"}' },
  ],
  calls: [{
    toolCallId: 'call_1', fn: SAMPLE_FN, run: RunId.parse('run_llm2'), status: 'done', args: { command: 'grep refund' }, result: { output: 'refunds.md', code: 0 },
    approval: { id: ApprovalId.parse('apr_1'), status: 'approved', approver: 'act_ada' }, cost: 0,
  }],
  llmCalls: [], answer: { queue: 'billing' }, cost: 0.0042,
};
