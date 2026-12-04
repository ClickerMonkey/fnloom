/**
 * `fnloom start`'s banner asks for a model provider only when the hub has none (run 4 of the install test: it asked
 * even when OPENROUTER_API_KEY had set one up).
 */
import { describe, expect, it } from 'vitest';
import { providerHint } from './start.ts';

describe('the start banner', () => {
  it('asks for a model provider only when the hub has none, or could not say', () => {
    expect(providerHint(1)).toBeUndefined();
    expect(providerHint(3)).toBeUndefined();
    expect(providerHint(0)).toContain('Add a model provider');
    expect(providerHint(undefined)).toContain('OPENROUTER_API_KEY');
  });
});
