/** The hub surface reference's tables: schema summaries, endpoints and their doc comments, the hub's fns, and the real build. */
import { middleware, spec, use } from '@ayepi/core';
import { hubLinkSpec, hubWebSpec, systemLinkSpec, type FnDecl } from '@fnloom/core';
import { g } from '@fnloom/sdk';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildHubSurface } from './surface-doc.ts';
import { briefSchema, declarationDocs, endpointDocs, endpointsOf, endpointTable, field, hubFnTables, schemaNames } from './surface.ts';

const RunId = z.string().brand('RunId');
const names = schemaNames([{ RunId, notASchema: 3 }]);

describe('briefSchema', () => {
  it('names an exported schema, and types an object\'s fields with optional ones marked', () => {
    const body = z.object({ run: RunId, note: z.string().optional(), mode: z.enum(['a', 'b']), tags: z.array(z.string()), nested: z.object({ x: z.number(), y: z.boolean().default(false) }) });
    expect(briefSchema(body, names)).toBe('{ run: RunId, note?: string, mode: \'a\' | \'b\', tags: string[], nested: { x, y? } }');
  });

  it('joins unions, wraps a union in an array, and shortens a long object to its field names', () => {
    expect(briefSchema(z.union([z.object({ a: z.string() }), z.literal(true)]), names)).toBe('{ a: string } | true');
    expect(briefSchema(z.array(z.union([z.string(), z.number()])), names)).toBe('(string | number)[]');
    const wide = z.object(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`field${String(i)}`, z.string()])));
    expect(briefSchema(wide, names)).toMatch(/^\{ field0, field1, .*field39 \}$/);
  });
});

const guard = middleware('guard', {});
const quiet = middleware('quiet', {});
const SOURCE = `
/** The fixture spec. */
export const fixtureSpec = spec({
  endpoints: {
    /** Says hello. */
    hello: { body: Hello, ws: 'hi' },
    plain: { response: X, ws: 'pl' },
  },
});
/** What the hub calls. */
export const otherSpec = spec({
  endpoints: {
    /** Runs it. */
    go: endpoint({ ws: 'go' }),
  },
});
`;

describe('endpoints', () => {
  const fixture = spec({
    endpoints: {
      ...use(quiet).group({ hello: { body: z.object({ run: RunId }), ws: 'hi' } }),
      ...use(quiet, guard).group({ plain: { method: 'GET', response: z.array(RunId), ws: 'pl' } }),
    },
  });

  it('reads ws ids, methods and guards from a spec, leaving the quiet middleware out', () => {
    const views = endpointsOf(fixture.endpoints, new Set(['quiet']));
    expect(views.map((v) => [v.name, v.ws, v.method, v.guards])).toEqual([['hello', 'hi', 'POST', []], ['plain', 'pl', 'GET', ['guard']]]);
  });

  it('finds each endpoint\'s doc comment with the variable it is declared in, and top-level declarations\' docs', () => {
    expect(endpointDocs('fixture.ts', SOURCE)).toEqual([
      { variable: 'fixtureSpec', name: 'hello', ws: 'hi', doc: 'Says hello.' },
      { variable: 'otherSpec', name: 'go', ws: 'go', doc: 'Runs it.' },
    ]);
    expect(declarationDocs('fixture.ts', SOURCE).get('otherSpec')).toBe('What the hub calls.');
  });

  it('tabulates who may call, input, output and what it does, with a fallback for the undocumented', () => {
    const text = endpointTable(endpointsOf(fixture.endpoints, new Set(['quiet'])), {
      names, words: { guard: 'signed in' }, docs: new Map([['hi', 'Says hello.']]), http: true, fallback: (e) => `About ${e.name}.`,
    });
    expect(text).toContain('| `hello` (`hi`) | POST | open | `{ run: RunId }` |  | Says hello. |');
    expect(text).toContain('| `plain` (`pl`) | GET | signed in |  | `RunId[]` | About plain. |');
  });
});

describe('hubFnTables', () => {
  const decl = (name: string, tags: string[], group?: string): FnDecl => ({
    name, description: `Does ${name}.`, kind: 'native', args: { name: 'obj', props: {} }, returns: { name: 'text' }, deps: [], handlers: {}, progress: { type: 'none' },
    operations: { cancel: true, pause: false, undo: false, background: false }, display: 'card', limits: {}, visibility: 'both', tags, ...(group === undefined ? {} : { group }),
  });

  it('lists each group in order with who may run each fn and whether it asks', () => {
    const fns = [decl('peek', ['read'], 'look'), decl('change', ['admin'], 'look'), decl('stray', [])];
    const text = hubFnTables(fns, [{ name: 'look', title: 'Looking', description: 'Look at things.' }], () => g.obj({ id: g.text() }));
    expect(text.indexOf('### Looking (`look`, 2)')).toBeLessThan(text.indexOf('### general (`general`, 1)'));
    expect(text).toContain('| `hub/peek` | Does peek. | anyone who sees it | no (`read`) | the model and people |');
    expect(text).toContain('| `hub/change` | Does change. | admins | yes, unless a policy allows |');
  });
});

describe('buildHubSurface', () => {
  it('lists every endpoint of both link directions and of the web API', async () => {
    const text = await buildHubSurface();
    for (const [name, endpoint] of [...Object.entries(hubLinkSpec.endpoints), ...Object.entries(systemLinkSpec.endpoints), ...Object.entries(hubWebSpec.endpoints)]) {
      const ws = field(endpoint.cfg, 'ws');
      expect(text).toContain(typeof ws !== 'string' || ws === name ? `| \`${name}\` |` : `| \`${name}\` (\`${ws}\`) |`);
    }
    expect(text).toContain('| `hub/fns_search` |');
    expect(text).not.toContain('<!--');
  });
});
