<script setup lang="ts">
/**
 * The Activity tab: what happened in the group shown over the last 30 days, newest first: items added, edited, moved,
 * merged or reverted (by a person or their agent), proposals made and decided, tests and agents' searches and crawls,
 * imports and syncs, and answer feedback. A person who doesn't manage the group sees their own.
 */
import type { ContextActivityKind, ContextScopeQuery } from '@fnloom/core';
import { computed, ref, watch } from 'vue';
import LoadState from '../../../admin/components/LoadState.vue';
import { links } from '../../../app/routes.ts';
import { useActorNames } from '../../../state/actor-names.ts';
import { useStores } from '../../../state/stores.ts';
import { UiBadge, UiSegmented } from '../../../ui/index.ts';
import { money } from '../../logic/insight.ts';

const props = defineProps<{ scope: ContextScopeQuery }>();
const { contextInsight: insight, chat } = useStores();
const kind = ref<'all' | ContextActivityKind>('all');
watch(() => JSON.stringify(props.scope), () => { void insight.loadActivity(props.scope); }, { immediate: true });
const entries = computed(() => (insight.activity.value.value?.entries ?? []).filter((entry) => kind.value === 'all' || entry.kind === kind.value));
const { nameOf } = useActorNames(chat.pickers.source('person'), () => [...new Set(entries.value.flatMap((entry) => (entry.by === undefined ? [] : [entry.by])))]);
const KIND_WORDS: Record<ContextActivityKind, string> = { change: 'Change', proposal: 'Proposal', trace: 'Search', receipt: 'Import', feedback: 'Feedback', test: 'Test' };
const day = (at: number): string => new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
</script>

<template>
  <div class="activity" data-testid="context-activity">
    <UiSegmented
      v-model="kind" label="Show"
      :options="[{ value: 'all', label: 'Everything' }, { value: 'change', label: 'Changes' }, { value: 'proposal', label: 'Proposals' }, { value: 'trace', label: 'Searches' }, { value: 'receipt', label: 'Imports' }, { value: 'feedback', label: 'Feedback' }]"
    />
    <LoadState
      :loading="insight.activity.loading.value && !insight.activity.value.value" :problem="insight.activity.problem.value" :ready="insight.activity.value.value !== undefined"
      :empty="entries.length === 0" empty-title="Nothing yet" empty-body="Changes, proposals, searches and imports in this group show here." empty-icon="clock" @retry="insight.loadActivity(scope)"
    >
      <ol class="entries">
        <li v-for="(entry, i) in entries" :key="entry.id" class="entry" data-testid="activity-entry" :data-kind="entry.kind">
          <h4 v-if="i === 0 || day(entries[i - 1]!.at) !== day(entry.at)" class="day">{{ day(entry.at) }}</h4>
          <div class="line">
            <UiBadge :tone="entry.kind === 'feedback' ? 'warn' : entry.kind === 'proposal' ? 'accent' : 'neutral'">{{ KIND_WORDS[entry.kind] }}</UiBadge>
            <span>
              <strong>{{ entry.by === undefined ? 'Someone' : nameOf(entry.by) }}</strong><template v-if="entry.run">’s agent</template> {{ entry.what }}
              <RouterLink v-if="entry.item" :to="links.contextItem(entry.item)">{{ entry.item }}</RouterLink>
            </span>
            <span class="dim">{{ new Date(entry.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) }}<template v-if="entry.cost"> · {{ money(entry.cost) }}</template></span>
          </div>
          <p v-if="entry.detail" class="detail">{{ entry.detail }}</p>
        </li>
      </ol>
      <p v-if="insight.activity.value.value?.more" class="dim">Showing the newest {{ entries.length }}.</p>
    </LoadState>
  </div>
</template>

<style scoped>
.activity { display: grid; gap: var(--space-3); min-width: 0; }
.entries { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.entry { min-width: 0; }
.day { margin: var(--space-3) 0 var(--space-1); color: var(--text-dim); font-size: var(--text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
.line { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1) var(--space-2); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.detail { margin: 2px 0 0; color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
