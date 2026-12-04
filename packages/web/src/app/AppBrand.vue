<script setup lang="ts">
/** The fnloom mark ("fn" woven through a loom's threads) and, unless `markOnly`, the hub's display name. */
import { MARK_COLORS, MARK_INNER } from './mark.ts';

withDefaults(defineProps<{
  /** The hub's display name (`IdentityStore.name`). */
  name: string;
  markOnly?: boolean;
  size?: number;
}>(), { markOnly: false, size: 28 });

/** The mark's tile: fixed colours, since its threads cross the "fn" over gaps drawn in the tile's colour. */
const tile = `<rect width="32" height="32" rx="7" fill="${MARK_COLORS.accent}"/>`;
</script>

<template>
  <span class="brand" :title="markOnly ? name : undefined">
    <!-- eslint-disable-next-line vue/no-v-html -- MARK_INNER is the generated mark, a constant -->
    <svg class="mark" :width="size" :height="size" viewBox="0 0 32 32" aria-hidden="true" v-html="tile + MARK_INNER" />
    <span v-if="!markOnly" class="name" data-testid="brand-name">{{ name }}</span>
  </span>
</template>

<style scoped>
.brand { display: inline-flex; align-items: center; gap: var(--space-2); min-width: 0; }
.mark { flex: none; }
.name { overflow: hidden; text-overflow: ellipsis; font-weight: var(--weight-strong); font-size: var(--text-lg); letter-spacing: -0.02em; white-space: nowrap; }
</style>
