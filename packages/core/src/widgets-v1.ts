/**
 * Build 8's saved widget payload, from the hub kind `hub/widget` before the widget pass (build-8-widgets-design.md).
 *
 * It stays for good: the hub's start-up migration reads old `hub/widget` payloads with `WidgetSpecV1` and moves them
 * to the `widgets` system (`upgradeWidgetSpec` below, with the kind and system it moves them to). Build 8's other
 * widget contracts are gone; the widget pass's own contract is the widgets system's (`systems/widgets/shared/spec.ts`).
 */
import { z } from 'zod';
import { Json, LocalName, QualifiedName } from './primitives.ts';
import type { ActionThen, OfferedVisual, PagingArgs, RowAction } from './tables.ts';
import type { VisualBinding } from './visuals.ts';

/** Build 8's hub widget kind, whose fns the migration moves to `WIDGET_KIND`. */
export const WIDGET_KIND_V1 = 'hub/widget';

/** How the widget shows one argument of its source fn. */
export const WidgetControlV1 = z.object({
  arg: LocalName,
  /** The label instead of the argument's name. */
  label: z.string().min(1).optional(),
  /** The only values offered, in order. */
  choices: z.array(Json).min(1).optional(),
  /** Whether a value outside `choices` may be typed. */
  custom: z.boolean().optional(),
  /** A fixed value: the argument leaves the widget's args and its control is not shown. */
  pinned: Json.optional(),
  /** Keep the argument (it takes its default) but show no control. */
  hidden: z.boolean().optional(),
});
export type WidgetControlV1 = z.infer<typeof WidgetControlV1>;

/** The source's paging arguments, which the widget's pager drives instead of showing them as controls. */
export const WidgetPagingV1 = z.object({ offset: LocalName.optional(), limit: LocalName.optional(), size: z.number().int().min(1).max(500) });
export type WidgetPagingV1 = z.infer<typeof WidgetPagingV1>;

/** One visual the widget offers, with which columns bind to each of its channels. */
export const WidgetVisualV1 = z.object({
  /** The visual's name in `HUB_VISUALS`. */
  visual: LocalName,
  /** The switcher's label instead of the visual's. */
  label: z.string().min(1).optional(),
  /** Channel name → column names; a channel left out is bound by the visual's own logic. */
  bind: z.record(LocalName, z.array(z.string().min(1)).min(1)),
});
export type WidgetVisualV1 = z.infer<typeof WidgetVisualV1>;

/** What follows an action: run the widget again, show the action's result in its own view, or nothing. */
export const ActionThenV1 = z.enum(['refresh', 'show', 'none']);
export type ActionThenV1 = z.infer<typeof ActionThenV1>;

/** One action a widget keeps, relabels or confirms: a method of the row's type, or any fn with args bound to columns. */
export const WidgetActionV1 = z.object({
  /** The fn: a type method (`fs/Entry.reveal`) or any fn. */
  fn: QualifiedName,
  label: z.string().min(1).optional(),
  /** `true` asks before running even a read. Writes and deletes always ask. */
  confirm: z.literal(true).optional(),
  /** Argument → the column whose value it takes from the row (`self` for a method is bound by `ref`). */
  bind: z.record(LocalName, z.string().min(1)),
  then: ActionThenV1,
});
export type WidgetActionV1 = z.infer<typeof WidgetActionV1>;

/** A saved widget: the payload of a `hub/widget` fn. */
export const WidgetSpecV1 = z.object({
  title: z.string().min(1),
  /** The fn whose result it draws; it must return a `ResultTable`. */
  source: QualifiedName,
  /** The visuals offered, the first shown first. */
  visuals: z.array(WidgetVisualV1).min(1),
  controls: z.array(WidgetControlV1),
  paging: WidgetPagingV1.optional(),
  /** The actions offered on each row; absent offers every derived one, `[]` none. */
  actions: z.array(WidgetActionV1).optional(),
});
export type WidgetSpecV1 = z.infer<typeof WidgetSpecV1>;

// ─── The migration's target ───────────────────────────────────────────────────

/** The bundled system that owns widgets (the migration moves `hub/widget` fns to it). */
export const WIDGETS_SYSTEM = 'widgets';

