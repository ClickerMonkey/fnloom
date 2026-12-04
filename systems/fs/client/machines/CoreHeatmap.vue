<script setup lang="ts">
/**
 * The per-core heatmap: a row per core and a column per slice of the range, each cell the core's average use there,
 * from faint (idle) to the accent (busy); an empty cell is a time nothing was recorded. ECharts' heatmap in the app's
 * theme, as wide as its box.
 */
import { visualTheme, type VisualPalette } from '@fnloom/sdk';
import { HeatmapChart, type HeatmapSeriesOption } from 'echarts/charts';
import { GridComponent, TooltipComponent, VisualMapComponent, type GridComponentOption, type TooltipComponentOption, type VisualMapComponentOption } from 'echarts/components';
import { init, use, type ComposeOption, type EChartsType } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { fmt, timeLabel, type HeatCell } from './metrics.ts';

use([HeatmapChart, GridComponent, TooltipComponent, VisualMapComponent, CanvasRenderer]);

type Option = ComposeOption<HeatmapSeriesOption | GridComponentOption | TooltipComponentOption | VisualMapComponentOption>;

const props = defineProps<{
  cells: readonly HeatCell[];
  cores: readonly number[];
  columns: number;
  from: number;
  to: number;
  palette: VisualPalette;
}>();

const el = ref<HTMLDivElement>();
let chart: EChartsType | undefined;
let resize: ResizeObserver | undefined;

function optionOf(): Option {
  const width = (props.to - props.from) / Math.max(1, props.columns);
  const span = props.to - props.from;
  return {
    animation: false,
    grid: { left: 8, right: 8, top: 6, bottom: 30, containLabel: true },
    tooltip: {
      confine: true,
      formatter: (params: unknown) => {
        const value: unknown = Reflect.get(Object(params), 'value');
        const cell: unknown[] = Array.isArray(value) ? value : [];
        const col = Number(cell[0]);
        const row = Number(cell[1]);
        const use = cell[2];
        const core = props.cores[row] ?? row;
        return `Core ${String(core)} · ${timeLabel(props.from + col * width, span, true)}: <b>${typeof use === 'number' ? fmt.pct(use) : 'nothing recorded'}</b>`;
      },
    },
    xAxis: { type: 'category', data: Array.from({ length: props.columns }, (_, i) => String(i)), axisLabel: { show: false }, axisTick: { show: false }, splitArea: { show: false } },
    yAxis: {
      type: 'category', data: props.cores.map((core) => `#${String(core)}`), inverse: true,
      axisLabel: { fontSize: 10, interval: props.cores.length > 16 ? Math.ceil(props.cores.length / 16) - 1 : 0 }, axisTick: { show: false },
    },
    visualMap: {
      min: 0, max: 100, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120, itemWidth: 10,
      text: ['busy', 'idle'], textStyle: { fontSize: 11 },
      inRange: { color: [props.palette.grid, props.palette.series[0] ?? props.palette.text] },
    },
    series: [{
      type: 'heatmap',
      data: props.cells.map((cell) => [cell[0], cell[1], cell[2] ?? '-']),
      itemStyle: { borderColor: props.palette.surface, borderWidth: 1 },
      emphasis: { disabled: true },
    }],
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
watch(() => props.palette, draw);
watch(() => [props.cells, props.cores, props.columns, props.from, props.to], () => chart?.setOption(optionOf(), { notMerge: true }));
onBeforeUnmount(() => { resize?.disconnect(); chart?.dispose(); });
</script>

<template>
  <div ref="el" class="heat" role="img" aria-label="Each core's use over the range" :style="{ height: `${Math.max(120, Math.min(360, cores.length * 12 + 50))}px` }" />
</template>

<style scoped>
.heat { width: 100%; min-width: 0; }
</style>
