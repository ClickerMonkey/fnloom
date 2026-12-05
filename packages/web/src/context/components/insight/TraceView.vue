<script setup lang="ts">
/**
 * A context trace as a tree, every detail shown: the head line (time, cost, tokens loaded), the search's hits (each
 * kept or dropped, with its scores, the decision's verdict, its share of the judging cost and Explain's reason), then
 * the context crawl from its starts, level by level: each item with how it was reached (start, import, or a choice and
 * its words), the question asked, yes or no against the threshold, its tokens, loaded or why it was skipped, its share
 * of the call's cost, and Explain's reason. The model calls are listed under it. While a test runs, `live` fills it
 * as its steps stream in.
 */
import type { ContextTrace, TraceCall, TraceHit, TraceNode } from '@fnloom/core';
import { computed } from 'vue';
import { UiBadge, UiIcon } from '../../../ui/index.ts';
import { links } from '../../../app/routes.ts';
import { duration, hitScores, money, SKIP_WORDS, STOP_WORDS, traceSummary, traceTree, verdictText, viaText, type TraceBranch } from '../../logic/insight.ts';
import TraceBranchRow from './TraceBranchRow.vue';

const props = withDefaults(defineProps<{
  /** The whole trace, once it is done. */
  trace?: ContextTrace | undefined;
  /** What has streamed so far, while it runs. */
  live?: { readonly hits: readonly TraceHit[]; readonly nodes: readonly TraceNode[]; readonly calls: readonly TraceCall[]; readonly reasons: ReadonlyMap<string, string> } | undefined;
  running?: boolean;
}>(), { trace: undefined, live: undefined, running: false });

const hits = computed(() => props.trace?.search?.hits ?? props.live?.hits ?? []);
const nodes = computed(() => props.trace?.nodes ?? props.live?.nodes ?? []);
const calls = computed(() => props.trace?.calls ?? props.live?.calls ?? []);
const reasons = computed(() => props.live?.reasons ?? new Map<string, string>());
const tree = computed<TraceBranch[]>(() => traceTree(nodes.value));
const kept = computed(() => hits.value.filter((hit) => hit.kept).length);
const reasonOf = (key: string, own: string | undefined): string | undefined => own ?? reasons.value.get(key);
</script>

