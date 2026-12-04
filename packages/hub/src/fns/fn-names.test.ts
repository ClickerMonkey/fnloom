/** Fn names a model gives `hub/fns_search` in any spelling, read back as the fns they may mean. */
import { SystemName } from '@fnloom/core';
import { describe, expect, it } from 'vitest';
import { fnNameCandidates } from './fn-names.ts';

const SYSTEMS = ['hub', 'code', 'fs'].map((name) => SystemName.parse(name));

describe('fnNameCandidates', () => {
  it('keeps a qualified name and reads the tools\' spelling back by the rule', () => {
    expect(fnNameCandidates('hub/make_llm', SYSTEMS)).toEqual(['hub/make_llm']);
    expect(fnNameCandidates('hub__make_llm', SYSTEMS)).toEqual(['hub/make_llm']);
    expect(fnNameCandidates('database__main__expenses', SYSTEMS)).toEqual(['database/main.expenses']);
  });

  it('looks for a bare local name in every system', () => {
    expect(fnNameCandidates('make_llm', SYSTEMS)).toEqual(['hub/make_llm', 'code/make_llm', 'fs/make_llm']);
  });

  it('drops the quotes and marks a model leaves around a name', () => {
    expect(fnNameCandidates('`make_llm`', SYSTEMS)).toEqual(['hub/make_llm', 'code/make_llm', 'fs/make_llm']);
    expect(fnNameCandidates(' "hub/make_llm". ', SYSTEMS)).toEqual(['hub/make_llm']);
  });

  it('gives nothing for what can\'t be a fn\'s name', () => {
    expect(fnNameCandidates('make an llm', SYSTEMS)).toEqual([]);
    expect(fnNameCandidates('', SYSTEMS)).toEqual([]);
    expect(fnNameCandidates('make__', SYSTEMS)).toEqual([]);
  });
});
