<script setup lang="ts">
/**
 * People: the tabs extensions add (`api.addPeopleTab`, each its own route, `/admin/people/<id>`), such as who can sign
 * in, their groups and how they sign in, with the components extensions put under the open tab (the `people.page`
 * slot). `/admin/people` opens the first tab. A hub for one person has no tabs, and no People entry in the admin nav;
 * opened anyway, the page says so.
 */
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppPage from '../../app/AppPage.vue';
import { ROUTES } from '../../app/routes.ts';
import ExtensionSlot from '../../extensions/ExtensionSlot.vue';
import { useExtensions } from '../../extensions/inject.ts';
import { inlineComponent } from '../../extensions/registry.ts';
import { UiEmpty, UiTabs, type TabItem } from '../../ui/index.ts';
import { pageIcon } from '../../system-pages/logic.ts';

const route = useRoute();
const router = useRouter();

const extensions = useExtensions();
/** The tabs extensions add, each by its route's name (its tab's value). */
const added = computed(() => extensions.peopleTabs().map((entry) => ({
  value: entry.routeName, label: entry.item.label, icon: pageIcon(entry.item.icon), component: inlineComponent(entry.item),
})));
/** The tab open, when the route is one. */
const here = computed(() => added.value.find((entry) => entry.value === route.name));
const tab = computed<string>({
  get: () => here.value?.value ?? '',
  // a tab is a place (Back returns to it)
  set: (next) => { void router.push({ name: next }); },
});
const tabs = computed<readonly TabItem<string>[]>(() => added.value.map((entry) => ({ value: entry.value, label: entry.label, icon: entry.icon })));

// /admin/people opens the first tab, once there is one
watch([() => route.name, () => added.value[0]?.value], ([name, first]) => {
  if (name === ROUTES.people && first !== undefined) void router.replace({ name: first });
}, { immediate: true });
</script>

<template>
  <AppPage title="People" description="Who can sign in, the groups they are in, and how they sign in.">
    <UiTabs v-if="tabs.length > 1" v-model="tab" :tabs="tabs" label="People" />
    <component :is="here.component" v-if="here" :data-testid="`people-tab-${here.value}`" />
    <UiEmpty v-else-if="tabs.length === 0" icon="users" title="Just you" body="This hub is for one person: you. fnloom Enterprise adds people, groups and how they sign in." data-testid="people-none" />
    <ExtensionSlot name="people.page" :bind="{ tab }" />
  </AppPage>
</template>
