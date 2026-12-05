<script setup lang="ts">
/**
 * Every feature fnloom Pro and Enterprise add that this hub lacks, in one quiet card (Settings › Hub, admins): each
 * one's name and what it does, under its edition with a link to that edition's page. With nothing missing it draws
 * nothing.
 */
import { computed } from 'vue';
import { useExtensions } from '../extensions/inject.ts';
import { UiBadge, UiCard, UiIcon } from '../ui/index.ts';
import { EDITIONS, type Edition } from './catalog.ts';
import { missingFeatures } from './missing.ts';
import ProLink from './ProLink.vue';

const extensions = useExtensions();
const missing = computed(() => missingFeatures(extensions));
const editions = computed(() => (['pro', 'enterprise'] as const satisfies readonly Edition[])
  .map((edition) => ({ edition, info: EDITIONS[edition], features: missing.value.filter((feature) => feature.edition === edition) }))
  .filter((group) => group.features.length > 0));
</script>

<template>
  <UiCard v-if="editions.length > 0" title="More with fnloom Pro and Enterprise" subtitle="What this hub doesn’t have yet, and the edition that adds it." data-testid="pro-list">
    <div class="editions">
      <section v-for="group in editions" :key="group.edition" class="edition" :data-edition="group.edition">
        <header class="edition-head">
          <h3 class="edition-name">{{ group.info.name }}</h3>
          <ProLink :edition="group.edition" quiet />
        </header>
        <p class="edition-line">{{ group.info.line }}</p>
        <ul class="features">
          <li v-for="feature in group.features" :key="feature.id" :data-feature="feature.id">
            <UiIcon :name="feature.icon" :size="16" class="icon" />
            <div class="words">
              <p class="name">{{ feature.name }} <UiBadge v-if="feature.status === 'coming'">Coming soon</UiBadge></p>
              <p class="does">{{ feature.does }}</p>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </UiCard>
</template>

<style scoped>
.editions { display: grid; gap: var(--space-5); }
.edition { display: grid; gap: var(--space-2); min-width: 0; }
.edition-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
.edition-name { margin: 0; font-size: var(--text-md); font-weight: var(--weight-strong); }
.edition-line { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.features { display: grid; gap: var(--space-3); margin: var(--space-1) 0 0; padding: 0; list-style: none; }
.features li { display: grid; grid-template-columns: 16px 1fr; gap: var(--space-3); align-items: start; min-width: 0; }
.icon { margin-top: 2px; color: var(--text-dim); }
.words { min-width: 0; }
.name { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin: 0; font-weight: var(--weight-medium); }
.does { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
</style>
