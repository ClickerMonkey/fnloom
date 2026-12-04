/**
 * The app's own visuals (core's `BUILT_IN_VISUALS`: the table and the value cards, which every result has, widgets or
 * not), and the host the result views reach the registry through. Every chart is a system's: the bundled widgets
 * system contributes the chart families (and bundles ECharts), loaded with the systems' client bundles. The app
 * provides one host for every page (the chat's: systems' contributed visuals and a choice kept per message); a page
 * may provide its own, and without one a result view uses these two visuals and keeps its choice to itself. Components
 * load when first drawn.
 */
import { BUILT_IN_VISUALS, BUILT_IN_VISUAL_NAMES, type BuiltInVisualName, type QualifiedName, type ResultFacts, type ResultTable } from '@fnloom/core';
import { defineAsyncComponent, markRaw, type Component, type InjectionKey } from 'vue';
import type { IconName } from '../../ui/icons.ts';
import { rankedVisuals, type RankedVisual, type Visual, type VisualChoice } from './visuals.ts';

/**
 * A visual's component, loaded the first time it is drawn. The loading wrapper declares no props, so it would pass
 * them on as fallthrough attributes, and Vue merging those parses `style` (a visual's prop) as CSS; it hands its
 * props to the visual as they came instead.
 */
function later(loader: () => Promise<{ default: Component }>): Component {
  return markRaw(Object.assign(defineAsyncComponent(loader), { inheritAttrs: false }));
}

const TABLE = later(() => import('./ResultGrid.vue'));
const VALUE = later(() => import('../visuals/ValueVisual.vue'));

/** Each built-in visual's switcher icon. */
const BUILT_IN_ICONS: Readonly<Record<BuiltInVisualName, IconName>> = { table: 'table', value: 'hash' };

/**
 * Why value cards don't fit a result their shape takes: they show measures, so a result with no number is a table's,
 * and rows of text (notes, names) become a wall of cut-off tiles past the first row.
 */
export function valueVeto(_table: ResultTable, facts: ResultFacts): string | undefined {
  const shown = facts.columns.filter((column) => !column.opaque);
  if (!shown.some((column) => column.kind === 'integer' || column.kind === 'number')) { return 'Value cards show numbers, and this has none.'; }
  if (facts.rows > 1 && shown.some((column) => column.kind === 'text')) { return 'Rows of text read better as a table.'; }
  return undefined;
}

/** The table and the value cards, in registry order. */
export const OWN_VISUALS: readonly Visual[] = BUILT_IN_VISUAL_NAMES.map((name): Visual => {
  const entry = BUILT_IN_VISUALS[name];
  const table = name === 'table';
  return {
    name, label: entry.label, icon: BUILT_IN_ICONS[name], shape: entry.shape, component: table ? TABLE : VALUE,
    ...(table && entry.shape.pageSize !== undefined ? { props: { pageSize: entry.shape.pageSize } } : {}), ...(table ? {} : { veto: valueVeto }),
  };
});

/** What a result view needs from the page it is on. */
export interface ResultsHost {
  /** The visuals of a registry that can draw a result, best first. */
  visuals(registry: QualifiedName, table: ResultTable, facts: ResultFacts): readonly RankedVisual[];
  /** Load what a registry's contributions need (their systems' client bundles), before it is drawn. */
  prepare(registry: QualifiedName): Promise<void>;
  /** The visual and style the person chose for a view (by its key), if they chose one. */
  choice(key: string): VisualChoice | undefined;
  choose(key: string, choice: VisualChoice): void;
}

/** The host of a page that provides none: the app's own visuals, no remembered choices. */
export const OWN_HOST: ResultsHost = {
  visuals: (_registry, table, facts) => rankedVisuals(OWN_VISUALS, [], table, facts),
  prepare: () => Promise.resolve(),
  choice: () => undefined,
  choose: () => undefined,
};

/** Where a page provides its results host. */
export const RESULTS_HOST: InjectionKey<ResultsHost> = Symbol('results-host');
