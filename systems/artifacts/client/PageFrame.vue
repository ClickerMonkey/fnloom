<script setup lang="ts">
/**
 * A page artifact (model-written HTML that may run scripts) shown as it runs: in a frame sandboxed to scripts only
 * (`allow-scripts` without `allow-same-origin`, so its origin is opaque: no access to the app's storage, cookies or
 * DOM, no navigating the app, no popups, forms, modals or downloads), with the page's own policy first in its head and
 * the same policy as the frame's `csp` (Chrome enforces it from outside too), so it reaches no network.
 *
 * There is deliberately no channel between the frame and the app: this component never listens for `message` events
 * and never posts into the frame. A frame running model-written scripts that the app listened to could send it
 * whatever it liked (a postMessage takeover), so the only way out of the frame is none. Reload draws it afresh.
 */
import { APP_COMPONENTS } from '@fnloom/sdk';
import { computed, inject, ref } from 'vue';
import { PAGE_CSP, PAGE_SANDBOX, sandboxedSrcdoc } from '../shared/sandbox.ts';

const props = withDefaults(defineProps<{ html: string; title?: string; compact?: boolean }>(), { title: 'Page', compact: false });

type Height = 's' | 'm' | 'l';
const HEIGHTS: ReadonlyArray<{ value: Height; label: string }> = [{ value: 's', label: 'Short' }, { value: 'm', label: 'Tall' }, { value: 'l', label: 'Screen' }];

const parts = inject(APP_COMPONENTS, undefined);
const height = ref<Height>('m');
/** Bumped by Reload: a new key mounts a new frame, so the page starts again. */
const round = ref(0);
const srcdoc = computed(() => sandboxedSrcdoc(props.html));

function reload(): void { round.value += 1; }
</script>

<template>
  <div class="page-frame" :class="[`h-${compact ? 's' : height}`]" data-testid="page-frame">
    <div class="tools">
      <span class="note">Runs sandboxed, with no network</span>
      <span class="spacer" />
      <template v-if="!compact">
        <template v-if="parts">
          <component
            :is="parts.Button" v-for="choice in HEIGHTS" :key="choice.value" size="sm" :variant="height === choice.value ? 'secondary' : 'ghost'"
            :data-testid="`page-frame-height-${choice.value}`" @click="height = choice.value"
          >
            {{ choice.label }}
          </component>
        </template>
        <template v-else>
          <button v-for="choice in HEIGHTS" :key="choice.value" type="button" :aria-pressed="height === choice.value" :data-testid="`page-frame-height-${choice.value}`" @click="height = choice.value">{{ choice.label }}</button>
        </template>
      </template>
      <component :is="parts.Button" v-if="parts" size="sm" variant="ghost" icon="refresh" data-testid="page-frame-reload" @click="reload">Reload</component>
      <button v-else type="button" data-testid="page-frame-reload" @click="reload">Reload</button>
    </div>
    <iframe
      :key="round" class="frame" :srcdoc="srcdoc" :sandbox="PAGE_SANDBOX" :csp="PAGE_CSP" allow="" referrerpolicy="no-referrer"
      loading="lazy" :title="title" data-testid="page-frame-iframe"
    ></iframe>
  </div>
</template>

<style scoped>
.page-frame { display: grid; gap: var(--space-2); min-width: 0; }
.tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
.spacer { flex: 1; }
.note { color: var(--text-faint); font-size: var(--text-xs); }
.frame { width: 100%; border: 1px solid var(--border); border-radius: var(--radius-md); background: #fff; }
.h-s .frame { height: 240px; }
.h-m .frame { height: min(60dvh, 640px); }
.h-l .frame { height: calc(100dvh - 160px); }
</style>
