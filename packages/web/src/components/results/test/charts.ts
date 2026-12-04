/**
 * Stand-in charts for the result view's tests: every real chart is the widgets system's (contributed to `hub/visuals`
 * and drawn by its client bundle), so these play a connected system's contributions: a part-of-a-whole and a bars
 * chart with a few styles each, drawn as a plain element that offers an image export like a chart (`VISUAL_IMAGE`).
 */
import { VisualShape } from '@fnloom/core';
import { VISUAL_IMAGE } from '@fnloom/sdk';
import { defineComponent, h, inject, markRaw, onBeforeUnmount } from 'vue';
import { OWN_HOST, OWN_VISUALS, type ResultsHost } from '../builtin.ts';
import { rankedVisuals, type Visual } from '../visuals.ts';

/** A chart's stand-in: a box naming its style, which hands the result view an image export while drawn. */
const StandIn = markRaw(defineComponent({
  name: 'StandInChart',
  inheritAttrs: false,
  props: { style: { type: String, required: true } },
  setup(props) {
    const slot = inject(VISUAL_IMAGE, undefined);
    slot?.set((kind) => `data:image/${kind};base64,`);
    onBeforeUnmount(() => { slot?.set(undefined); });
    return () => h('div', { 'data-testid': 'chart-visual', 'data-style': props.style });
  },
}));

const KEY = ['text', 'boolean', 'date', 'datetime'] as const;
const NUM = ['integer', 'number'] as const;

/** A connected system's charts, as the app's results host would list them. */
export const TEST_CHARTS: readonly Visual[] = [
  {
    name: 'part', label: 'Part of a whole', icon: 'pie', system: 'widgets', component: StandIn,
    shape: VisualShape.parse({
      channels: [{ name: 'itemName', label: 'Slice', accepts: [...KEY], required: true, many: false, role: 'group' }, { name: 'value', label: 'Size', accepts: [...NUM], required: true, many: false, role: 'measure' }],
      rows: { min: 1, max: 100 }, whole: true, rules: [{ rule: 'non-negative', channel: 'value' }],
      styles: [{ name: 'pie', label: 'Pie' }, { name: 'doughnut', label: 'Doughnut' }], priority: { band: 'encoded', terms: ['low-cardinality', 'many-categories'] },
    }),
  },
  {
    name: 'category', label: 'Bars', icon: 'chart', system: 'widgets', component: StandIn,
    shape: VisualShape.parse({
      channels: [
        { name: 'x', label: 'Category', accepts: [...KEY], required: true, many: false, role: 'group' },
        { name: 'y', label: 'Values', accepts: [...NUM], required: true, many: true, role: 'measure' },
      ],
      rows: { min: 1, max: 50 }, whole: false, styles: [{ name: 'bar', label: 'Bars' }, { name: 'line', label: 'Line' }], priority: { band: 'encoded', terms: ['low-cardinality'] },
    }),
  },
  {
    name: 'calendar', label: 'Calendar', icon: 'calendar', system: 'widgets', component: StandIn,
    shape: VisualShape.parse({ channels: [{ name: 'time', label: 'Date', accepts: ['date', 'datetime'], required: true, many: false, role: 'group' }], rows: { min: 1 }, whole: false, priority: { band: 'structural', terms: [] } }),
  },
];

/** A page's results host with these charts connected (a host with widgets' charts, as the app provides one). */
export const TEST_HOST: ResultsHost = { ...OWN_HOST, visuals: (_registry, table, facts) => rankedVisuals(OWN_VISUALS, TEST_CHARTS, table, facts) };
