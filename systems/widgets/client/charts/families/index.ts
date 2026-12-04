/** Every chart family's option builder, by family (`shared/charts.ts` declares what each draws). */
import type { ChartFamily } from '../../../shared/charts.ts';
import type { ChartBuilder } from '../chart-data.ts';
import { calendar } from './calendar.ts';
import { category } from './category.ts';
import { crosstab } from './crosstab.ts';
import { distribution } from './distribution.ts';
import { finance } from './finance.ts';
import { gauge } from './gauge.ts';
import { hierarchy } from './hierarchy.ts';
import { network } from './network.ts';
import { part } from './part.ts';
import { profile } from './profile.ts';
import { progress } from './progress.ts';
import { range } from './range.ts';
import { time } from './time.ts';
import { timeline } from './timeline.ts';

export const CHART_BUILDERS: Readonly<Record<ChartFamily, ChartBuilder>> = {
  part, category, time, distribution, crosstab, calendar, timeline, network, hierarchy, gauge, finance, range, profile, progress,
};
