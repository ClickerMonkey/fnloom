import { describe, expect, it } from 'vitest';
import { cropBox, cropMarkup, hasPaint, Markup, markupNotes, markupSvg, maskSvg, maskSvgWhite, numberShapes, placeWords, type MarkupShape } from './markup.ts';

const shapes: MarkupShape[] = [
  { id: 'a', kind: 'ellipse', points: [[0.05, 0.05], [0.25, 0.2]], note: 'make this a window' },
  { id: 'b', kind: 'arrow', points: [[0.5, 0.5], [0.9, 0.9]], note: 'move the lamp here' },
  { id: 'c', kind: 'pin', points: [[0.5, 0.1]], note: 'the crack' },
  { id: 'd', kind: 'pen', points: [[0.1, 0.9], [0.2, 0.95]] },
  { id: 'e', kind: 'text', points: [[0.6, 0.3]], text: 'sky' },
];

describe('Markup', () => {
  it('round trips through its schema and refuses marks with the wrong number of points', () => {
    const markup = { width: 800, height: 600, shapes };
    expect(Markup.parse(JSON.parse(JSON.stringify(markup)))).toEqual(markup);
    expect(Markup.safeParse({ width: 10, height: 10, shapes: [{ id: 'x', kind: 'arrow', points: [[0, 0]] }] }).success).toBe(false);
    expect(Markup.safeParse({ width: 10, height: 10, shapes: [{ id: 'x', kind: 'pin', points: [[2, 0]] }] }).success).toBe(false);
  });

  it('numbers pins and noted marks in drawing order, keeping numbers already given', () => {
    const [a, b, c, d] = shapes;
    if (a === undefined || b === undefined || c === undefined || d === undefined) throw new Error('fixture shapes missing');
    const numbered = numberShapes([{ ...a, n: 2 }, b, c, d]);
    expect(numbered.map((s) => s.n)).toEqual([2, 1, 3, undefined]);
  });

  it('writes the numbered notes a model reads, with where each mark is', () => {
    expect(markupNotes({ shapes })).toEqual([
      '1 (the circled area, top left): make this a window',
      '2 (the arrow from middle to bottom right): move the lamp here',
      '3 (the pin, top): the crack',
      'Label (the label "sky", top): sky',
    ]);
    expect(placeWords(0.9, 0.5)).toBe('right');
  });

  it('draws marks as SVG at any size, numbers in circles, no paint or crop unless asked', () => {
    const svg = markupSvg({ shapes: [...shapes, { id: 'p', kind: 'area', points: [[0.5, 0.5]] }, { id: 'k', kind: 'crop', points: [[0, 0], [1, 1]] }] }, 1000, 500);
    expect(svg).toContain('width="1000" height="500"');
    expect(svg).toContain('<ellipse cx="150" cy="62.5"');
    expect(svg).not.toContain('mask=');
    expect(svg).not.toContain('stroke-dasharray');
    expect(svg.match(/<circle/g)?.length).toBe(3);
    const tinted = markupSvg({ shapes: [{ id: 'p', kind: 'area', points: [[0.5, 0.5]] }] }, 100, 100, { tint: true });
    expect(tinted).toContain('mask="url(#painted)"');
  });

  it('makes a mask only from paint, transparent where painted, with erase taking paint back in order', () => {
    expect(maskSvg({ shapes }, 100, 100)).toBeUndefined();
    const painted: MarkupShape[] = [{ id: 'p', kind: 'area', points: [[0.2, 0.2], [0.8, 0.2]], width: 0.1 }, { id: 'e', kind: 'erase', points: [[0.5, 0.2]] }];
    expect(hasPaint({ shapes: painted })).toBe(true);
    const mask = maskSvg({ shapes: painted }, 200, 100) ?? '';
    expect(mask).not.toBe('');
    // paint cuts the keep-mask (black), erase restores it (white), in order
    expect(mask.indexOf('stroke="#000"')).toBeLessThan(mask.indexOf('stroke="#fff"'));
    expect(mask).toContain('stroke-width="20"');
    expect(maskSvgWhite({ shapes: painted }, 200, 100)).toContain('<rect width="200" height="100" fill="#000"/>');
  });

  it('moves marks onto a crop and drops those outside it', () => {
    const markup: Markup = { width: 1000, height: 1000, shapes: [...shapes, { id: 'k', kind: 'crop', points: [[0.5, 0.5], [1, 1]] }] };
    expect(cropBox(markup)).toEqual([0.5, 0.5, 1, 1]);
    const box = cropBox(markup);
    if (box === undefined) throw new Error('expected a crop box');
    const cropped = cropMarkup(markup, box, 500, 500);
    expect(cropped.shapes.map((s) => s.id)).toEqual(['b']);
    expect(cropped.shapes[0]?.points).toEqual([[0, 0], [0.8, 0.8]]);
  });
});