<template>
  <section class="trace" :aria-busy="running ? 'true' : 'false'" data-testid="trace-view">
    <header class="head">
      <strong class="question">{{ trace?.text ?? 'Running…' }}</strong>
      <span v-if="trace" class="dim" data-testid="trace-summary">{{ traceSummary(trace) }}</span>
      <span v-else-if="running" class="dim">{{ hits.length }} hits · {{ nodes.length }} crawl steps so far</span>
      <UiBadge v-if="trace?.status === 'failed'" tone="danger">Failed: {{ trace.error }}</UiBadge>
      <UiBadge v-if="trace?.explained" tone="accent" :title="`Explain cost ${money(trace.explainCost ?? 0)}, never part of a real chat`">Explained · {{ money(trace.explainCost ?? 0) }} extra</UiBadge>
    </header>

    <details v-if="hits.length > 0 || trace?.search" class="part" open data-testid="trace-search">
      <summary>
        <UiIcon name="search" :size="14" />
        <span>Search{{ trace?.search?.judged ? ' (words and meaning, judged)' : ' (words and meaning)' }}</span>
        <span class="dim">{{ hits.length }} hits · {{ trace?.search?.judged ? `decision kept ${kept}` : `${kept} kept` }}<template v-if="trace?.search"> · {{ money(trace.search.cost) }} · {{ duration(trace.search.ms) }}</template></span>
      </summary>
      <p v-if="trace?.search?.failed" class="warn">{{ trace.search.failed }}</p>
      <ul class="rows">
        <li v-for="hit in hits" :key="hit.hit.name" class="row" :class="{ dropped: !hit.kept }" data-testid="trace-hit" :data-kept="hit.kept ? 'yes' : 'no'">
          <span class="mark" :aria-label="hit.kept ? 'kept' : 'dropped'">{{ hit.kept ? '✓' : '✗' }}</span>
          <RouterLink :to="links.contextItem(hit.hit.name)" class="name">{{ hit.hit.name }}</RouterLink>
          <span class="dim">{{ hitScores(hit) }}<template v-if="hit.cost !== undefined"> · {{ money(hit.cost) }}</template></span>
          <span v-if="hit.note" class="note">{{ hit.note }}</span>
          <span v-if="reasonOf(`hit:${hit.hit.name}`, hit.reason)" class="reason">“{{ reasonOf(`hit:${hit.hit.name}`, hit.reason) }}”</span>
        </li>
      </ul>
    </details>

    <details v-if="nodes.length > 0 || trace?.crawl" class="part" open data-testid="trace-crawl">
      <summary>
        <UiIcon name="tree" :size="14" />
        <span>Context crawl<template v-if="trace?.crawl"> from {{ trace.crawl.starts.length }} starts (depth ≤ {{ trace.crawl.maxDepth }}, budget {{ trace.crawl.maxTokens.toLocaleString('en-US') }} tokens)</template></span>
        <span v-if="trace?.crawl" class="dim">stop: {{ STOP_WORDS[trace.crawl.stop.reason] }} · {{ trace.crawl.decisions }} questions · {{ money(trace.crawl.cost) }} · {{ duration(trace.crawl.ms) }}</span>
      </summary>
      <ul class="tree-rows">
        <TraceBranchRow v-for="branch in tree" :key="branch.node.id" :branch="branch" :reasons="reasons" :skip-words="SKIP_WORDS" :verdict="verdictText" :via="viaText" />
      </ul>
    </details>

    <details v-if="calls.length > 0" class="part" data-testid="trace-calls">
      <summary><UiIcon name="cpu" :size="14" /><span>Model calls</span><span class="dim">{{ calls.length }}</span></summary>
      <table class="calls">
        <thead><tr><th>For</th><th>Model</th><th>Questions</th><th>Cost</th><th>Queue</th><th>Time</th></tr></thead>
        <tbody>
          <tr v-for="call in calls" :key="call.call">
            <td>{{ call.part === 'judge' ? 'Judging hits' : call.part === 'crawl' ? `Crawl level ${call.depth ?? ''}` : 'Explain' }}</td>
            <td>{{ call.model ?? '—' }}</td><td>{{ call.questions }}</td><td>{{ money(call.cost) }}</td>
            <td>{{ call.queued === undefined ? '—' : duration(call.queued) }}</td><td>{{ call.ms === undefined ? '—' : duration(call.ms) }}</td>
          </tr>
        </tbody>
      </table>
    </details>
    <p v-if="!running && trace && hits.length === 0 && nodes.length === 0" class="dim" data-testid="trace-empty">Nothing was found or crawled.</p>
  </section>
</template>

<style scoped>
.trace { display: grid; gap: var(--space-3); min-width: 0; }
.head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-2) var(--space-3); }
.question { font-size: var(--text-md); }
.dim { color: var(--text-dim); font-size: var(--text-sm); }
.part { min-width: 0; padding: var(--space-2) var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.part > summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); cursor: pointer; font-weight: var(--weight-medium); }
.rows, .tree-rows { display: grid; gap: 2px; margin: var(--space-2) 0 0; padding: 0; list-style: none; }
.row { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1) var(--space-2); padding: 2px var(--space-1); border-radius: var(--radius); }
.row:hover { background: var(--surface-2); }
.row.dropped .name { color: var(--text-dim); }
.mark { width: 1.2em; font-variant-numeric: tabular-nums; }
.row:not(.dropped) .mark { color: var(--ok); }
.row.dropped .mark { color: var(--danger); }
.name { font-family: var(--font-mono); font-size: var(--text-sm); overflow-wrap: anywhere; }
.note { color: var(--text-dim); font-size: var(--text-sm); }
.reason { color: var(--text); font-size: var(--text-sm); font-style: italic; }
.warn { margin: var(--space-2) 0 0; color: var(--warn); font-size: var(--text-sm); }
.calls { width: 100%; margin-top: var(--space-2); border-collapse: collapse; font-size: var(--text-sm); }
.calls th, .calls td { padding: 2px var(--space-2); border-bottom: 1px solid var(--border); text-align: left; }
</style>
