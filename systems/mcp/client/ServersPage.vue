<script setup lang="ts">
/**
 * The MCP servers admin page (`/admin/s/mcp/servers`, in the admin nav's Systems group while this system is live): the
 * MCP servers the hub connects to as a client, each an instance of this system. Its root is the list (`?add=1` opens
 * the add dialog); `servers/<instance>/<tab>` is one server. The page keeps one store, so moving between them keeps
 * what was read. The old `/admin/mcp-servers` links redirect here.
 */
import type { PageViewOf } from '@fnloom/sdk';
import { computed, onBeforeUnmount } from 'vue';
import type { McpContract } from '../shared/index.ts';
import { serversAt } from './logic.ts';
import ServerList from './ServerList.vue';
import ServerPage from './ServerPage.vue';
import { McpServersStore } from './state.ts';

const props = defineProps<PageViewOf<McpContract>>();
const store = new McpServersStore(props.host.hub);
const at = computed(() => serversAt(props.path));
props.host.live(() => { void (at.value.kind === 'server' ? store.show(at.value.instance) : store.load(true)); }, 15_000);
onBeforeUnmount(() => { store.close(); });
const { Frame, Empty, Button } = props.host.components;
</script>

<template>
  <ServerList v-if="at.kind === 'list'" :store="store" />
  <ServerPage v-else-if="at.kind === 'server'" :key="at.instance" :store="store" :instance="at.instance" :tab="at.tab" />
  <component :is="Frame" v-else title="MCP servers">
    <component :is="Empty" icon="braces" title="No such page" body="This link doesn't point at an MCP server or one of its tabs.">
      <template #actions><component :is="Button" variant="primary" @click="host.go({ path: [] })">All MCP servers</component></template>
    </component>
  </component>
</template>
