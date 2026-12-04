<script setup lang="ts">
/**
 * The API services admin page (`/admin/s/api/services`, in the admin nav's Systems group while this system is live):
 * the web APIs api fns call, each a record of the one `api` instance. Its root is the list (`?q=` searches it, `?add=1`
 * opens the add dialog); `services/<service>/<tab>` is one service. The page keeps one store, so moving between them
 * keeps what was read. The old `/admin/api-services` links redirect here.
 */
import type { PageViewOf } from '@fnloom/sdk';
import { computed, onBeforeUnmount } from 'vue';
import type { ApiContract } from '../shared/index.ts';
import { servicesAt } from './logic.ts';
import ServiceList from './ServiceList.vue';
import ServicePage from './ServicePage.vue';
import { ApiServicesStore } from './state.ts';

const props = defineProps<PageViewOf<ApiContract>>();
const store = new ApiServicesStore(props.host.hub);
const at = computed(() => servicesAt(props.path));
props.host.live(() => { void (at.value.kind === 'service' ? store.show(at.value.service) : store.load(undefined, true)); }, 30_000);
onBeforeUnmount(() => { store.close(); });
const { Frame, Empty, Button } = props.host.components;
</script>

<template>
  <ServiceList v-if="at.kind === 'list'" :store="store" />
  <ServicePage v-else-if="at.kind === 'service'" :key="at.service" :store="store" :name="at.service" :tab="at.tab" />
  <component :is="Frame" v-else title="API services">
    <component :is="Empty" icon="globe" title="No such page" body="This link doesn't point at an API service or one of its tabs.">
      <template #actions><component :is="Button" variant="primary" @click="host.go({ path: [] })">All API services</component></template>
    </component>
  </component>
</template>
