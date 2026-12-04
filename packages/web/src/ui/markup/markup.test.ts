/**
 * The markup component (images plan § 5, § 13): each mark made from a press and a drag, picking the mark under a point,
 * moving, resizing and deleting marks, undo and redo, one finger drawing and two panning and zooming, notes and labels,
 * and the shapes it gives out (fractions of the picture, core's `Markup`).
 */
import { Markup, type MarkupShape } from '@fnloom/core';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { addMark, growMark, keepsMark, markAt, MarkHistory, markupOf, moveMark, pointIn, resizeMark, restyle, startMark, withText } from './edit.ts';
import UiImageMarkup from './UiImageMarkup.vue';

const STYLE = { color: '#e11d48', scale: 1 };

describe('making marks', () => {
  it('draws each kind from a press and a drag: freehand gains points, two-point marks move their end, a tap places one', () => {
    let pen = startMark('pen', [0.1, 0.1], STYLE, []);
    pen = growMark(pen, [0.1005, 0.1]);
    pen = growMark(pen, [0.3, 0.3]);
    expect(pen.points).toEqual([[0.1, 0.1], [0.3, 0.3]]);
    let box = startMark('box', [0.2, 0.2], STYLE, []);
    expect(box.points).toEqual([[0.2, 0.2], [0.2, 0.2]]);
    expect(keepsMark(box)).toBe(false);
    box = growMark(box, [0.6, 0.5]);
    expect(box.points).toEqual([[0.2, 0.2], [0.6, 0.5]]);
    expect(keepsMark(box)).toBe(true);
    expect(startMark('pin', [0.5, 0.5], STYLE, []).points).toEqual([[0.5, 0.5]]);
    expect(startMark('text', [0.5, 0.5], STYLE, []).text).toBe('');
    // a picked color and width are kept only where they differ from the kind's own
    expect(startMark('arrow', [0, 0], { color: '#2563eb', scale: 2.2 }, [])).toMatchObject({ color: '#2563eb', width: 0.0132 });
    expect(startMark('area', [0, 0], { color: '#2563eb', scale: 1 }, [])).not.toHaveProperty('color');
    for (const kind of ['pen', 'arrow', 'box', 'ellipse', 'text', 'pin', 'area', 'erase', 'crop'] as const) {
      const mark = growMark(startMark(kind, [0.1, 0.1], STYLE, []), [0.4, 0.4]);
      expect(Markup.safeParse({ width: 10, height: 10, shapes: [{ ...mark, text: kind === 'text' ? 'hi' : mark.text }] }).success).toBe(true);
    }
  });

  it('keeps one crop: a new crop replaces the last', () => {
    const firstPoints: MarkupShape['points'] = [[0, 0], [0.5, 0.5]];
    const secondPoints: MarkupShape['points'] = [[0.2, 0.2], [0.8, 0.8]];
    const first = { ...startMark('crop', [0, 0], STYLE, []), points: firstPoints };
    const second = { ...first, id: 'c2', points: secondPoints };
    expect(addMark(addMark([], first), second).map((s) => s.id)).toEqual(['c2']);
  });

  it('reads a pointer as a fraction of the picture, clamped and rounded', () => {
    expect(pointIn({ left: 10, top: 20, width: 200, height: 100 }, 60, 45)).toEqual([0.25, 0.25]);
    expect(pointIn({ left: 0, top: 0, width: 300, height: 300 }, 400, -5)).toEqual([1, 0]);
    expect(pointIn({ left: 0, top: 0, width: 300, height: 300 }, 100, 100)).toEqual([0.3333, 0.3333]);
  });
});

