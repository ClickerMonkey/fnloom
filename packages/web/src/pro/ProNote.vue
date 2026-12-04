<script setup lang="ts">
/**
 * A note on an existing page about the feature fnloom Pro adds there (`place: { kind: 'note', page }` in the catalog):
 * its name, what it does, and a link to fnloom.com. It shows only while no extension brings that feature, and closing
 * it hides it in this browser for good (`dismissed.ts`).
 */
import { computed } from 'vue';
import { useExtensions } from '../extensions/inject.ts';
import { UiIconButton } from '../ui/index.ts';
import { EDITIONS, type NotePage } from './catalog.ts';
import { useDismissed } from './dismissed.ts';
import { missingNote } from './missing.ts';
import ProLink from './ProLink.vue';

const props = defineProps<{ page: NotePage }>();
const extensions = useExtensions();
const dismissed = useDismissed();
const feature = computed(() => {
  const found = missingNote(extensions, props.page);
  return found === undefined || dismissed.has(found.id) ? undefined : found;
});
const where = computed(() => (feature.value === undefined ? '' : `${feature.value.status === 'coming' ? 'Coming to' : 'With'} ${EDITIONS[feature.value.edition].name}`));
</script>

<template>
  <aside v-if="feature" class="pro-note" data-testid="pro-note" :data-feature="feature.id" :aria-label="feature.name">
    <div class="text">
      <p class="head"><strong>{{ feature.headline ?? feature.name }}</strong><span class="where"> · {{ where }}</span></p>
      <p class="does">{{ feature.does }}</p>
      <ProLink :edition="feature.edition" quiet />
    </div>
    <UiIconButton icon="x" size="sm" :label="`Hide the note about ${feature.name}`" data-testid="pro-note-close" @click="dismissed.dismiss(feature.id)" />
  </aside>
</template>

<style scoped>
.pro-note {
  display: flex; align-items: flex-start; gap: var(--space-3); min-width: 0; padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4);
  border: 1px dashed var(--border-strong); border-radius: var(--radius); background: var(--surface); font-size: var(--text-sm);
}
.text { display: grid; gap: 2px; flex: 1; min-width: 0; justify-items: start; }
.head, .does { margin: 0; }
.head strong { font-weight: var(--weight-medium); }
.where { color: var(--text-dim); }
.does { color: var(--text-dim); margin-bottom: var(--space-1); }
</style>
