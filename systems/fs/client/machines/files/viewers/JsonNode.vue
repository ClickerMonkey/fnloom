<script setup lang="ts">
/** One value of a JSON tree: objects and lists fold (the first two levels start open), the rest are coloured by kind. */
import { computed, ref } from 'vue';

defineOptions({ name: 'JsonNode' });
const props = defineProps<{ name?: string | undefined; value: unknown; depth: number }>();
const open = ref(props.depth < 2);
const children = computed<Array<[string, unknown]>>(() => {
  const v = props.value;
  if (Array.isArray(v)) { return v.map((item, i): [string, unknown] => [String(i), item]); }
  if (v !== null && typeof v === 'object') { return Object.entries(v); }
  return [];
});
const branch = computed(() => props.value !== null && typeof props.value === 'object');
const summary = computed(() => (Array.isArray(props.value) ? `[${children.value.length}]` : `{${children.value.length}}`));
const leaf = computed(() => {
  const v = props.value;
  if (typeof v === 'string') { return { kind: 'string', text: JSON.stringify(v) }; }
  if (typeof v === 'number') { return { kind: 'number', text: String(v) }; }
  if (typeof v === 'boolean' || v === null) { return { kind: 'literal', text: String(v) }; }
  return { kind: 'plain', text: '' };
});
</script>

<template>
  <li class="node">
    <button v-if="branch" type="button" class="toggle" :aria-expanded="open" @click="open = !open">
      <span class="twist" aria-hidden="true">{{ open ? '▾' : '▸' }}</span><span v-if="name !== undefined" class="key">{{ name }}:</span> <span class="dim">{{ summary }}</span>
    </button>
    <span v-else class="leaf"><span v-if="name !== undefined" class="key">{{ name }}:</span> <span :class="`tok-${leaf.kind}`">{{ leaf.text }}</span></span>
    <ul v-if="branch && open" class="kids">
      <JsonNode v-for="[key, child] in children" :key="key" :name="key" :value="child" :depth="depth + 1" />
    </ul>
  </li>
</template>

<style scoped>
.node, .kids { list-style: none; margin: 0; padding: 0; }
.kids { padding-left: 16px; border-left: 1px dotted var(--border); margin-left: 5px; }
.toggle { padding: 0; border: 0; background: none; color: var(--text); font: inherit; cursor: pointer; text-align: left; }
.twist { display: inline-block; width: 12px; color: var(--text-dim); }
.key { color: var(--accent); }
.dim { color: var(--text-dim); }
.leaf { padding-left: 12px; overflow-wrap: anywhere; }
</style>
