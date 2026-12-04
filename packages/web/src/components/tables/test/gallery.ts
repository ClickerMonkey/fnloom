/**
 * The chart gallery's results: sample tables for the widgets system's chart families, together drawable in every
 * style each family has (a family whose styles need different data, one measure or two, has a sample for each). Shared
 * by the component tests here and in the widgets system (which checks every family and style is covered), and by the
 * mock hub's "Chart gallery" chat (the browser check renders them). Plain values only: the charts themselves are the
 * widgets system's.
 */
import type { ResultColumn, ResultTable } from '@fnloom/core';

const col = (name: string, kind: ResultColumn['kind']): ResultColumn => ({ name, kind, nullable: true });
const tableOf = (columns: ResultColumn[], rows: ResultTable['rows']): ResultTable => ({ columns, rows, offset: 0, truncated: false, sort: [] });

/** One gallery result: its id (the mock's run args), the chart family it shows off, and the table. */
export interface GallerySample {
  readonly id: string;
  readonly family: string;
  readonly table: ResultTable;
}

/** A month of daily prices, rising and falling, for the candles (enough rows for a 20-period average). */
function prices(): ResultTable['rows'] {
  let close = 40;
  return Array.from({ length: 30 }, (_, i) => {
    const open = close;
    close = Math.round((open + Math.sin(i / 2.5) * 3 + (i % 3 === 0 ? -1.5 : 1)) * 10) / 10;
    const day = `2026-01-${String(i + 1).padStart(2, '0')}`;
    return [day, open, close, Math.min(open, close) - 1.2, Math.max(open, close) + 1.4, 200 + ((i * 53) % 180)];
  });
}

/**
 * Measurements bunched in the middle and thinning to either side (a bell, a little skewed), so a histogram, density
 * or box plot has a shape to show: width, height, age, score and team per row.
 */
function spread(): ResultTable['rows'] {
  return Array.from({ length: 60 }, (_, i) => {
    // three sines of the row summed: a deterministic bell around 3 (a sum of uniforms leans normal)
    const w = Math.round((3 + Math.sin(i * 1.7) + Math.sin(i * 2.9) * 0.8 + Math.sin(i * 0.37) * 0.6) * 10) / 10;
    const h = Math.round((w * 0.9 + Math.sin(i * 1.3) * 0.7) * 10) / 10;
    return [w, h, 20 + ((i * 7) % 40), Math.round((5 + w * 0.8 + Math.cos(i * 0.9) * 0.6) * 10) / 10, i % 2 === 0 ? 'a' : 'b'];
  });
}

/** A project's files three levels deep under one root: enough leaves for a treemap's boxes and a radial tree's ring. */
const FILES: ResultTable['rows'] = [
  ['All', null, null],
  ['Docs', 'All', null], ['Code', 'All', null], ['Tests', 'All', null], ['Assets', 'All', null],
  ['Guides', 'Docs', 6], ['Reference', 'Docs', 9], ['Plans', 'Docs', 4],
  ['Hub', 'Code', null], ['Web', 'Code', null], ['CLI', 'Code', 5],
  ['Routes', 'Hub', 8], ['Store', 'Hub', 12], ['Boot', 'Hub', 3],
  ['Pages', 'Web', 14], ['Charts', 'Web', 10], ['Forms', 'Web', 6],
  ['Unit', 'Tests', 11], ['Browser', 'Tests', 5], ['E2E', 'Tests', 3],
  ['Icons', 'Assets', 2], ['Fonts', 'Assets', 4],
];

