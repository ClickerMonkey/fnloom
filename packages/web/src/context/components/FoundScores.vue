<script setup lang="ts">
/**
 * How the list's search scored one row (`scoreLines`): the combined rank, the words' place and BM25 score, the
 * meaning's similarity and place, a niche weight, and the search decision's verdict, as a compact line under the row
 * (outside its link, so the row stays one link). "What these mean" opens a popover saying that the combined rank only
 * orders the rows and the similarity is the measure of fit; it grows to fit what it says, capped to the screen.
 */
import type { SearchFound } from '@fnloom/core';
import { computed, ref } from 'vue';
import { UiIconButton, UiPopover } from '../../ui/index.ts';
import { scoreLines } from '../logic/search-options.ts';

const props = defineProps<{ found: SearchFound | undefined }>();
const lines = computed(() => scoreLines(props.found));
const open = ref(false);
const anchor = ref<HTMLElement | null>(null);
</script>

<template>
  <div v-if="lines.length > 0" class="scores" data-testid="context-scores">
    <dl class="figures">
      <div v-for="line in lines" :key="line.key" class="figure" :data-score="line.key">
        <dt>{{ line.label }}</dt>
        <dd>{{ line.value }}</dd>
      </div>
    </dl>
    <span ref="anchor" class="anchor"><UiIconButton icon="info" label="What these scores mean" size="sm" :pressed="open" data-testid="context-scores-about" @click="open = !open" /></span>
    <UiPopover v-model:open="open" :anchor="anchor" label="What these scores mean" align="end">
      <div class="about" data-testid="context-scores-popover">
        <p class="lead">The combined rank only orders the rows: the first row of any search ranks 1, however poorly it fits. The meaning's similarity is how well a row fits.</p>
        <dl>
          <div v-for="line in lines" :key="line.key">
            <dt>{{ line.label }}</dt>
            <dd>{{ line.about }}</dd>
          </div>
        </dl>
      </div>
    </UiPopover>
  </div>
</template>

<style scoped>
.scores { display: flex; align-items: center; gap: var(--space-2); min-width: 0; padding: 0 var(--space-4) var(--space-2) calc(var(--space-4) + 32px + var(--space-3)); }
.anchor { display: inline-flex; flex: none; }
.figures { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); margin: 0; min-width: 0; color: var(--text-faint); font-size: var(--text-xs); }
.figure { display: inline-flex; gap: var(--space-1); min-width: 0; }
.figure dt { color: var(--text-dim); }
.figure dd { margin: 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.about { display: grid; gap: var(--space-2); width: max-content; max-width: min(420px, 100%); padding: var(--space-3); font-size: var(--text-sm); }
.lead { margin: 0; }
.about dl { display: grid; gap: var(--space-2); margin: 0; }
.about dt { font-weight: var(--weight-medium); }
.about dd { margin: 0; color: var(--text-dim); }
@media (max-width: 559.98px) {
  .scores { padding-left: var(--space-4); }
}
</style>
