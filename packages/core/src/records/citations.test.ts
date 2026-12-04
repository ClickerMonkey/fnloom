/**
 * Citations' text and paths (`citations.ts`): markers become `[n]` chips by the message's citations (one with no
 * citation is left out), a JSON path is read in dots, brackets and quotes (a step it can't read gives nothing), and a
 * value is found at a path, into lists by index and into JSON held as text, nothing when a step isn't there.
 */
import { describe, expect, it } from 'vitest';
import { citeMarker, citeMarkersAsText, pathSteps, valueAt } from './citations.ts';

describe('citations', () => {
  it('draws markers as their numbers, and drops one no citation has', () => {
    const text = `Lisbon${citeMarker(1)} is warm${citeMarker(2)}.`;
    expect(citeMarkersAsText(text, [{ index: 1, number: 3 }])).toBe('Lisbon[3] is warm.');
    expect(citeMarkersAsText(text)).toBe('Lisbon is warm.');
  });

  it('reads a path\'s steps in dots, brackets and quotes, and refuses one it can\'t read', () => {
    expect(pathSteps('$')).toEqual([]);
    expect(pathSteps("items['a.b'].x")).toEqual(['items', 'a.b', 'x']);
    expect(pathSteps('rows[ 2 ]..name')).toEqual(['rows', '2', 'name']);
    expect(pathSteps('rows[x]')).toBeUndefined();
  });

  it('finds the value at a path, into lists and JSON text, and nothing where a step isn\'t there', () => {
    const value = { results: [{ title: 'Lisbon', body: '{"temp":21,"tags":["sun"]}' }], empty: null };
    expect(valueAt(value, 'results.0.body.temp')).toEqual({ value: 21 });
    expect(valueAt(value, 'results[0].body.tags[0]')).toEqual({ value: 'sun' });
    expect(valueAt(value, '')).toEqual({ value });
    expect(valueAt(value, 'results.first')).toBeUndefined();
    expect(valueAt(value, 'results.4')).toBeUndefined();
    expect(valueAt(value, 'results.0.missing')).toBeUndefined();
    expect(valueAt(value, 'results.0.title.length')).toBeUndefined();
    expect(valueAt(value, 'empty.x')).toBeUndefined();
    expect(valueAt(value, 'results[x]')).toBeUndefined();
    // a key from the prototype is not the value's own
    expect(valueAt(value, 'toString')).toBeUndefined();
  });
});
