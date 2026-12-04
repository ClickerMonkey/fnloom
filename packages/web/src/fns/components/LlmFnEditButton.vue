<script setup lang="ts">
/**
 * Edit (or View, for someone who may not change it) on a fn that is a saved llm fn: shown only for a `hub/llm` fn the
 * hub says is a saved one (`llmFnGet`, asked once per fn), and opening its page. The fn page and the fn modal show it.
 */
import { LLM_FN_KIND, type QualifiedName } from '@fnloom/core';
import { ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { links } from '../../app/routes.ts';
import { useStoresIfAny } from '../../state/stores.ts';
import { UiButton } from '../../ui/index.ts';

const props = withDefaults(defineProps<{
  fn: QualifiedName;
  /** The fn's kind, when known: only `hub/llm` fns are asked about. */
  kind: string | undefined;
  size?: 'sm' | 'md';
}>(), { size: 'md' });

const llmFns = useStoresIfAny()?.llmFns;
const router = useRouter();
/** Whether it is a saved llm fn, and editable; undefined when it isn't one (or not yet known). */
const saved = ref<{ readonly editable: boolean } | undefined>(undefined);

watch(() => [props.fn, props.kind] as const, async ([fn, kind]) => {
  saved.value = undefined;
  if (kind !== LLM_FN_KIND || llmFns === undefined) { return; }
  const known = await llmFns.savedOf(fn);
  if (props.fn === fn) { saved.value = known; }
}, { immediate: true });
</script>

<template>
  <UiButton
    v-if="saved" :size="size" variant="secondary" :icon="saved.editable ? 'edit' : 'eye'" data-testid="llm-fn-edit" :data-editable="saved.editable"
    @click="router.push(links.llmFn(fn))"
  >
    {{ saved.editable ? 'Edit' : 'View prompt' }}
  </UiButton>
</template>
