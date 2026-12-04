<script setup lang="ts">
/**
 * My fns (`/my-fns`), for everyone: the fns the signed-in person saved (llm fns, code fns, api fns, queries, forms),
 * newest change first, narrowed by words. Each shows its kind, what it does, who may use it and whether it can run now
 * (with why not, such as a host waiting for an admin); its name opens its page (the fn modal), and an llm fn has Edit,
 * to its editor. New llm fn starts one; the other kinds are made and changed by asking in the chat, since they have no
 * page of their own.
 */
import type { MyFn } from '@fnloom/core';
import { computed, onMounted, ref, shallowRef } from 'vue';
import { useRouter } from 'vue-router';
import AppPage from '../app/AppPage.vue';
import { links, ROUTES } from '../app/routes.ts';
import { useRouteQuery } from '../app/url.ts';
import LoadState from '../admin/components/LoadState.vue';
import { editsOnPage, kindWords, matchingFns, visibilityWords } from '../fns/logic/my-fns.ts';
import { useFnModal } from '../fns/state/fn-modal.ts';
import { useStores } from '../state/stores.ts';
import { UiBadge, UiButton, UiInput, relativeTime } from '../ui/index.ts';

const { llmFns } = useStores();
const router = useRouter();
const fnModal = useFnModal();
const query = useRouteQuery(ROUTES.myFns);
const words = query.draft('q');

const fns = shallowRef<readonly MyFn[]>([]);
const loading = ref(false);
const loaded = ref(false);
const problem = ref('');
async function load(): Promise<void> {
  loading.value = true;
  const mine = await llmFns.mine();
  loading.value = false;
  if (!mine.ok) { problem.value = mine.problem; return; }
  problem.value = '';
  fns.value = mine.value;
  loaded.value = true;
}
onMounted(() => { void load(); });

const shown = computed(() => matchingFns(fns.value, words.value.value));
const now = Date.now();
</script>

<template>
  <AppPage title="My fns" description="The fns you saved: llm fns, code fns and api fns. Ask in the chat to make or change a code fn or an api fn." keep-title>
    <template #actions>
      <UiButton variant="primary" icon="plus" data-testid="my-fns-new-llm" @click="router.push(links.newLlmFn())">New llm fn</UiButton>
    </template>
    <div class="my-fns" data-testid="my-fns">
      <UiInput v-if="fns.length > 0" v-model="words.draft.value" type="search" label="Search" hide-label placeholder="Search your fns" icon="search" size="sm" clearable />
      <LoadState
        :loading="loading && !loaded" :problem="problem" :ready="loaded" :empty="shown.length === 0" empty-icon="fn"
        :empty-title="fns.length === 0 ? 'You haven’t saved any fns yet' : 'No fns match'"
        :empty-body="fns.length === 0 ? 'Make an llm fn here, or ask in the chat for a code fn or an api fn.' : 'Try other words.'" @retry="load"
      >
        <ul class="list">
          <li v-for="fn in shown" :key="fn.name" class="row" :data-my-fn="fn.name">
            <div class="main">
              <button type="button" class="name" data-testid="my-fn-open" @click="fnModal?.open(fn.name)"><code>{{ fn.name }}</code></button>
              <span v-if="fn.description" class="description">{{ fn.description }}</span>
              <span class="facts">
                <UiBadge tone="accent">{{ kindWords(fn.kind) }}</UiBadge>
                <span>{{ visibilityWords(fn) }}</span>
                <span>Changed {{ relativeTime(fn.updatedAt, now) }}</span>
              </span>
              <span v-if="!fn.available" class="blocked" data-testid="my-fn-blocked">{{ fn.blocked ?? 'It can’t run now.' }}</span>
            </div>
            <div class="tools">
              <UiBadge v-if="!fn.available" tone="warn">Unavailable</UiBadge>
              <UiButton v-if="editsOnPage(fn)" size="sm" variant="secondary" icon="edit" data-testid="my-fn-edit" @click="router.push(links.llmFn(fn.name))">Edit</UiButton>
            </div>
          </li>
        </ul>
      </LoadState>
    </div>
  </AppPage>
</template>

<style scoped>
.my-fns { display: grid; gap: var(--space-4); }
.list { display: grid; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); list-style: none; overflow: hidden; }
.row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--space-3); align-items: start; padding: var(--space-3) var(--space-4); }
.row + .row { border-top: 1px solid var(--border); }
.main { display: grid; gap: var(--space-1); min-width: 0; }
.name { justify-self: start; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: var(--text-sm); font-weight: 600; text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.name:hover { text-decoration: underline; }
.description { color: var(--text-dim); font-size: var(--text-sm); }
.facts { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); align-items: center; color: var(--text-faint); font-size: var(--text-xs); }
.blocked { color: var(--warn); font-size: var(--text-sm); }
.tools { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; justify-content: flex-end; }
@media (max-width: 640px) {
  .row { grid-template-columns: minmax(0, 1fr); }
  .tools { justify-content: flex-start; }
}
</style>
