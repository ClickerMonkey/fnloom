<script setup lang="ts">
/**
 * What a fn needs from the vault, as it stands for the person looking: each entry, whether their runs have a value they
 * may use, and if not why and who can fix it, each linking to its entry page (where its value is set).
 */
import type { QualifiedName, VaultNeedState } from '@fnloom/core';
import { ref, shallowRef, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { links } from '../../app/routes.ts';
import { useStores } from '../../state/stores.ts';
import { UiBadge } from '../../ui/index.ts';

const props = defineProps<{ fn: QualifiedName }>();
const { vault } = useStores();
const needs = shallowRef<readonly VaultNeedState[]>([]);
const problem = ref('');
watch(() => props.fn, async (fn) => {
  const got = await vault.fnNeeds(fn);
  if (got.ok) { needs.value = got.value; problem.value = ''; } else { problem.value = got.problem; }
}, { immediate: true });
</script>

<template>
  <section v-if="needs.length > 0 || problem" class="vault-needs" data-testid="vault-needs">
    <h3>Needs from the vault</h3>
    <p v-if="problem" class="problem">{{ problem }}</p>
    <ul>
      <li v-for="need in needs" :key="need.name" :data-vault-need="need.name">
        <RouterLink :to="links.vaultEntry(need.name)"><code>{{ need.name }}</code></RouterLink>
        <UiBadge :tone="need.ready ? 'ok' : need.optional ? 'neutral' : 'warn'">{{ need.ready ? 'Ready' : need.optional ? 'Optional, not set' : 'Not ready' }}</UiBadge>
        <span v-if="need.reason" class="reason">{{ need.reason }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.vault-needs { display: grid; gap: var(--space-2); padding: var(--space-3) var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
h3 { margin: 0; font-size: var(--text-sm); }
ul { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
li { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
.reason, .problem { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
</style>
