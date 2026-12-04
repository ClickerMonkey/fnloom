<script setup lang="ts">
/**
 * A system instance's store, on its Storage tab: where it lives and on what engine, its state (preparing, migrating,
 * ready, moving, failed with the error), whether the hub is holding calls to it, its size and each table's rows, its
 * migrations (applied with when, pending, the one that failed with the error) and the snapshots taken before
 * migrations ran, its backups (each with Delete), and Move…, with a line about the move going on or the last one that
 * failed. The move dialog and the calls are the owner's (`move` opens it, `delete-backup` deletes one).
 */
import type { StoreBackupId, StoreView } from '@fnloom/core';
import { computed } from 'vue';
import { formatBytes } from '../../chat/logic/format.ts';
import { UiBadge, UiBanner, UiButton, UiCard, fullTime, relativeTime } from '../../ui/index.ts';
import { MOVE_PHASE_LOOK, STORE_STATE_LOOK, migrationRows, moveWay, placementWords, storeSize } from '../logic/stores.ts';
import { moving } from '../state/storage.ts';
import StoreBackups from './StoreBackups.vue';

const props = withDefaults(defineProps<{
  view: StoreView;
  now: number;
  /** Read again in progress. */
  refreshing?: boolean;
  /** A backup being deleted. */
  deleting?: boolean;
  /** What the hub said about the last backup deleted. */
  deletedNote?: string;
}>(), { refreshing: false, deleting: false, deletedNote: '' });
const emit = defineEmits<{ refresh: []; move: []; deleteBackup: [backup: StoreBackupId] }>();
const going = computed(() => moving(props.view.move));
/** Moving needs a store that is ready and no move going on. */
const canMove = computed(() => !going.value && props.view.status?.state === 'ready');

const words = computed(() => placementWords(props.view.placement));
const state = computed(() => props.view.status?.state);
const look = computed(() => (state.value === undefined ? undefined : STORE_STATE_LOOK[state.value]));
const migrations = computed(() => migrationRows(props.view));
const tables = computed(() => props.view.measure?.tables ?? []);
/** "5m ago", "yesterday", "Nov 2": a span gets "ago", a day or a date doesn't. */
const ago = (at: number): string => { const text = relativeTime(at, props.now); return /^\d+[mhd]$/.test(text) ? `${text} ago` : text; };
</script>

