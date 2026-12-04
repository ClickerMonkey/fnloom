import { describe, expect, it } from 'vitest';
import { fnPattern, matchesFnPattern, SubagentArgs, subagentAllows, subagentModelChoice, subagentRefusal } from './subagent.ts';

describe('fn patterns', () => {
  it('reads a model-spelled name or pattern back as the hub spells it', () => {
    expect(fnPattern('fs__read')).toBe('fs/read');
    expect(fnPattern('database__main__tasks_create')).toBe('database/main.tasks_create');
    expect(fnPattern('fs__*')).toBe('fs/*');
    expect(fnPattern('fs/read')).toBe('fs/read');
    expect(fnPattern(' * ')).toBe('*');
  });

  it('matches a name exactly, or by a pattern whose * stands for anything', () => {
    expect(matchesFnPattern('fs/read', 'fs/read')).toBe(true);
    expect(matchesFnPattern('fs/read', 'fs__read')).toBe(true);
    expect(matchesFnPattern('fs/readme', 'fs/read')).toBe(false);
    expect(matchesFnPattern('fs/read', 'fs/*')).toBe(true);
    expect(matchesFnPattern('fsx/read', 'fs/*')).toBe(false);
    expect(matchesFnPattern('database/main.tasks_create', 'database__main__*')).toBe(true);
    expect(matchesFnPattern('database/other.tasks', 'database/main.*')).toBe(false);
    expect(matchesFnPattern('web/fetch', '*')).toBe(true);
    // a pattern's other characters are literal, never a regular expression
    expect(matchesFnPattern('fsxread', 'fs.read')).toBe(false);
  });
});

describe('what a subagent may use', () => {
  it('allows anything outside a subagent, and to one only what every list matches', () => {
    expect(subagentAllows(undefined, 'fs/write')).toBe(true);
    const scope = { depthLeft: 0, fns: [['fs/*', 'web/fetch'], ['fs/read']] };
    expect(subagentAllows(scope, 'fs/read')).toBe(true);
    // the caller allowed fs/*, the subagent was given only fs/read: never more than either
    expect(subagentAllows(scope, 'fs/write')).toBe(false);
    expect(subagentAllows(scope, 'web/fetch')).toBe(false);
  });

  it('always allows finding and loading fns, and hub/subagent only while it may hand work on', () => {
    const none = { depthLeft: 0, fns: [['fs/read']] };
    expect(subagentAllows(none, 'hub/fns_search')).toBe(true);
    expect(subagentAllows(none, 'hub/fns_load')).toBe(true);
    expect(subagentAllows(none, 'hub/subagent')).toBe(false);
    expect(subagentAllows({ depthLeft: 1 }, 'hub/subagent')).toBe(true);
    expect(subagentAllows({ depthLeft: 0 }, 'fs/write')).toBe(true);
  });

  it('says why in words the model reads', () => {
    expect(subagentRefusal({ depthLeft: 0, fns: [['fs/read', 'fs/list']] }, 'fs/write')).toBe('this subagent may use only fs/read, fs/list');
    expect(subagentRefusal({ depthLeft: 0, fns: [['fs/*'], ['fs/read']] }, 'web/fetch')).toContain('within what its callers were given');
    expect(subagentRefusal({ depthLeft: 0 }, 'hub/subagent')).toBe('this subagent may not start subagents of its own');
  });
});

describe('its args and model', () => {
  it('takes a command, limits and fns, and refuses an empty command', () => {
    expect(SubagentArgs.parse({ command: ' Look it up. ', limits: { maxSpend: 0.05, depth: 1 }, fns: ['fs__*'] })).toEqual({ command: 'Look it up.', limits: { maxSpend: 0.05, depth: 1 }, fns: ['fs__*'] });
    expect(SubagentArgs.safeParse({ command: '  ' }).success).toBe(false);
    expect(SubagentArgs.safeParse({ command: 'x', limits: { timeout: 10 } }).success).toBe(false);
    expect(SubagentArgs.safeParse({ command: 'x', limits: { depth: 9 } }).success).toBe(false);
  });

  it('reads a model limit as a category the hub has, else a model id', () => {
    expect(subagentModelChoice('fast', new Set(['fast']))).toEqual({ category: 'fast' });
    expect(subagentModelChoice('gpt-6-luna', new Set(['fast']))).toEqual({ model: 'gpt-6-luna' });
  });
});
