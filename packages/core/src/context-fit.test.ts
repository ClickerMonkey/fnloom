import { describe, expect, it } from 'vitest';
import { contextFit, joinThinPieces, realContent } from './context-fit.ts';

describe('contextFit', () => {
  it('takes a short whole fact with a title and a source', () => {
    expect(contextFit({ title: 'Tea', content: 'Alan drinks green tea, never coffee.', source: 'person' })).toEqual({ fits: true, content: 36 });
  });

  it('refuses a title with nothing under it, saying what to write', () => {
    const fit = contextFit({ title: 'Pay schedule', content: '### Pay schedule\n\n', source: 'file:///handbook.md' });
    expect(fit.fits).toBe(false);
    if (fit.fits) return;
    expect(fit.problems).toEqual(['title-only']);
    expect(fit.reason).toContain('only a title or heading');
  });

  it('does not count a breadcrumb, headings or rules as content', () => {
    const text = 'Handbook > Getting paid > Pay schedule\n\n## Pay schedule\n\n---\n';
    expect(realContent({ content: text, path: ['Getting paid', 'Pay schedule'], title: 'Pay schedule' })).toBe(0);
    expect(realContent({ content: `${text}Paid every other Friday.`, path: ['Getting paid', 'Pay schedule'], title: 'Pay schedule' })).toBe(24);
  });

  it('refuses scraps below the minimum, and items with no title or source', () => {
    const small = contextFit({ title: 'Note', content: 'ok', source: 'x' }, { minChars: 12 });
    expect(small.fits ? [] : small.problems).toEqual(['too-small']);
    const bare = contextFit({ content: 'A whole sentence of content here.' });
    expect(bare.fits ? [] : bare.problems).toEqual(['no-title', 'no-source']);
    // a title made from the text (a memory's first words) counts as a title, and the text is still content
    expect(contextFit({ autoTitle: 'Grace is nine', content: 'Grace is nine', source: 'p' }).fits).toBe(true);
    expect(contextFit({ title: 'Grace is nine', content: 'Grace is nine', source: 'p' }).fits).toBe(true);
  });
});

describe('joinThinPieces', () => {
  const join = (kept: string, thin: string, after: boolean): string => (after ? `${kept}+${thin}` : `${thin}+${kept}`);
  const fits = (piece: string): boolean => piece.length > 2;

  it('joins a thin piece to the one before it, and leading thin ones to the first that fits', () => {
    expect(joinThinPieces(['a', 'bbbb', 'c', 'dddd'], fits, join)).toEqual(['a+bbbb+c', 'dddd']);
    expect(joinThinPieces(['a', 'b', 'cccc'], fits, join)).toEqual(['a+b+cccc']);
  });

  it('joins everything into one when nothing fits', () => {
    expect(joinThinPieces(['a', 'b', 'c'], fits, join)).toEqual(['a+b+c']);
    expect(joinThinPieces([], fits, join)).toEqual([]);
  });
});
