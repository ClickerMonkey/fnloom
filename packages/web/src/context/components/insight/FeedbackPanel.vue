<script setup lang="ts">
/**
 * Review's answer feedback: chat answers someone found unhelpful that used this group's context, each with the items
 * it used, waiting for a manager to look at them (fix, hide or merge an item, then mark it looked at). Beside it, the
 * place where duplicates across sources will wait once sources exist, and how many items are past their date.
 */
import type { ContextScopeQuery } from '@fnloom/core';
import { computed, watch } from 'vue';
import { links } from '../../../app/routes.ts';
import { useActorNames } from '../../../state/actor-names.ts';
import { useStores } from '../../../state/stores.ts';
import { UiButton } from '../../../ui/index.ts';

const props = defineProps<{ scope: ContextScopeQuery }>();
const { contextInsight: insight, chat, toasts } = useStores();
watch(() => JSON.stringify(props.scope), () => { void insight.loadFeedback(props.scope); void insight.loadHealth(props.scope, true); }, { immediate: true });
const votes = computed(() => insight.feedback.value.value?.items ?? []);
const { nameOf } = useActorNames(chat.pickers.source('person'), () => votes.value.map((vote) => vote.by));
const health = computed(() => insight.health.value.value);

async function done(id: (typeof votes.value)[number]['id']): Promise<void> {
  const result = await insight.reviewed(id, props.scope);
  if (!result.ok) { toasts.error("Couldn't clear that", result.problem); }
}
</script>

<template>
  <section class="panel" data-testid="review-feedback">
    <h3 class="title">Answers found unhelpful</h3>
    <p v-if="votes.length === 0" class="dim">No unhelpful answers used this context. A thumbs down on a chat answer lists the items it used here.</p>
    <ul v-else class="votes">
      <li v-for="vote in votes" :key="vote.id" class="vote" data-testid="feedback-entry">
        <div class="line">
          <strong>{{ nameOf(vote.by) }}</strong><span class="dim">found an answer unhelpful · {{ new Date(vote.at).toLocaleString() }}</span>
          <UiButton size="sm" variant="ghost" icon="check" :loading="insight.voting.busy.value" @click="done(vote.id)">Looked at</UiButton>
        </div>
        <p v-if="vote.note" class="note">“{{ vote.note }}”</p>
        <span class="dim">Used: <template v-for="(item, i) in vote.items" :key="item"><RouterLink :to="links.contextItem(item)">{{ item }}</RouterLink>{{ i < vote.items.length - 1 ? ', ' : '' }}</template><template v-if="vote.items.length === 0">no context items</template></span>
      </li>
    </ul>
  </section>
  <section class="panel" data-testid="review-cross-source">
    <h3 class="title">Duplicates across sources</h3>
    <p class="dim">When this group imports from sources, items that say the same as an item from another source wait here, with a rule to prefer one source.</p>
    <p v-for="pair in health?.crossSource ?? []" :key="`${pair.a}-${pair.b}`" class="dim">{{ pair.a }} and {{ pair.b }}: {{ pair.why }}</p>
  </section>
  <section v-if="health" class="panel" data-testid="review-due">
    <h3 class="title">Freshness</h3>
    <p class="dim">{{ health.due }} items are past their date · {{ health.old }} unchanged for half a year · {{ health.unused }} unused in 90 days · {{ health.stale }} need their wording again.</p>
  </section>
</template>

<style scoped>
.panel { display: grid; gap: var(--space-2); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
.title { margin: 0; font-size: var(--text-sm); font-weight: var(--weight-strong); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.votes { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.vote { display: grid; gap: 2px; padding: var(--space-2); border: 1px solid var(--border); border-radius: var(--radius); }
.line { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.note { margin: 0; font-style: italic; }
</style>
