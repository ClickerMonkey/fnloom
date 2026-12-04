/**
 * The MCP server config (moved here from core): an instance's config reads into gin (the add form and the hub check
 * it through gin), and the names it gives what a server mirrors.
 */
import { InstanceName } from '@fnloom/core';
import { ginOf, parseValue } from '@fnloom/sdk';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { McpServerConfig, mcpRootOf, mcpToolFnName } from './servers.ts';

describe('an MCP server config read into gin', () => {
  const cases: ReadonlyArray<{ name: string; schema: z.ZodType; value: unknown; bad: unknown }> = [
    {
      name: 'an MCP server over stdio with env secrets',
      schema: McpServerConfig,
      value: { label: 'Files', transport: { type: 'stdio', command: 'npx', args: ['-y', 'server'], env: { API_KEY: 'k' } } },
      bad: { label: 'Files', transport: { type: 'pipe' } },
    },
    {
      name: 'an MCP server over HTTP with per-person OAuth',
      schema: McpServerConfig,
      value: { label: 'Linear', transport: { type: 'http', url: 'https://mcp.linear.app/mcp' }, auth: { kind: 'oauth', per: 'person', scopes: ['read'] }, approval: 'always' },
      bad: { label: 'Linear', transport: { type: 'sse', url: 'https://x.test/sse' }, auth: { kind: 'oauth', per: 'everyone' } },
    },
  ];

  it.each(cases)('$name: gin takes what zod takes, and zod reads the gin value', ({ schema, value, bad }) => {
    const type = ginOf(schema);
    expect(schema.parse(parseValue(type, value))).toEqual(schema.parse(value));
    expect(() => parseValue(type, bad)).toThrow();
  });
});

describe('the names of what a server mirrors', () => {
  it('names tools after the instance, folding what a fn name cannot hold, and roots resources under it', () => {
    const linear = InstanceName.parse('linear-app');
    expect(mcpToolFnName(linear, 'create issue')).toBe('linear_app_create_issue');
    expect(mcpToolFnName(linear, '__odd..name__')).toBe('linear_app_odd.x.name');
    expect(mcpRootOf(linear)).toBe('mcp://linear-app/');
  });
});
