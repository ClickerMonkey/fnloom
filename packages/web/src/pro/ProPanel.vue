<script setup lang="ts">
/**
 * A locked page or tab, where a feature fnloom Pro (or Enterprise) adds would be: its name, what it does, which edition
 * has it (and whether it is still coming), and a link to that edition's page on fnloom.com. `also` lists more of the
 * edition's features that belong with it.
 */
import { computed } from 'vue';
import { UiBadge, UiIcon } from '../ui/index.ts';
import { EDITIONS, type ProFeature } from './catalog.ts';
import ProLink from './ProLink.vue';

const props = withDefaults(defineProps<{ feature: ProFeature; also?: readonly ProFeature[] }>(), { also: () => [] });
const edition = computed(() => EDITIONS[props.feature.edition]);
</script>

<template>
  <section class="pro-panel" data-testid="pro-panel" :data-feature="feature.id" :aria-labelledby="`pro-${feature.id}-title`">
    <span class="mark"><UiIcon :name="feature.icon" :size="22" /></span>
    <div class="badges">
      <UiBadge tone="accent">{{ edition.name }}</UiBadge>
      <UiBadge v-if="feature.status === 'coming'">Coming soon</UiBadge>
    </div>
    <h2 :id="`pro-${feature.id}-title`" class="title">{{ feature.headline ?? feature.name }}</h2>
    <p class="does">{{ feature.does }}</p>
    <ul v-if="also.length > 0" class="also" data-testid="pro-also">
      <li v-for="other in also" :key="other.id">
        <UiIcon :name="other.icon" :size="16" class="also-icon" />
        <span><strong>{{ other.name }}</strong><span v-if="other.status === 'coming'" class="soon"> (coming soon)</span>. {{ other.does }}</span>
      </li>
    </ul>
    <div class="actions">
      <ProLink :edition="feature.edition" />
    </div>
    <p class="line">{{ edition.line }}</p>
  </section>
</template>

<style scoped>
.pro-panel {
  display: grid; justify-items: center; gap: var(--space-2); max-width: 520px; margin: var(--space-5) auto 0; padding: var(--space-6) var(--space-5);
  border: 1px dashed var(--border-strong); border-radius: var(--radius-lg); background: var(--surface); text-align: center;
  animation: ui-rise-in var(--slow) var(--ease);
}
.mark { display: grid; place-items: center; width: 48px; height: 48px; margin-bottom: var(--space-1); border-radius: var(--radius-lg); background: var(--accent-soft); color: var(--accent); }
.badges { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); }
.title { margin: 0; font-size: var(--text-lg); font-weight: var(--weight-strong); }
.does { margin: 0; color: var(--text-dim); }
.also { display: grid; gap: var(--space-2); width: 100%; margin: var(--space-2) 0 0; padding: var(--space-3) 0 0; border-top: 1px solid var(--border); list-style: none; text-align: left; font-size: var(--text-sm); color: var(--text-dim); }
.also li { display: grid; grid-template-columns: 16px 1fr; gap: var(--space-2); align-items: start; }
.also strong { color: var(--text); font-weight: var(--weight-medium); }
.also-icon { margin-top: 2px; color: var(--accent); }
.actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); margin-top: var(--space-3); }
.line { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
@media (max-width: 759.98px) { .pro-panel { padding: var(--space-5) var(--space-4); } }
</style>
