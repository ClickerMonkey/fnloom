/**
 * Saved widgets name their charts by family and style (`WidgetVisual`), so a renamed family or style keeps an alias
 * here, old name → new, applied when a widget runs and when `make_widget` reads the widget it changes. Saved widgets
 * are never rewritten: their next save stores the new names.
 */
import { LocalName } from '@fnloom/core';
import type { WidgetSpec, WidgetVisual } from '../shared/spec.ts';

/** One family's renames: its new name, and its renamed styles. */
export interface ChartAlias {
  readonly visual?: string;
  readonly styles?: Readonly<Record<string, string>>;
}

/**
 * Every rename since the charts moved into the widgets system (2026-11-29), by the family's old name. The distribution
 * family's rippling points were `pulse` until then (a word the model-facing text no longer uses).
 */
export const CHART_ALIASES: Readonly<Record<string, ChartAlias>> = {
  distribution: { styles: { pulse: 'ripple' } },
};

/** A saved widget's visual with any renamed family or style brought up to date (`CHART_ALIASES`). */
export function upgradeChartVisual(offered: WidgetVisual, aliases: Readonly<Record<string, ChartAlias>> = CHART_ALIASES): WidgetVisual {
  const alias = aliases[offered.visual];
  if (alias === undefined) { return offered; }
  const style = alias.styles?.[offered.style] ?? offered.style;
  return { ...offered, visual: LocalName.parse(alias.visual ?? offered.visual), style: LocalName.parse(style) };
}

/** A saved widget's spec with every visual brought up to date (`upgradeChartVisual`), as a run and `make_widget` read it. */
export function upgradeChartSpec(spec: WidgetSpec, aliases: Readonly<Record<string, ChartAlias>> = CHART_ALIASES): WidgetSpec {
  return { ...spec, visuals: spec.visuals.map((offered) => upgradeChartVisual(offered, aliases)) };
}
