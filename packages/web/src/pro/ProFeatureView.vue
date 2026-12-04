<script setup lang="ts">
/**
 * A locked admin page (`/admin/pro/<feature>`): where a page fnloom Pro adds would be (Model policy, Audit log), said
 * plainly with a link to fnloom.com. Once an extension brings the real page, this address opens it instead.
 */
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppPage from '../app/AppPage.vue';
import { links } from '../app/routes.ts';
import { useExtensions } from '../extensions/inject.ts';
import { UiEmpty } from '../ui/index.ts';
import { FEATURES } from './catalog.ts';
import { isReal } from './missing.ts';
import ProPanel from './ProPanel.vue';

const route = useRoute();
const router = useRouter();
const extensions = useExtensions();
const feature = computed(() => FEATURES.find((one) => one.id === route.params['feature'] && one.place.kind === 'admin-page'));
/** The real page, once an extension brings it. */
const real = computed(() => {
  const id = feature.value?.real.adminPage;
  return id === undefined ? undefined : extensions.adminPages().find((entry) => entry.item.id === id);
});
watch(real, (page) => { if (page !== undefined) { void router.replace({ name: page.routeName }); } }, { immediate: true });
const title = computed(() => (feature.value?.place.kind === 'admin-page' ? feature.value.place.label : 'fnloom Pro'));
</script>

<template>
  <AppPage :title="title">
    <ProPanel v-if="feature && !isReal(feature, extensions)" :feature="feature" />
    <UiEmpty v-else-if="!feature" icon="info" title="No such page" body="This page isn’t part of fnloom.">
      <template #actions><RouterLink :to="links.systems()">Back to Systems</RouterLink></template>
    </UiEmpty>
  </AppPage>
</template>