<template>
  <div class="storage" data-testid="storage-panel" :data-state="state ?? 'unknown'">
    <UiBanner v-if="view.holding" tone="warn" data-testid="store-holding">
      Calls are being held: each waits up to 2 minutes for the store to be ready, then is refused.
    </UiBanner>
    <UiBanner v-if="state === 'failed'" tone="danger" data-testid="store-error">
      <strong>The store failed.</strong> {{ view.status?.error ?? 'It gave no reason.' }}
    </UiBanner>

    <UiBanner v-if="view.move && going" tone="warn" data-testid="store-moving">
      Moving: {{ moveWay(view.move) }} · {{ MOVE_PHASE_LOOK[view.move.phase].label }}
      <template #actions><UiButton size="sm" variant="ghost" data-testid="store-move-show" @click="emit('move')">Show</UiButton></template>
    </UiBanner>
    <UiBanner v-else-if="view.move?.phase === 'failed'" tone="danger" data-testid="store-move-failed">
      The last move ({{ moveWay(view.move) }}) failed: {{ view.move.error ?? 'it gave no reason.' }} The store stayed where it was.
    </UiBanner>

    <UiCard title="Where it lives" :subtitle="view.decl.description">
      <template #actions>
        <UiButton variant="ghost" size="sm" icon="refresh" :loading="refreshing" data-testid="store-refresh" @click="emit('refresh')">Refresh</UiButton>
        <UiButton
          size="sm" :disabled="!canMove" :title="canMove ? 'Move it to another place' : going ? 'A move is going on.' : 'It can move once it is ready.'" data-testid="store-move"
          @click="emit('move')"
        >
          Move…
        </UiButton>
      </template>
      <dl class="facts">
        <div><dt>Placement</dt><dd data-testid="store-where">{{ words.where }}</dd></div>
        <div><dt>Engine</dt><dd data-testid="store-engine-shown">{{ words.engine }}</dd></div>
        <div>
          <dt>State</dt>
          <dd class="state">
            <UiBadge v-if="look" :tone="look.tone" dot :live="state !== 'ready' && state !== 'failed'" data-testid="store-state">{{ look.label }}</UiBadge>
            <UiBadge v-else data-testid="store-state">Not opened yet</UiBadge>
            <span class="dim">{{ look?.line ?? 'The system hasn’t opened its store since it was installed.' }}</span>
          </dd>
        </div>
        <div><dt>Size</dt><dd data-testid="store-size">{{ storeSize(view) }}</dd></div>
        <div><dt>Vectors</dt><dd>{{ view.decl.vectors ? 'Yes, it keeps vectors' : 'No' }}</dd></div>
      </dl>
    </UiCard>

    <UiCard title="Tables" :subtitle="view.measure ? `Counted ${ago(view.measure.at)}.` : 'Counted once the store is ready.'">
      <ul v-if="tables.length > 0" class="rows" data-testid="store-tables">
        <li v-for="table in tables" :key="table.name" class="row">
          <code class="name">{{ table.name }}</code>
          <span class="count">{{ table.rows.toLocaleString() }} {{ table.rows === 1 ? 'row' : 'rows' }}</span>
        </li>
      </ul>
      <p v-else class="dim" data-testid="store-no-tables">{{ view.measure ? 'No tables yet.' : 'Not counted yet.' }}</p>
      <p v-if="view.measure?.more" class="dim">It has more tables than are shown.</p>
    </UiCard>

    <UiCard title="Migrations" subtitle="Each runs once, in order, before the system takes any call.">
      <ul v-if="migrations.length > 0" class="rows" data-testid="store-migrations">
        <li v-for="migration in migrations" :key="migration.id" class="row" :data-status="migration.status">
          <code class="name">{{ migration.id }}</code>
          <span class="count">
            <UiBadge :tone="migration.status === 'applied' ? 'ok' : migration.status === 'failed' ? 'danger' : 'warn'">{{ migration.status === 'applied' ? 'Applied' : migration.status === 'failed' ? 'Failed' : 'Pending' }}</UiBadge>
            <span v-if="migration.at !== undefined" class="dim" :title="fullTime(migration.at)">{{ ago(migration.at) }}</span>
          </span>
          <p v-if="migration.status === 'failed'" class="why" data-testid="migration-error">{{ view.status?.error }}</p>
        </li>
      </ul>
      <p v-else class="dim">{{ view.status ? 'It has no migrations.' : 'Shown once the system opens its store.' }}</p>
    </UiCard>

    <UiCard title="Snapshots" subtitle="Copies taken before pending migrations ran; the last few are kept.">
      <ul v-if="(view.file?.snapshots.length ?? 0) > 0" class="rows" data-testid="store-snapshots">
        <li v-for="snapshot in view.file?.snapshots" :key="snapshot.name" class="row">
          <code class="name">{{ snapshot.name }}</code>
          <span class="count"><span>{{ formatBytes(snapshot.bytes) }}</span><span class="dim" :title="fullTime(snapshot.at)">{{ ago(snapshot.at) }}</span></span>
        </li>
      </ul>
      <p v-else-if="view.placement.placement === 'hub'" class="dim">None yet.</p>
      <p v-else-if="view.placement.placement === 'system'" class="dim">Kept beside the store in the system’s data folder.</p>
      <p v-else class="dim">An external database keeps its own backups; none are taken here.</p>
    </UiCard>

    <UiCard title="Backups" subtitle="A move, or removing a system and keeping its data, leaves a copy here until you delete it." data-testid="store-backups">
      <StoreBackups :backups="view.backups" :now="now" :busy="deleting" :note="deletedNote" @delete="emit('deleteBackup', $event)" />
    </UiCard>
  </div>
</template>

<style scoped>
.storage { display: grid; gap: var(--space-4); min-width: 0; }
.facts { display: grid; gap: var(--space-3); margin: 0; }
.facts > div { display: grid; grid-template-columns: minmax(84px, 30%) minmax(0, 1fr); gap: var(--space-3); }
dt { color: var(--text-dim); font-size: var(--text-sm); }
dd { margin: 0; min-width: 0; overflow-wrap: anywhere; font-size: var(--text-sm); }
.state { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.dim { margin: 0; color: var(--text-dim); font-size: var(--text-sm); }
.rows { display: grid; margin: 0; padding: 0; list-style: none; }
.rows > li + li { border-top: 1px solid var(--border); }
.row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-1) var(--space-3); padding: var(--space-2) 0; min-width: 0; }
.name { min-width: 0; overflow-wrap: anywhere; font-size: var(--text-sm); }
.count { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); font-size: var(--text-sm); }
.why { flex-basis: 100%; margin: 0; color: var(--danger); font-size: var(--text-sm); overflow-wrap: anywhere; }
</style>
