<script setup lang="ts">
/**
 * The admin area's frame: its section nav over the section's page, the live systems' admin pages among its sections.
 * While any admin page is open it follows the hub's live changes (system status, new pairing requests). Extensions add
 * admin pages to the nav, and components to the top of the area (the `admin.top` slot); an extension that failed to
 * load, or one the hub has a notice about (a license that expired), shows here as a banner.
 */
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useRoute } from 'vue-router';
import { useStores } from '../../state/stores.ts';
import AdminNav from '../components/AdminNav.vue';
import ExtensionSlot from '../../extensions/ExtensionSlot.vue';
import { useExtensions } from '../../extensions/inject.ts';
import { UiBanner } from '../../ui/index.ts';
import { adminNavGroups } from '../logic/nav.ts';
import { withPlaceholders } from '../../pro/missing.ts';

const { admin, pages } = useStores();
const route = useRoute();
const extensions = useExtensions();
// with locked entries for the pages fnloom Pro adds that no extension brings (`pro/`)
const groups = computed(() => adminNavGroups(route, { systems: admin.systems.pending.value }, pages.list.value.value ?? [], withPlaceholders(extensions.adminNav(route), route, extensions)));
/** What admins should know: the hub's notices (its own, and the extensions' licenses'), and bundles that failed to load. */
const notices = computed(() => [
  ...extensions.notices.map((notice) => ({ key: `notice:${notice.extension ?? ''}:${notice.text}`, tone: notice.level === 'error' ? 'danger' as const : notice.level === 'warning' ? 'warn' as const : 'neutral' as const, text: notice.extension === undefined ? notice.text : `${notice.extension}: ${notice.text}` })),
  ...extensions.failures.map((failure) => ({
    key: `failure:${failure.extension}`, tone: 'warn' as const, text: `Couldn’t load the extension ${failure.extension}: ${failure.problem}. Everything else works as usual.`,
  })),
]);
/** Whether anything sits between the nav and the page (notices, or extensions' components in `admin.top`). */
const top = computed(() => notices.value.length > 0 || extensions.slot('admin.top').length > 0);

onMounted(() => { admin.start(); });
onBeforeUnmount(() => { admin.stop(); });
</script>

<template>
  <div class="admin" :class="{ 'with-top': top }" data-testid="admin">
    <AdminNav :groups="groups" />
    <div v-if="top" class="top" data-testid="extension-notices">
      <UiBanner v-for="notice in notices" :key="notice.key" :tone="notice.tone">{{ notice.text }}</UiBanner>
      <ExtensionSlot name="admin.top" />
    </div>
    <RouterView />
  </div>
</template>

<style scoped>
.admin {
  /* the section nav stays at the top while a page scrolls; a page's own pinned bar (its filters) sits under it */
  --admin-nav-height: calc(var(--control-sm) + 2 * var(--space-2) + 1px); --pinned-top: var(--admin-nav-height);
  display: grid; grid-template-rows: auto 1fr; min-width: 0; min-height: 100%;
}
/* what extensions put between the nav and the page, as wide as the page's content */
.admin.with-top { grid-template-rows: auto auto 1fr; }
.top { display: grid; gap: var(--space-2); width: 100%; max-width: var(--content); margin: var(--space-3) auto 0; padding: 0 var(--space-5); }
@media (max-width: 759.98px) { .top { padding-inline: var(--space-4); } }
</style>