/** Every gallery result, in the gallery's order. */
export const GALLERY: readonly GallerySample[] = [
  { id: 'part', family: 'part', table: tableOf([col('city', 'text'), col('orders', 'integer')], [['Oslo', 12], ['Lima', 3], ['Rome', 7]]) },
  { id: 'category', family: 'category', table: tableOf([col('city', 'text'), col('orders', 'integer'), col('returns', 'integer')], [['Oslo', 12, 1], ['Lima', 3, 0], ['Rome', 7, 2]]) },
  { id: 'category-one', family: 'category', table: tableOf([col('step', 'text'), col('change', 'integer')], [['Start', 40], ['Sales', 25], ['Refunds', -8], ['Costs', -17], ['Grants', 10]]) },
  { id: 'category-pareto', family: 'category', table: tableOf([col('cause', 'text'), col('complaints', 'integer')], [['Late', 42], ['Broken', 23], ['Wrong size', 14], ['Missing', 9], ['Other', 4]]) },
  { id: 'time', family: 'time', table: tableOf([col('day', 'date'), col('sales', 'integer'), col('shop', 'text')], [['2026-01-01', 4, 'a'], ['2026-01-02', 6, 'a'], ['2026-01-03', 5, 'a'], ['2026-01-01', 2, 'b'], ['2026-01-02', 3, 'b'], ['2026-01-03', 5, 'b']]) },
  {
    id: 'time-two', family: 'time',
    table: tableOf([col('day', 'date'), col('low', 'number'), col('high', 'number')], Array.from({ length: 12 }, (_, i) => [`2026-02-${String(i + 1).padStart(2, '0')}`, 2 + Math.round(Math.sin(i / 2) * 20) / 10, 7 + Math.round(Math.cos(i / 3) * 25) / 10])),
  },
  {
    id: 'distribution', family: 'distribution',
    table: tableOf([col('w', 'number'), col('h', 'number'), col('age', 'number'), col('score', 'number'), col('team', 'text')], spread()),
  },
  { id: 'crosstab', family: 'crosstab', table: tableOf([col('month', 'text'), col('shop', 'text'), col('sales', 'integer')], [['Jan', 'a', 4], ['Feb', 'a', 6], ['Jan', 'b', 2], ['Feb', 'b', 5]]) },
  { id: 'calendar', family: 'calendar', table: tableOf([col('day', 'date'), col('steps', 'integer')], [['2026-01-03', 4000], ['2026-01-09', 9000], ['2026-01-17', 6500], ['2026-02-10', 8000], ['2026-02-11', 3000]]) },
  { id: 'timeline', family: 'timeline', table: tableOf([col('start', 'date'), col('end', 'date'), col('task', 'text')], [['2026-01-01', '2026-01-05', 'Plan'], ['2026-01-04', '2026-01-09', 'Build'], ['2026-01-08', '2026-01-12', 'Test']]) },
  { id: 'network', family: 'network', table: tableOf([col('from', 'text'), col('to', 'text'), col('calls', 'integer')], [['web', 'hub', 9], ['hub', 'db', 4], ['cli', 'hub', 2], ['hub', 'files', 3]]) },
  { id: 'hierarchy', family: 'hierarchy', table: tableOf([col('name', 'text'), col('parent', 'text'), col('size', 'integer')], FILES) },
  { id: 'gauge', family: 'gauge', table: tableOf([col('done', 'number'), col('goal', 'number')], [[42, 80]]) },
  { id: 'finance', family: 'finance', table: tableOf([col('day', 'date'), col('open', 'number'), col('close', 'number'), col('low', 'number'), col('high', 'number'), col('volume', 'integer')], prices()) },
  { id: 'range', family: 'range', table: tableOf([col('team', 'text'), col('before', 'number'), col('after', 'number')], [['North', 42, 55], ['South', 61, 48], ['East', 30, 44], ['West', 52, 57]]) },
  {
    id: 'profile', family: 'profile',
    table: tableOf([col('player', 'text'), col('speed', 'integer'), col('power', 'integer'), col('skill', 'integer'), col('stamina', 'integer')], [['Ada', 8, 6, 9, 7], ['Bo', 5, 9, 6, 8], ['Cy', 7, 7, 7, 5]]),
  },
  { id: 'progress', family: 'progress', table: tableOf([col('goal', 'text'), col('done', 'integer'), col('target', 'integer')], [['Reading', 12, 20], ['Running', 30, 40], ['Saving', 900, 1000], ['Learning', 5, 5]]) },
];

/** A gallery result by its id. */
export function gallerySample(id: unknown): GallerySample | undefined {
  return GALLERY.find((sample) => sample.id === id);
}
