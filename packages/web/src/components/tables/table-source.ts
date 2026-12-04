/**
 * What a table view draws and asks again (data-grid "one view"): a `TableFrame` is one level as the view draws it (its
 * first window of rows, the visuals it offers, pager, range, actions, drill, and the output it was made from, which a
 * system's controls around the view read: a widget's chips), made from a shown result (core's `ShownResult`: a widget's
 * run) or a plain result table; a `TableSource` runs it again with other args. A fn (a widget fn, a drill's fn) is one
 * source; the Data page's records are another, over `hub/records_table`.
 */
import {
  columnFacts, jsonOf, type ExportQuery, type Json, type QualifiedName, type ResultFacts, type ResultTable, type RowActionOption, type RowDrill, type ShownPager,
  type PagingArgs, type RangeArgs, type ShownResult, type OfferedVisual,
} from '@fnloom/core';
import { exportQuery, previewOf, resultTableOf, shownResultOf, type TableHost } from './tables.ts';

/** One level as the view draws it. */
export interface TableFrame {
  readonly title: string;
  /** The first window of rows (the pager adds to it). */
  readonly table: ResultTable;
  readonly facts: ResultFacts;
  /** The visuals it offers, in its order; undefined offers every visual that fits. */
  readonly visuals: readonly OfferedVisual[] | undefined;
  readonly range: RangeArgs | undefined;
  readonly paging: ShownPager | undefined;
  /** Its row actions; undefined asks the host for those of the rows' types. */
  readonly actions: readonly RowActionOption[] | undefined;
  readonly drill: RowDrill | undefined;
  /** The rows came from a write: no other args, pager or drill. */
  readonly readOnly: boolean;
  readonly live: { readonly every: number } | undefined;
  readonly problems: readonly string[];
  /** The streamed export of its whole result, when its source pages. */
  readonly export: ExportQuery | undefined;
  /** The output it was made from (a system's controls around the view read their own fields: a widget's chips). */
  readonly value: Json | undefined;
}

/** A shown result as a frame (`value`: the output it was read from, else the result itself). */
export function resultFrame(result: ShownResult, value?: Json): TableFrame {
  return {
    title: result.title, table: result.table, facts: result.facts, visuals: result.visuals, value,
    range: result.readOnly ? undefined : result.range, paging: result.readOnly ? undefined : result.paging, actions: result.actions,
    drill: result.readOnly ? undefined : result.drill, readOnly: result.readOnly, live: result.readOnly ? undefined : result.live, problems: result.problems,
    export: exportQuery(result),
  };
}

/**
 * A plain result table as a frame: every fitting visual, read-only when it came from a write. With `paged`
 * (the paging args of its fn, a drill through the query's) the pager reads more by them while the table says more
 * may follow; without, it has no pager.
 */
export function tableFrame(table: ResultTable, title: string, paged?: PagingArgs): TableFrame {
  const paging = paged === undefined || table.write !== undefined || table.limit === undefined ? undefined : { ...paged, window: table.limit, more: table.truncated };
  return {
    title, table, facts: columnFacts(table), visuals: undefined, range: undefined, paging, actions: undefined,
    drill: undefined, readOnly: table.write !== undefined, live: undefined, problems: [], export: undefined, value: jsonOf(table),
  };
}

/**
 * A run's output as a frame: a shown result, a result table (paged by `paged`), or a proposal's preview (its system
 * draws the proposal itself; without its build, the preview still shows); undefined for anything else.
 */
export function frameOf(output: Json | undefined, title: string, paged?: PagingArgs): TableFrame | undefined {
  const shown = shownResultOf(output);
  if (shown !== undefined) { return resultFrame(shown, output); }
  const preview = previewOf(output);
  if (preview !== undefined) { return resultFrame(preview.preview, jsonOf(preview.preview)); }
  const table = resultTableOf(output);
  return table === undefined ? undefined : tableFrame(table, title, paged);
}

/** A level's rows, asked again with other args. */
export interface TableSource {
  /** Run with these args (a system's controls' values, a range, the pager's offset) and give the frame drawn. */
  run(args: Readonly<Record<string, Json>>): Promise<TableFrame>;
}

/**
 * A fn whose output is a shown result or a result table (a widget fn, a drill's fn), read through the host; a
 * table it gives is paged by `paged` when given (a drill through the query reads the rows behind a group a page at a
 * time).
 */
export class FnTableSource implements TableSource {
  readonly #host: TableHost;
  readonly #fn: QualifiedName;
  readonly #title: string;
  readonly #paged: PagingArgs | undefined;

  constructor(host: TableHost, fn: QualifiedName, title: string, paged?: PagingArgs) {
    this.#host = host;
    this.#fn = fn;
    this.#title = title;
    this.#paged = paged;
  }

  async run(args: Readonly<Record<string, Json>>): Promise<TableFrame> {
    const frame = frameOf(await this.#host.read(this.#fn, args), this.#title, this.#paged);
    if (frame === undefined) { throw new Error(`${this.#fn} didn't return a table.`); }
    return frame;
  }
}
