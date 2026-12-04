<script setup lang="ts">
/**
 * What the admin's search decision left out of the list's search (`ContextListPage.filtered`), collapsed under the
 * results: each item it dropped with why when it said (a decision model's likelihood, an LLM's reason), who judged,
 * and a line when the model failed and every hit was kept. Nothing shows when no decision judged the search.
 */
import type { SearchFiltered } from '@fnloom/core';
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { links } from '../../app/routes.ts';

const props = defineProps<{ filtered: readonly SearchFiltered[] }>();
const JUDGES = { decision: 'a decision model', llm: 'an LLM' } as const satisfies Record<SearchFiltered['by'], string>;
const dropped = computed(() => props.filtered.flatMap((f) => f.dropped.map((d) => ({ ...d, by: f.by }))));
const failures = computed(() => props.filtered.flatMap((f) => (f.failed === undefined ? [] : [f.failed])));
const judges = computed(() => [...new Set(props.filtered.map((f) => JUDGES[f.by]))].join(' and '));
</script>

<template>
  <details v-if="dropped.length > 0 || failures.length > 0" class="left-out" data-testid="context-left-out">
    <summary>Left out by the search decision ({{ dropped.length }})</summary>
    <p class="about">The admin's search decision ({{ judges }}) judged the matches and left these out of the list.</p>
    <p v-for="failure in failures" :key="failure" class="failed" data-testid="context-left-out-failed">{{ failure }}</p>
    <ul v-if="dropped.length > 0">
      <li v-for="item in dropped" :key="item.name" data-testid="context-left-out-item" :data-context="item.name">
        <RouterLink :to="links.contextItem(item.name)"><code>{{ item.name }}</code></RouterLink>
        <span v-if="item.note !== undefined" class="note">{{ item.note }}</span>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.left-out { padding: var(--space-2) var(--space-3); border: 1px dashed var(--border); border-radius: var(--radius-lg); color: var(--text-dim); font-size: var(--text-sm); min-width: 0; }
summary { cursor: pointer; font-weight: var(--weight-medium); }
.about, .failed { margin: var(--space-2) 0 0; font-size: var(--text-xs); }
.failed { color: var(--warn); }
ul { display: grid; gap: var(--space-1); margin: var(--space-2) 0 0; padding: 0; list-style: none; }
li { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-2); min-width: 0; }
code { overflow-wrap: anywhere; }
.note { color: var(--text-faint); font-size: var(--text-xs); }
</style>
