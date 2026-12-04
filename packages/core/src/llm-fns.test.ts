import { describe, expect, it } from 'vitest';
import { declaredArgs, llmFnNameProblem, LlmFnSpec, promptProblems, promptTokens } from './llm-fns.ts';

const args = { name: 'obj', props: { message: { type: { name: 'text' } }, tone: { type: { name: 'text' } } } };

describe('a saved llm fn\'s prompt', () => {
  it('finds the data paths its placeholders read, past helpers and the hub\'s own inputs', () => {
    expect(promptTokens('Hi {{args.message}} {{#if args.tone}}in {{{args.tone}}}{{/if}} within {{maxIterations}} steps').map((t) => t.path)).toEqual(['args.message', 'args.tone', 'args.tone']);
    expect(promptTokens('{{#each args.items}}{{this}} {{@index}}{{../args.x}}{{this.name}}{{/each}}').map((t) => t.path)).toEqual(['args.items']);
    expect(promptTokens('{{! a note }} {{!-- more --}} {{lookup args "a" 2 key=1}}').map((t) => t.path)).toEqual(['args']);
  });

  it('takes the whole args as reading every arg', () => {
    expect(promptProblems('All of it: {{args}}', args)).toEqual({ problems: [], warnings: [] });
    expect(promptProblems('{{tone}}', { name: 'obj', props: {} }).problems[0]).toContain('not an arg');
  });

  it('refuses a placeholder that is not a declared arg, and only warns about an arg it never reads', () => {
    const tone: unknown = expect.stringContaining('"tone"');
    expect(promptProblems('Sort {{args.message}}', args)).toEqual({ problems: [], warnings: [tone] });
    const bad = promptProblems('Sort {{args.mesage}} for {{message}} and {{who}}', args);
    expect(bad.problems).toHaveLength(3);
    expect(bad.problems[0]).toContain('args.mesage, which is not declared');
    expect(bad.problems[1]).toContain('write {{args.message}}');
    expect(bad.problems[2]).toContain('not an arg');
  });

  it('lists an obj\'s args, and none for anything else', () => {
    expect(declaredArgs(args)).toEqual(['message', 'tone']);
    expect(declaredArgs({ name: 'text' })).toEqual([]);
  });
});

describe('a saved llm fn\'s name', () => {
  it('may not start with what the hub keeps, nor be anything but a snake_case name', () => {
    expect(llmFnNameProblem('triage_ticket')).toBeUndefined();
    expect(llmFnNameProblem('chat_helper')).toContain('"chat"');
    expect(llmFnNameProblem('llm_x')).toContain('"llm_"');
    expect(llmFnNameProblem('a.b')).toContain('not a fn name');
  });

  it('fills a spec\'s fns with none by default', () => {
    expect(LlmFnSpec.parse({ name: 'x', description: 'd', args, instructions: 'i' }).fns).toEqual([]);
  });
});