/** The widget kind the migration moves build 8's widgets to (the widgets system declares it). */
export const WIDGET_KIND = 'widgets/widget';

/**
 * What the migration writes for a build 8 payload: a widget spec as the widgets system reads it (`WidgetSpec` in
 * `systems/widgets/shared/spec.ts`, whose tests check that every upgraded payload parses). Only the parts build 8 had.
 */
export interface UpgradedWidgetSpec {
  readonly title: string;
  readonly source: QualifiedName;
  readonly visuals: readonly [OfferedVisual, ...OfferedVisual[]];
  readonly args: Readonly<Record<string, UpgradedArgPlan>>;
  readonly presets: readonly [];
  readonly paging?: PagingArgs;
  readonly actions?: readonly RowAction[];
}

/** How an upgraded widget shows one argument: a chip (with its words and choices), pinned to a value, or hidden. */
export type UpgradedArgPlan =
  | { readonly show: 'control'; readonly label?: string; readonly choices?: readonly { readonly label: string; readonly value: { readonly literal: Json } }[]; readonly custom?: boolean }
  | { readonly show: 'pinned'; readonly value: { readonly literal: Json } }
  | { readonly show: 'hidden' };

/** Build 8's visuals as the widget pass names them: the family and its style, and how the old channels map. */
const V1_VISUALS: Readonly<Record<string, { readonly visual: string; readonly style: string; readonly channels: Readonly<Record<string, string>> }>> = {
  table: { visual: 'table', style: 'table', channels: { columns: 'columns' } },
  bar: { visual: 'category', style: 'bar', channels: { label: 'x', value: 'y' } },
  value: { visual: 'value', style: 'cards', channels: { value: 'value' } },
};

/** A build 8 action's `then` in the widget pass's words. */
const V1_THEN: Readonly<Record<ActionThenV1, ActionThen>> = { refresh: 'refresh', show: 'open', none: 'status' };

/**
 * A build 8 `hub/widget` payload as a widget-pass spec, for the hub's start-up migration: visuals renamed to their
 * family and style (another system's visual keeps its name with the `default` style), controls as arg plans, paging
 * kept only when both paging args were named, actions with their `then` renamed.
 */
export function upgradeWidgetSpec(old: WidgetSpecV1): UpgradedWidgetSpec {
  const visuals = old.visuals.map((entry): OfferedVisual => {
    const known = V1_VISUALS[entry.visual];
    const bind: VisualBinding = {};
    for (const [channel, columns] of Object.entries(entry.bind)) { bind[known?.channels[channel] ?? channel] = columns; }
    return { visual: known?.visual ?? entry.visual, style: known?.style ?? 'default', ...(entry.label === undefined ? {} : { label: entry.label }), bind };
  });
  const [first, ...rest] = visuals;
  const args: Record<string, UpgradedArgPlan> = {};
  for (const control of old.controls) {
    if (control.pinned !== undefined) { args[control.arg] = { show: 'pinned', value: { literal: control.pinned } }; continue; }
    if (control.hidden === true) { args[control.arg] = { show: 'hidden' }; continue; }
    const choices = control.choices?.map((value) => ({ label: typeof value === 'string' ? value : JSON.stringify(value), value: { literal: value } }));
    args[control.arg] = {
      show: 'control', ...(control.label === undefined ? {} : { label: control.label }),
      ...(choices === undefined ? {} : { choices }), ...(control.custom === undefined ? {} : { custom: control.custom }),
    };
  }
  const { offset, limit } = old.paging ?? {};
  return {
    title: old.title, source: old.source, visuals: first === undefined ? [{ visual: 'table', style: 'table', bind: {} }] : [first, ...rest], args, presets: [],
    ...(offset !== undefined && limit !== undefined ? { paging: { offset, limit } } : {}),
    ...(old.actions === undefined ? {} : {
      actions: old.actions.map((action): RowAction => ({
        fn: action.fn, bind: action.bind, then: V1_THEN[action.then],
        ...(action.label === undefined ? {} : { label: action.label }), ...(action.confirm === undefined ? {} : { confirm: action.confirm }),
      })),
    }),
  };
}
