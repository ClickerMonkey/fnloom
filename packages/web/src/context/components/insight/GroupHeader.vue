<script setup lang="ts">
/**
 * The head of the group shown on the Context page: its place in the tree (each step a link), its owner and the
 * person's level in it, and the "Just this group" switch (off: the group and every group under it, each row naming its
 * group; on: only the items whose home is this group), remembered per person. Every group has no switch.
 */
import type { ContextGroupView } from '@fnloom/core';
import { UiBadge, UiSwitch } from '../../../ui/index.ts';
import { LEVEL_WORDS } from '../../logic/groups.ts';

defineProps<{ group: ContextGroupView | undefined; groups: readonly ContextGroupView[]; ownerName: string }>();
const just = defineModel<boolean>('just', { required: true });
const emit = defineEmits<{ select: [group: string] }>();
</script>

<template>
  <header class="group-head" data-testid="group-head">
    <nav class="crumbs" aria-label="Where this group is">
      <button type="button" class="crumb" data-testid="crumb-all" @click="emit('select', '')">Every group</button>
      <template v-if="group">
        <template v-for="(name, i) in group.path" :key="i">
          <span class="sep" aria-hidden="true">›</span>
          <span v-if="i === group.path.length - 1" class="here">{{ name }}</span>
          <button v-else type="button" class="crumb" @click="emit('select', groups.find((one) => one.path.join('\u0000') === group!.path.slice(0, i + 1).join('\u0000'))?.id ?? '')">{{ name }}</button>
        </template>
      </template>
    </nav>
    <div v-if="group" class="facts">
      <span class="dim">Owner {{ ownerName }}</span>
      <UiBadge :tone="group.level === 'manage' ? 'accent' : 'neutral'" :title="LEVEL_WORDS[group.level].about">{{ LEVEL_WORDS[group.level].label }}</UiBadge>
      <span v-if="group.about" class="dim about">{{ group.about }}</span>
      <UiSwitch v-model="just" class="just" label="Just this group" description="Only items whose home is this group, not the groups under it." data-testid="just-this-group" />
    </div>
    <p v-else class="dim">Every group you can see, together.</p>
  </header>
</template>

<style scoped>
.group-head { display: grid; gap: var(--space-2); min-width: 0; }
.crumbs { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1); font-size: var(--text-lg, 1.15rem); font-weight: var(--weight-strong); }
.crumb { padding: 0; border: 0; background: none; color: var(--accent); font: inherit; cursor: pointer; }
.crumb:hover { text-decoration: underline; }
.sep { color: var(--text-faint); }
.facts { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.about { flex: 1; min-width: 200px; }
.just { margin-left: auto; }
</style>
