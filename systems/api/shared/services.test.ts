/** An API service (moved here from core) reads into gin, as the authoring agent's `services` page and the add form take it. */
import { ginOf, parseValue } from '@fnloom/sdk';
import { describe, expect, it } from 'vitest';
import { ApiService } from './services.ts';

describe('an API service read into gin', () => {
  it('takes what zod takes, and zod reads the gin value', () => {
    const value = { name: 'weather', label: 'Weather', baseUrl: 'https://api.weather.test/v1', auth: { kind: 'headers', per: 'shared', names: ['X-Key'] }, headers: { Accept: 'application/json' } };
    const type = ginOf(ApiService);
    expect(ApiService.parse(parseValue(type, value))).toEqual(ApiService.parse(value));
    expect(() => parseValue(type, { name: 'weather', label: '', baseUrl: 'https://api.weather.test/v1' })).toThrow();
  });
});
