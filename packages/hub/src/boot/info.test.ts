/** The hub's version and release day, from its package.json (release packing writes the day; a checkout has none). */
import { describe, expect, it } from 'vitest';
import { HUB_INFO, hubInfoOf } from './info.ts';

describe('the hub\'s version and release day', () => {
  it('reads the day release packing wrote, and leaves out one that isn\'t a day', () => {
    expect(hubInfoOf({ version: '0.9.1', released: '2027-01-15' })).toEqual({ version: '0.9.1', released: '2027-01-15' });
    expect(hubInfoOf({ version: '0.9.1', released: 'soon' })).toEqual({ version: '0.9.1' });
    expect(hubInfoOf({ version: '0.0.0' })).toEqual({ version: '0.0.0' });
    // a checkout carries no day
    expect(HUB_INFO.released).toBeUndefined();
  });
});
