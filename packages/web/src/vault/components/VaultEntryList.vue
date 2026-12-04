<script setup lang="ts">
/**
 * Vault entries as a list: each one's name and what it holds, whether it is a secret, whose value it takes, how its
 * value stands for the person looking (never the value of a secret: set or not, and its last four), what needs it, and
 * a badge on those waiting for a value. Each opens its entry page, in the admin area when `admin`.
 */
import type { VaultEntryView } from '@fnloom/core';
import { RouterLink } from 'vue-router';
import { links } from '../../app/routes.ts';
import { UiBadge, UiIcon, relativeTime } from '../../ui/index.ts';
import { PER_WORDS, typeWords, valueWords, waiting } from '../logic.ts';

const props = withDefaults(defineProps<{ entries: readonly VaultEntryView[]; admin?: boolean; now?: number }>(), { admin: false, now: () => Date.now() });

const to = (entry: VaultEntryView) => (props.admin ? links.adminVaultEntry(entry.name) : links.vaultEntry(entry.name));
const neededBy = (entry: VaultEntryView): string => [...entry.origin.fns, ...entry.origin.systems].join(', ');
</script>

<template>
  <ul class="entries" data-testid="vault-entries">
    <li v-for="entry in entries" :key="entry.name" class="entry" :data-vault-entry="entry.name" :class="{ waiting: waiting(entry) }">
      <RouterLink :to="to(entry)" class="open">
        <UiIcon :name="entry.secret ? 'key' : 'database'" class="icon" />
        <span class="main">
          <span class="title">
            <code class="name">{{ entry.name }}</code>
            <span class="label">{{ entry.label }}</span>
          </span>
          <span v-if="entry.description" class="description">{{ entry.description }}</span>
          <span class="facts">
            <UiBadge :tone="entry.secret ? 'accent' : 'neutral'">{{ entry.secret ? 'Secret' : 'Plain' }}</UiBadge>
            <span>{{ typeWords(entry.type) }}</span>
            <span>{{ PER_WORDS[entry.per] }}</span>
            <span v-if="neededBy(entry)" class="needed">Needed by {{ neededBy(entry) }}</span>
            <span v-if="entry.lastUsed !== undefined">Used {{ relativeTime(entry.lastUsed, now) }}</span>
          </span>
        </span>
        <span class="state">
          <UiBadge v-if="waiting(entry)" tone="warn" data-testid="vault-waiting">Waiting for a value</UiBadge>
          <UiBadge v-else-if="entry.rotationDue" tone="warn">Due to be replaced</UiBadge>
          <span class="value" data-testid="vault-value">{{ entry.per === 'person' ? valueWords(entry.mine, entry.secret) : valueWords(entry.shared, entry.secret) }}</span>
        </span>
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
.entries { display: grid; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); list-style: none; overflow: hidden; }
.entry + .entry { border-top: 1px solid var(--border); }
.open { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--space-3); align-items: start; padding: var(--space-3) var(--space-4); color: inherit; text-decoration: none; }
.open:hover { background: var(--surface-2); }
.icon { margin-top: 2px; color: var(--text-dim); }
.waiting .icon { color: var(--warn); }
.main { display: grid; gap: var(--space-1); min-width: 0; }
.title { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: baseline; }
.name { font-size: var(--text-sm); font-weight: 600; overflow-wrap: anywhere; }
.label { color: var(--text-dim); font-size: var(--text-sm); }
.description { color: var(--text-dim); font-size: var(--text-sm); }
.facts { display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); align-items: center; color: var(--text-faint); font-size: var(--text-xs); }
.needed { overflow-wrap: anywhere; }
.state { display: grid; gap: var(--space-1); justify-items: end; text-align: right; }
.value { color: var(--text-dim); font-size: var(--text-sm); white-space: nowrap; }
@media (max-width: 640px) {
  .open { grid-template-columns: auto minmax(0, 1fr); }
  .state { grid-column: 2; justify-items: start; text-align: left; }
}
</style>
