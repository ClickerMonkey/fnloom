<script setup lang="ts">
/**
 * Review's proposals: the changes waiting for this person to decide (in groups
 * they manage, or about their own items), grouped by kind, each a `ProposalCard`; "Also the ones I made" shows their
 * own proposals waiting for someone else. Deciding is emitted for the page to do.
 */
import type { ContextDecideArgs, ContextProposalsPage } from '@fnloom/core';
import { computed } from 'vue';
import LoadState from '../../admin/components/LoadState.vue';
import { UiSwitch } from '../../ui/index.ts';
import { byKind, KIND_WORDS } from '../logic/proposals.ts';
import ProposalCard from './ProposalCard.vue';

const props = withDefaults(defineProps<{
  page: ContextProposalsPage | undefined;
  loading: boolean;
  problem: string;
  now: number;
  /** The proposal being decided, so only its buttons spin. */
  busyId?: string;
  nameOf?: (actor: string) => string;
}>(), { busyId: '', nameOf: (actor: string) => actor });
const mine = defineModel<boolean>('mine', { required: true });
const emit = defineEmits<{ retry: []; decide: [args: ContextDecideArgs] }>();

const sections = computed(() => byKind(props.page?.items ?? []));
const others = computed({ get: () => !mine.value, set: (value: boolean) => { mine.value = !value; } });
</script>

<template>
  <section class="proposals" data-testid="context-proposals">
    <div class="head">
      <h2>Proposed changes</h2>
      <UiSwitch v-model="others" label="Also the ones I made" data-testid="proposals-mine" />
    </div>
    <LoadState
      :loading="loading && page === undefined" :problem="problem" :ready="page !== undefined" :empty="sections.length === 0" empty-icon="check" :lines="3"
      empty-title="No proposals" empty-body="Edits, merges, splits, links and moves others or the sweep propose for what you decide show here." @retry="emit('retry')"
    >
      <div v-for="section in sections" :key="section.kind" class="section" data-testid="proposals-section" :data-kind="section.kind">
        <h3>{{ KIND_WORDS[section.kind].label }} <span class="count">{{ section.items.length }}</span></h3>
        <p class="about">{{ KIND_WORDS[section.kind].about }}</p>
        <ProposalCard
          v-for="proposal in section.items" :key="proposal.id" :proposal="proposal" :now="now" :busy="busyId === proposal.id" :name-of="nameOf"
          @decide="emit('decide', $event)"
        />
      </div>
    </LoadState>
  </section>
</template>

<style scoped>
.proposals, .section { display: grid; gap: var(--space-2); }
.head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-2); }
h2 { margin: 0; font-size: var(--text-md, 1rem); }
h3 { margin: var(--space-2) 0 0; font-size: var(--text-sm); }
.count { color: var(--text-faint); font-weight: var(--weight-normal, 400); }
.about { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
</style>
