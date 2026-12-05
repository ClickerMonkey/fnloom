<script setup lang="ts">
/** The link to an edition's page on fnloom.com, opening in a new tab: a button's look (`primary`), or a quiet text link. */
import { UiIcon } from '../ui/index.ts';
import { EDITIONS, type Edition } from './catalog.ts';

withDefaults(defineProps<{ edition: Edition; quiet?: boolean }>(), { quiet: false });
</script>

<template>
  <a
    class="pro-link" :class="{ quiet }" :href="EDITIONS[edition].link" target="_blank" rel="noopener noreferrer"
    data-testid="pro-link" :data-edition="edition"
  >
    <span>{{ EDITIONS[edition].action }}</span>
    <UiIcon name="external" :size="quiet ? 14 : 16" />
  </a>
</template>

<style scoped>
.pro-link {
  display: inline-flex; align-items: center; gap: var(--space-2); height: var(--control); padding: 0 var(--space-4); border-radius: var(--radius);
  background: var(--accent); color: var(--on-accent); box-shadow: var(--shadow-sm); font-size: var(--text-md); font-weight: var(--weight-medium);
  white-space: nowrap; text-decoration: none; transition: background-color var(--fast) var(--ease);
}
.pro-link:hover { background: var(--accent-hover); color: var(--on-accent); text-decoration: none; }
.pro-link:focus-visible { outline: none; box-shadow: var(--ring); }
.pro-link.quiet { height: auto; padding: 0; background: none; box-shadow: none; color: var(--accent); font-size: var(--text-sm); gap: 4px; }
.pro-link.quiet:hover { background: none; color: var(--accent-hover); text-decoration: underline; }
</style>
