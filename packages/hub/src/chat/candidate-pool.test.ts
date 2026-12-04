import { describe, expect, it } from 'vitest';
import { candidatePool } from './suggestions.ts';

const ranked = [0.6, 0.4, 0.25, 0.18, 0.15, 0.1, 0.05].map((score, i) => ({ name: `c${i}`, score }));

describe('candidatePool (the floor is never the only gate in front of a model)', () => {
  it('tops the candidates over the floor up to the minimum with the best below it', () => {
    expect(candidatePool(ranked, 0.2, 20, 5).map((c) => c.score)).toEqual([0.6, 0.4, 0.25, 0.18, 0.15]);
  });

  it('keeps every candidate over the floor when there are already enough, up to the pool\'s max', () => {
    expect(candidatePool(ranked, 0.1, 20, 2).map((c) => c.score)).toEqual([0.6, 0.4, 0.25, 0.18, 0.15, 0.1]);
    expect(candidatePool(ranked, 0.1, 3, 10).map((c) => c.score)).toEqual([0.6, 0.4, 0.25]);
  });

  it('is capped by how many there are, and by the max; 0 leaves the floor alone deciding', () => {
    expect(candidatePool(ranked, 0.9, 20, 10)).toHaveLength(ranked.length);
    expect(candidatePool(ranked, 0.9, 4, 10)).toHaveLength(4);
    expect(candidatePool(ranked, 0.9, 20, 0)).toEqual([]);
  });
});