describe('picking, moving and changing marks', () => {
  const shapes: MarkupShape[] = [
    { id: 'line', kind: 'pen', points: [[0.1, 0.5], [0.9, 0.5]] },
    { id: 'box', kind: 'box', points: [[0.2, 0.2], [0.4, 0.4]] },
    { id: 'pin', kind: 'pin', points: [[0.8, 0.2]] },
    { id: 'ring', kind: 'ellipse', points: [[0.6, 0.6], [0.8, 0.9]] },
  ];
  /** The fixture mark at `index`. */
  const shape = (index: number): MarkupShape => {
    const found = shapes[index];
    if (found === undefined) { throw new Error(`no fixture mark ${String(index)}`); }
    return found;
  };
  it('finds the topmost mark near a point, and nothing far from every mark', () => {
    expect(markAt(shapes, [0.5, 0.51], 1000, 1000, 12)?.id).toBe('line');
    expect(markAt(shapes, [0.2, 0.3], 1000, 1000, 12)?.id).toBe('box');
    expect(markAt(shapes, [0.3, 0.3], 1000, 1000, 12)).toBeUndefined();
    expect(markAt(shapes, [0.805, 0.205], 1000, 1000, 2)?.id).toBe('pin');
    expect(markAt(shapes, [0.7, 0.6], 1000, 1000, 12)?.id).toBe('ring');
    expect(markAt(shapes, [0.7, 0.75], 1000, 1000, 12)).toBeUndefined();
  });

  it('moves a mark whole inside the picture, resizes a two-point mark by a handle, and sets notes, labels and style', () => {
    const box = shape(1);
    expect(moveMark(box, 0.1, 0.1).points).toEqual([[0.3, 0.3], [0.5, 0.5]]);
    expect(moveMark(box, 0.9, -0.5).points).toEqual([[0.8, 0], [1, 0.2]]);
    expect(resizeMark(box, 1, [0.7, 0.6]).points).toEqual([[0.2, 0.2], [0.7, 0.6]]);
    expect(resizeMark(shape(2), 0, [0, 0])).toBe(shape(2));
    expect(withText(box, 'note', 'make this a window').note).toBe('make this a window');
    expect(withText({ ...box, note: 'x' }, 'note', '  ')).not.toHaveProperty('note');
    expect(restyle(box, { color: '#16a34a', scale: 0.5 })).toMatchObject({ color: '#16a34a', width: 0.003 });
    expect(restyle({ ...box, color: '#16a34a' }, { color: '#e11d48', scale: 1 })).not.toHaveProperty('color');
  });

  it('undoes and redoes changes, a new change dropping the redo, and amends a run of typing into one change', () => {
    const history = new MarkHistory([]);
    const a = [shape(0)];
    const b = [shape(0), shape(1)];
    history.push(a);
    history.push(b);
    expect(history.undo()).toBe(a);
    expect(history.canRedo).toBe(true);
    expect(history.redo()).toBe(b);
    history.undo();
    history.push([shape(2)]);
    expect(history.canRedo).toBe(false);
    const typed = [{ ...shape(2), note: 'h' }];
    history.push(typed);
    history.amend([{ ...shape(2), note: 'hello' }]);
    expect(history.undo()).toEqual([shapes[2]]);
  });

  it('gives out the markup with the picture size and its id and name kept, leaving out empty labels', () => {
    const empty: MarkupShape = { id: 't', kind: 'text', points: [[0.5, 0.5]], text: ' ' };
    expect(markupOf({ id: 'layer1', name: 'Notes' }, 800.4, 600, [shape(0), empty])).toEqual({ id: 'layer1', name: 'Notes', width: 800, height: 600, shapes: [shapes[0]] });
  });
});

// ─── The component ────────────────────────────────────────────────────────────

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

/** Whether an emitted value is a whole markup. */
function isMarkup(value: unknown): value is Markup {
  return Markup.safeParse(value).success;
}

/** Mount the component over a 1000×500 picture drawn 200×100 at the page's top left. */
async function markup(props: Record<string, unknown> = {}) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    return this instanceof HTMLImageElement ? new DOMRect(0, 0, 200, 100) : new DOMRect(0, 0, 400, 300);
  });
  const wrapper = mount(UiImageMarkup, { props: { src: 'data:image/png;base64,QUJD', mode: 'show', width: 1000, height: 500, ...props }, attachTo: document.body });
  await nextTick();
  const stage = wrapper.get('.stage');
  const pointer = async (type: string, x: number, y: number, id = 1, pointerType = 'mouse'): Promise<void> => {
    await stage.trigger(type, { pointerId: id, clientX: x, clientY: y, button: 0, pointerType });
  };
  const drag = async (from: [number, number], to: [number, number], id = 1): Promise<void> => {
    await pointer('pointerdown', from[0], from[1], id);
    await pointer('pointermove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, id);
    await pointer('pointermove', to[0], to[1], id);
    await pointer('pointerup', to[0], to[1], id);
  };
  const tool = async (name: string): Promise<void> => { await wrapper.get(`[data-tool="${name}"]`).trigger('click'); };
  const last = (): Markup | undefined => {
    const emitted = wrapper.emitted('update:markup')?.at(-1)?.[0];
    return isMarkup(emitted) ? emitted : undefined;
  };
  return { wrapper, pointer, drag, tool, last };
}

