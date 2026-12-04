<script setup lang="ts">
/**
 * One metrics chart: lines (or areas) over time sharing one y axis, drawn with ECharts in the app's theme
 * (`visualTheme` over the page's palette, drawn again when the theme changes). A null point is a gap, never joined
 * across. The hover tooltip gives every series' value at the nearest time, in the chart's unit. It follows its box's
 * width, so it fits a phone without scrolling sideways.
 */
import { visualTheme, type VisualPalette } from '@fnloom/sdk';
import { LineChart, type LineSeriesOption } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent, type GridComponentOption, type LegendComponentOption, type TooltipComponentOption } from 'echarts/components';
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { timeLabel, unitFormat, type Point } from './metrics.ts';

use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

type Option = ComposeOption<LineSeriesOption | GridComponentOption | LegendComponentOption | TooltipComponentOption>;

/** One line of the chart: its name, points, whether it is filled below, and its colour (a palette index). */
export interface ChartLine {
  readonly name: string;
  readonly points: readonly Point[];
  readonly area?: boolean;
  readonly color?: number;
  readonly dashed?: boolean;
}

const props = withDefaults(defineProps<{
  lines: readonly ChartLine[];
  from: number;
  to: number;
  unit: 'percent' | 'bytes' | 'bytes/s' | 'celsius' | 'watts' | 'count';
  palette: VisualPalette;
  label: string;
  yMax?: number | undefined;
  height?: number;
}>(), { yMax: undefined, height: 180 });

const el = ref<HTMLDivElement>();
let chart: EChartsType | undefined;
let resize: ResizeObserver | undefined;

/** A tooltip row's coloured key, as plain HTML (ECharts' tooltip formatter takes HTML). */
function key(color: string): string {
  return `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;background:${color}"></span>`;
}

/** Text safe inside the tooltip's HTML. */
function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function optionOf(): Option {
  const format = unitFormat(props.unit);
  const span = props.to - props.from;
  const colorOf = (line: ChartLine, i: number): string => props.palette.series[(line.color ?? i) % props.palette.series.length] ?? props.palette.text;
  return {
    animation: false,
    grid: { left: 8, right: 12, top: props.lines.length > 1 ? 30 : 10, bottom: 8, containLabel: true },
    legend: props.lines.length > 1 ? { top: 0, left: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, type: 'scroll', textStyle: { fontSize: 12 } } : { show: false },
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (params: unknown) => {
        const rows = Array.isArray(params) ? params : [params];
        let head = '';
        const body = rows.map((row: unknown) => {
          const value: unknown = Reflect.get(Object(row), 'value');
          const name: unknown = Reflect.get(Object(row), 'seriesName');
          const color: unknown = Reflect.get(Object(row), 'color');
          const point = Array.isArray(value) ? value : [];
          const t: unknown = point[0];
          const v: unknown = point[1];
          if (head === '' && typeof t === 'number') { head = timeLabel(t, span, true); }
          return `<div>${key(typeof color === 'string' ? color : '')}${esc(String(name))}: <b>${esc(format(typeof v === 'number' ? v : null))}</b></div>`;
        }).join('');
        return `<div style="font-weight:600;margin-bottom:2px">${esc(head)}</div>${body}`;
      },
    },
    xAxis: {
      type: 'time', min: props.from, max: props.to,
      axisLabel: { formatter: (value: number) => timeLabel(value, span), hideOverlap: true, fontSize: 11 },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value', min: 0, ...(props.yMax === undefined ? {} : { max: props.yMax }),
      axisLabel: { formatter: (value: number) => format(value), fontSize: 11 },
      // with a top (100%, the memory there is) the ticks are its quarters, so none crowd under it
      ...(props.yMax === undefined ? { splitNumber: 4 } : { interval: props.yMax / 4 }),
    },
    series: props.lines.map((line, i): LineSeriesOption => ({
      type: 'line', name: line.name, data: line.points.map((p) => [p[0], p[1]]), showSymbol: false, connectNulls: false,
      color: colorOf(line, i),
      lineStyle: { width: 1.5, ...(line.dashed === true ? { type: 'dashed' } : {}) },
      ...(line.area === true ? { areaStyle: { opacity: 0.18 } } : {}),
      emphasis: { disabled: true },
    })),
  };
}

function draw(): void {
  chart?.dispose();
  if (el.value === undefined) { return; }
  chart = init(el.value, visualTheme(props.palette));
  chart.setOption(optionOf());
}

onMounted(() => {
  draw();
  if (el.value !== undefined && typeof ResizeObserver !== 'undefined') {
    resize = new ResizeObserver(() => chart?.resize());
    resize.observe(el.value);
  }
});
// a theme change brings a new palette: draw again in its colours
watch(() => props.palette, draw);
watch(() => [props.lines, props.from, props.to, props.yMax, props.unit], () => chart?.setOption(optionOf(), { notMerge: true }));
onBeforeUnmount(() => { resize?.disconnect(); chart?.dispose(); });
</script>

<template>
  <div ref="el" class="chart" role="img" :aria-label="label" :style="{ height: `${height}px` }" />
</template>

<style scoped>
.chart { width: 100%; min-width: 0; }
</style>
