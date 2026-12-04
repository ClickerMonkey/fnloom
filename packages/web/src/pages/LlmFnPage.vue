<script setup lang="ts">
/**
 * A saved llm fn's page, for everyone signed in: new (`/llm-fns/new`) or one opened by name (`/llm-fns/hub/<name>`),
 * read from the hub (`llmFnGet`: its spec, and whether this person may change it, its owner or an admin) and drawn by
 * `LlmFnEditor`, read-only for anyone else. A new one, once saved, moves to its own address so a refresh keeps it.
 */
import { QualifiedName, type LlmFnSpec } from '@fnloom/core';
import { computed, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppPage from '../app/AppPage.vue';
import { links, ROUTES } from '../app/routes.ts';
import LoadState from '../admin/components/LoadState.vue';
import LlmFnEditor from '../fns/components/LlmFnEditor.vue';
import { useFnModal } from '../fns/state/fn-modal.ts';
import { useStores } from '../state/stores.ts';
import { UiButton } from '../ui/index.ts';

const { llmFns } = useStores();
const route = useRoute();
const router = useRouter();
const fnModal = useFnModal();

/** The fn opened, or undefined on the new page. */
const name = computed(() => {
  if (route.name !== ROUTES.llmFn) { return undefined; }
  const parsed = QualifiedName.safeParse(`${String(route.params['system'])}/${String(route.params['fn'])}`);
  return parsed.success ? parsed.data : undefined;
});
const spec = shallowRef<LlmFnSpec | undefined>(undefined);
const editable = shallowRef(true);
const loading = shallowRef(false);
const problem = shallowRef('');

async function load(fn: QualifiedName | undefined): Promise<void> {
  spec.value = undefined;
  problem.value = '';
  editable.value = true;
  if (fn === undefined) { return; }
  loading.value = true;
  const opened = await llmFns.get(fn);
  if (name.value !== fn) { return; }
  loading.value = false;
  if (opened.ok) { spec.value = opened.value.spec; editable.value = opened.value.editable; } else { problem.value = opened.problem; }
}
watch(name, (fn) => { void load(fn); }, { immediate: true });

const title = computed(() => (name.value === undefined ? 'New llm fn' : name.value));
const description = computed(() => (name.value === undefined
  ? 'A fn that asks a model: its args, its prompt, the fns it may call and what it answers.'
  : spec.value?.description ?? ''));

function saved(fn: QualifiedName, created: boolean): void {
  if (created || name.value !== fn) { void router.replace(links.llmFn(fn)); }
}
</script>

<template>
  <AppPage :title="title" :description="description" width="readable" keep-title>
    <template v-if="name" #actions>
      <UiButton variant="ghost" icon="fn" data-testid="llm-fn-about" @click="name && fnModal?.open(name)">About this fn</UiButton>
    </template>
    <LlmFnEditor v-if="name === undefined" @saved="saved" />
    <LoadState v-else :loading="loading" :problem="problem" :ready="spec !== undefined" :empty="false" :lines="8" @retry="load(name)">
      <LlmFnEditor v-if="spec" :initial="spec" :editable="editable" @saved="saved" />
    </LoadState>
  </AppPage>
</template>