describe('the markup component', () => {
  it('offers the picked marks (no highlighter), every kind by default, and only the marks asked for', async () => {
    const { wrapper } = await markup();
    expect(wrapper.findAll('[data-tool]').map((b) => b.attributes('data-tool'))).toEqual(['select', 'pen', 'arrow', 'box', 'ellipse', 'text', 'pin', 'area', 'erase', 'crop']);
    const few = await markup({ marks: ['pen', 'box'] });
    expect(few.wrapper.findAll('[data-tool]').map((b) => b.attributes('data-tool'))).toEqual(['select', 'pen', 'box']);
  });

  it('draws a pen line, a box, an arrow, a circle and a crop with the mouse, drawn with core\'s markupSvg, as fractions of the picture', async () => {
    const { wrapper, drag, tool, last } = await markup();
    await drag([20, 10], [100, 50]);
    expect(last()?.shapes[0]).toMatchObject({ kind: 'pen', points: [[0.1, 0.1], [0.3, 0.3], [0.5, 0.5]] });
    await tool('box');
    await drag([20, 20], [60, 60]);
    await tool('arrow');
    await drag([100, 10], [150, 80]);
    await tool('ellipse');
    await drag([120, 20], [180, 60]);
    await tool('crop');
    await drag([10, 10], [190, 90]);
    expect(last()?.shapes.map((s) => [s.kind, s.points])).toEqual([
      ['pen', [[0.1, 0.1], [0.3, 0.3], [0.5, 0.5]]], ['box', [[0.1, 0.2], [0.3, 0.6]]], ['arrow', [[0.5, 0.1], [0.75, 0.8]]], ['ellipse', [[0.6, 0.2], [0.9, 0.6]]], ['crop', [[0.05, 0.1], [0.95, 0.9]]],
    ]);
    expect(last()).toMatchObject({ width: 1000, height: 500 });
    const svg = wrapper.get('.marks svg');
    expect(svg.attributes('viewBox')).toBe('0 0 1000 500');
    expect(svg.findAll('path').length).toBeGreaterThan(0);
    expect(svg.find('rect[stroke-dasharray]').exists()).toBe(true);
    expect(svg.find('ellipse').exists()).toBe(true);
    // a tap with a two-point tool draws nothing
    await tool('box');
    await drag([30, 30], [30, 30]);
    expect(last()?.shapes).toHaveLength(5);
  });

  it('places a pin and a text label with a tap, numbers the pin, and takes their note and words', async () => {
    const { wrapper, pointer, tool, last } = await markup();
    await tool('pin');
    await pointer('pointerdown', 100, 50);
    await pointer('pointerup', 100, 50);
    await wrapper.get('[data-testid=markup-note]').setValue('the lamp goes here');
    expect(last()?.shapes[0]).toMatchObject({ kind: 'pin', points: [[0.5, 0.5]], note: 'the lamp goes here' });
    expect(wrapper.get('[data-testid=markup-notes]').text()).toContain('the lamp goes here');
    expect(wrapper.get('.marks svg').text()).toContain('1');
    await tool('text');
    await pointer('pointerdown', 20, 80);
    await pointer('pointerup', 20, 80);
    await wrapper.get('[data-testid=markup-text]').setValue('too dark');
    expect(last()?.shapes[1]).toMatchObject({ kind: 'text', text: 'too dark' });
    // typing a note is one change to undo, not one per letter
    await wrapper.get('[data-testid=markup-undo]').trigger('click');
    expect(last()?.shapes).toHaveLength(1);
  });

  it('paints and erases the change area as a tinted overlay', async () => {
    const { wrapper, drag, tool, last } = await markup();
    await tool('area');
    await drag([20, 20], [100, 20]);
    await tool('erase');
    await drag([60, 20], [70, 20]);
    expect(last()?.shapes.map((s) => s.kind)).toEqual(['area', 'erase']);
    expect(wrapper.get('.marks svg').find('mask').exists()).toBe(true);
    // its ids are its own, so two overlays on a page don't share a mask
    expect(wrapper.get('.marks svg mask').attributes('id')).toMatch(/^painted-mk/);
  });

  it('picks a mark to move it, resizes it by a handle, recolors and deletes it', async () => {
    const { wrapper, drag, pointer, tool, last } = await markup();
    await tool('box');
    await drag([20, 20], [60, 60]);
    await tool('select');
    // press on the box's edge and drag it right
    await drag([20, 40], [40, 40]);
    expect(last()?.shapes[0]?.points).toEqual([[0.2, 0.2], [0.4, 0.6]]);
    expect(wrapper.find('[data-testid=markup-panel]').exists()).toBe(true);
    const handles = wrapper.findAll('.handle');
    expect(handles).toHaveLength(2);
    const handle = handles[1];
    if (handle === undefined) { throw new Error('no second handle'); }
    await handle.trigger('pointerdown', { pointerId: 3, clientX: 80, clientY: 60, button: 0, pointerType: 'mouse' });
    await pointer('pointermove', 100, 80, 3);
    await pointer('pointerup', 100, 80, 3);
    expect(last()?.shapes[0]?.points).toEqual([[0.2, 0.2], [0.5, 0.8]]);
    await wrapper.get('[data-color="#16a34a"]').trigger('click');
    expect(last()?.shapes[0]?.color).toBe('#16a34a');
    await wrapper.get('[data-testid=markup-delete]').trigger('click');
    expect(last()?.shapes).toEqual([]);
    await wrapper.get('[data-testid=markup-undo]').trigger('click');
    expect(last()?.shapes).toHaveLength(1);
    await wrapper.get('[data-testid=markup-redo]').trigger('click');
    expect(last()?.shapes).toEqual([]);
  });

  it('deletes the picked mark with the Delete key, and undoes with Ctrl+Z', async () => {
    const { wrapper, drag, tool, last } = await markup();
    await tool('box');
    await drag([20, 20], [60, 60]);
    await tool('select');
    await drag([20, 40], [20, 40]);
    await wrapper.get('.ui-markup').trigger('keydown', { key: 'Delete' });
    expect(last()?.shapes).toEqual([]);
    await wrapper.get('.ui-markup').trigger('keydown', { key: 'z', ctrlKey: true });
    expect(last()?.shapes).toHaveLength(1);
  });

  it('draws with one finger, and pans and zooms with two without drawing', async () => {
    const { wrapper, pointer, last } = await markup();
    await pointer('pointerdown', 20, 20, 1, 'touch');
    await pointer('pointermove', 60, 60, 1, 'touch');
    await pointer('pointerup', 60, 60, 1, 'touch');
    expect(last()?.shapes).toHaveLength(1);
    await pointer('pointerdown', 100, 100, 2, 'touch');
    await pointer('pointerdown', 200, 100, 3, 'touch');
    await pointer('pointermove', 50, 100, 2, 'touch');
    await pointer('pointermove', 250, 100, 3, 'touch');
    await pointer('pointerup', 50, 100, 2, 'touch');
    await pointer('pointerup', 250, 100, 3, 'touch');
    expect(last()?.shapes).toHaveLength(1);
    expect(wrapper.get('.zoom .level').text()).toBe('200%');
  });

  it('gives its marks on Done and says Cancel; in look mode it only shows saved marks and their notes', async () => {
    const { wrapper, drag } = await markup();
    await drag([20, 10], [100, 50]);
    await wrapper.get('[data-testid=markup-done]').trigger('click');
    const done = wrapper.emitted('done')?.[0]?.[0];
    expect(isMarkup(done) ? done.shapes : undefined).toHaveLength(1);
    await wrapper.get('[data-testid=markup-cancel]').trigger('click');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    const saved: Markup = { width: 1000, height: 500, shapes: [{ id: 'p', kind: 'pin', points: [[0.5, 0.5]], note: 'here' }] };
    const look = await markup({ mode: 'look', markup: saved });
    expect(look.wrapper.find('[data-testid=markup-tools]').exists()).toBe(false);
    expect(look.wrapper.find('[data-testid=markup-done]').exists()).toBe(false);
    expect(look.wrapper.get('[data-testid=markup-notes]').text()).toContain('here');
    await look.drag([20, 20], [80, 80]);
    expect(look.wrapper.emitted('update:markup')).toBeUndefined();
  });

  it('shows the edit slot in edit mode, and leaves Done and Cancel to the page when asked', async () => {
    const wrapper = mount(UiImageMarkup, { props: { src: 'x.png', mode: 'edit', width: 10, height: 10, buttons: false }, slots: { edit: '<p class="prompt">Prompt here</p>' } });
    await flushPromises();
    expect(wrapper.find('.prompt').exists()).toBe(true);
    expect(wrapper.find('[data-testid=markup-done]').exists()).toBe(false);
  });
});
