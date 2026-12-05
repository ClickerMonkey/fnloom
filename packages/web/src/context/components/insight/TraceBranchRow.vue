<script setup lang="ts">
/**
 * One step of a context crawl in its trace's tree, with the steps it led to under it: the item and how it was reached,
 * the question and verdict, its tokens and cost, loaded or why not, and, opened, the question in full and Explain's
 * reason.
 */
import type { TraceNode } from '@fnloom/core';
import { links } from '../../../app/routes.ts';
import { money, type TraceBranch } from '../../logic/insight.ts';

defineOptions({ name: 'TraceBranchRow' });
defineProps<{
  branch: TraceBranch;
  reasons: ReadonlyMap<string, string>;
  skipWords: Readonly<Record<string, string>>;
  verdict: (node: Pick<TraceNode, 'probability' | 'threshold'>) => string | undefined;
  via: (node: Pick<TraceNode, 'via' | 'choice'>) => string;
}>();
</script>

<template>
  <li class="branch" data-testid="trace-node" :data-loaded="branch.node.loaded ? 'yes' : 'no'" :data-depth="branch.node.depth">
    <details class="step">
      <summary class="line">
        <span class="mark" :class="branch.node.loaded ? 'yes' : branch.node.skipped === 'declined' ? 'no' : 'skip'">{{ branch.node.loaded ? '✓' : branch.node.skipped === 'declined' ? '✗' : '⊘' }}</span>
        <span class="via">{{ via(branch.node) }}</span>
        <span class="arrow" aria-hidden="true">→</span>
        <RouterLink :to="links.contextItem(branch.node.name as `${string}/${string}`)" class="name">{{ branch.node.title ?? branch.node.name }}</RouterLink>
        <span v-if="verdict(branch.node)" class="dim">{{ verdict(branch.node) }}</span>
        <span v-if="branch.node.tokens !== undefined" class="dim">{{ branch.node.tokens }} tok</span>
        <span class="dim">depth {{ branch.node.depth }}</span>
        <span v-if="branch.node.cost !== undefined" class="dim">{{ money(branch.node.cost) }}</span>
        <span v-if="!branch.node.loaded && branch.node.skipped" class="skip-why">skipped: {{ skipWords[branch.node.skipped] ?? branch.node.skipped }}<template v-if="branch.node.left !== undefined"> ({{ branch.node.left }} tokens left)</template></span>
      </summary>
      <div class="more">
        <p class="small"><span class="dim">Item</span> <code>{{ branch.node.name }}</code><template v-if="branch.node.group"> · <span class="dim">group</span> {{ branch.node.group }}</template></p>
        <p v-if="branch.node.description" class="small">{{ branch.node.description }}</p>
        <p v-if="branch.node.question" class="small"><span class="dim">Asked:</span> {{ branch.node.question }}</p>
        <p v-if="branch.node.reason ?? reasons.get(branch.node.id)" class="reason">“{{ branch.node.reason ?? reasons.get(branch.node.id) }}”</p>
      </div>
    </details>
    <ul v-if="branch.children.length > 0" class="children">
      <TraceBranchRow v-for="child in branch.children" :key="child.node.id" :branch="child" :reasons="reasons" :skip-words="skipWords" :verdict="verdict" :via="via" />
    </ul>
  </li>
</template>

<style scoped>
.branch { min-width: 0; }
.step > summary { list-style: none; cursor: pointer; }
.step > summary::-webkit-details-marker { display: none; }
.line { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1) var(--space-2); padding: 2px var(--space-1); border-radius: var(--radius); }
.line:hover { background: var(--surface-2); }
.mark { width: 1.2em; }
.mark.yes { color: var(--ok); }
.mark.no { color: var(--danger); }
.mark.skip { color: var(--warn); }
.via { color: var(--text-dim); font-size: var(--text-sm); }
.arrow { color: var(--text-faint); }
.name { font-size: var(--text-sm); overflow-wrap: anywhere; }
.dim { color: var(--text-dim); font-size: var(--text-xs); font-variant-numeric: tabular-nums; }
.skip-why { color: var(--warn); font-size: var(--text-xs); }
.more { display: grid; gap: 2px; margin: 0 0 var(--space-1) calc(1.2em + var(--space-2)); }
.small { margin: 0; font-size: var(--text-sm); }
.reason { margin: 0; font-size: var(--text-sm); font-style: italic; }
.children { margin: 0 0 0 var(--space-4); padding: 0 0 0 var(--space-2); border-left: 1px dashed var(--border); list-style: none; }
</style>
