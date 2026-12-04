import { noFnStats, QualifiedName, SystemName, type FnRecord } from '@fnloom/core';
import { fn, fnDecl, g } from '@fnloom/sdk';
import { describe, expect, it } from 'vitest';
import { KindUnreachable } from '../link/describer.ts';
import { HubKindDescriber, modeOf } from './hub-kinds.ts';

/** A fn record as the catalog keeps it. */
function record(name: string, tags: string[] = []): FnRecord {
  const [system = 'fs', local = name] = name.split('/');
  return {
    name: QualifiedName.parse(name), system: SystemName.parse(system), decl: fnDecl(local, fn({ description: name, args: g.obj({}), returns: g.text(), tags })),
    version: 'v1', origin: 'contract', available: true, paused: false, disabled: false, stats: noFnStats(), updatedAt: 0,
  };
}

const fns = new Map([['fs/read', record('fs/read', ['read'])], ['fs/write', record('fs/write')]]);
const describer = new HubKindDescriber({ fn: (name) => Promise.resolve(fns.get(name)) });
const kind = QualifiedName.parse('hub/llm');
const args = { name: 'obj', props: { path: { type: { name: 'text' } } } };
const payload = (tools: string[], extra: Record<string, unknown> = {}) => ({
  instructions: 'Read {{args.path}}', tools, canLoad: 'none', maxTools: 4, context: [], hooks: [], toolExecution: 'sequential', maxIterations: 8, injected: 'none', args, ...extra,
});

describe('describing a saved llm fn', () => {
  it('gives its signature, its fns as deps, and the mode of the strongest of them', async () => {
    const read = await describer.describe(kind, payload(['fs/read']));
    expect(read.description).toMatchObject({ args, returns: { name: 'text' }, deps: ['fs/read'], effects: { mode: 'read', free: false } });
    const text: unknown = expect.any(String);
    expect(read.description?.examples[0]?.args).toEqual({ path: text });
    const write = await describer.describe(kind, payload(['fs/read', 'fs/write'], { returns: { name: 'num' }, limits: { timeout: 60_000 } }));
    expect(write.description).toMatchObject({ returns: { name: 'num' }, effects: { mode: 'write' }, limits: { timeout: 60_000 } });
  });

  it('refuses args that are not an obj, and fns the hub does not have', async () => {
    const out = await describer.describe(kind, payload(['fs/gone'], { args: { name: 'text' } }));
    expect(out.problems.join(' ')).toMatch(/obj[\s\S]*fs\/gone/);
  });

  it('leaves a system\'s agent (no args in its payload) to its declaration', async () => {
    const { args: _args, ...declared } = payload([]);
    await expect(describer.describe(kind, declared)).rejects.toBeInstanceOf(KindUnreachable);
  });

  it('reads a fn\'s mode from its effects, then its read tag', () => {
    expect(modeOf(record('fs/read', ['read']))).toBe('read');
    expect(modeOf(record('fs/write'))).toBe('write');
  });
});
