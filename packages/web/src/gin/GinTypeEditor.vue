<script setup lang="ts">
/**
 * A gin type made by hand (the llm fn page's args and answer): each field's name, kind, whether it is optional and
 * its docs, with nested objects and lists, an enum's values and a number's range. The plainer cousin of the type
 * view's editing mode: the same tree (`GinTypeNode`, `simple`), fewer kinds (`kinds`, the everyday ones by default),
 * and an object root that stays an object when `objectRoot` is set (args are always an object of named args). Every
 * change is checked by gin as it is made; each one gin accepts is emitted as the new definition
 * (`update:modelValue`), and `problems` says what stops one from being accepted (two fields of one name, an empty enum).
 */
import type { GinTypeDef } from '@fnloom/core';
import { g } from '@fnloom/sdk';
import { computed, inject, watch } from 'vue';
import { UiBanner } from '../ui/index.ts';
import GinTypeNode from './components/GinTypeNode.vue';
import { EVERYDAY_KINDS, type PickableKind, type TypeShape } from './logic/typedef.ts';
import { TypeEditor } from './state.ts';
import { GIN_TYPES, LOCAL_TYPES } from './types.ts';

const props = withDefaults(defineProps<{
  modelValue: GinTypeDef | undefined;
  /** What the type is (`Args`, `Answer`), for labels. */
  label?: string;
  /** The root is always an object (an args type): its kind can't be changed. */
  objectRoot?: boolean;
  /** The kinds offered. */
  kinds?: readonly PickableKind[];
  readonly?: boolean;
}>(), { label: 'Type', objectRoot: false, kinds: () => EVERYDAY_KINDS, readonly: false });

const emit = defineEmits<{ 'update:modelValue': [def: GinTypeDef]; problems: [problems: readonly string[]] }>();
const types = inject(GIN_TYPES, LOCAL_TYPES);

/** The definition shown when none is given: an object with no fields, or text. */
const start = (def: GinTypeDef | undefined): GinTypeDef => def ?? (props.objectRoot ? { name: 'obj', props: {} } : { name: 'text' });
const editor = new TypeEditor(start(props.modelValue), g, types);

async function load(def: GinTypeDef | undefined): Promise<void> {
  if (def !== undefined && await types.need([def]) && def === props.modelValue) { editor.read(def); }
}
void load(props.modelValue);
watch(() => props.modelValue, (def) => { editor.accept(start(def)); void load(def); });

const checked = computed(() => editor.checked.value);
const problems = computed(() => (checked.value?.ok === false ? checked.value.problems : []));
const code = computed(() => (checked.value?.ok === true ? checked.value.code : ''));
/** Problems as one line each, with where they are. */
const lines = computed(() => problems.value.map((p) => (p.path === '' ? p.message : `${p.path}: ${p.message}`)));
watch(lines, (next) => { emit('problems', next); }, { immediate: true });

function update(shape: TypeShape): void {
  const changed = editor.update(shape);
  if (changed !== undefined) { emit('update:modelValue', changed.def); }
}
</script>

<template>
  <div class="gin-type-editor" :data-readonly="readonly" data-testid="gin-type-editor">
    <GinTypeNode
      v-if="editor.shape.value" :shape="editor.shape.value" :readonly="readonly" :label="label" :problems="problems" :kinds="kinds" :lock-kind="objectRoot" simple
      @update="update"
    />
    <p v-else class="dim">{{ editor.unreadable.value || 'No type.' }}</p>
    <UiBanner v-for="message in problems.filter((p) => p.path === '').map((p) => p.message)" :key="message" tone="danger">{{ message }}</UiBanner>
    <code v-if="code !== ''" class="code" data-testid="gin-type-editor-code">{{ code }}</code>
  </div>
</template>

<style scoped>
.gin-type-editor { display: grid; gap: var(--space-2); min-width: 0; container-type: inline-size; }
.code { min-width: 0; padding: var(--space-1) var(--space-2); border-radius: var(--radius); background: var(--code-bg); color: var(--text-dim); font: var(--text-xs) var(--mono); overflow-wrap: anywhere; }
.dim { margin: 0; color: var(--text-faint); }
</style>
