<script setup lang="ts">
/**
 * A Context tab another edition (or an extension) fills: its component when one registered it (`addContextTab`),
 * else what it would show in this edition, said plainly. Contributors: fnloom Enterprise's measures of who adds
 * context and how good it is. Sources: imported file sets (zip, files, a folder on your computer, cloud drives), which
 * come next.
 */
import type { ContextGroupView, ContextScopeQuery } from '@fnloom/core';
import { computed } from 'vue';
import { useExtensions } from '../../../extensions/index.ts';
import { inlineComponent } from '../../../extensions/registry.ts';
import { UiEmpty } from '../../../ui/index.ts';

const props = defineProps<{ tab: 'contributors' | 'sources'; group: ContextGroupView | undefined; scope: ContextScopeQuery }>();
const extensions = useExtensions();
const added = computed(() => extensions.contextTabs(props.tab)[0]);
const component = computed(() => (added.value === undefined ? undefined : inlineComponent(added.value.item)));
</script>

<template>
  <component :is="component" v-if="component" :group="group" :scope="scope" />
  <UiEmpty
    v-else-if="tab === 'contributors'" icon="users" title="Contributors are part of fnloom Enterprise"
    body="Who adds and edits context here, and how good it is: items added and edited, how many of their proposals are accepted, how long their items survive, how often they are used, answer feedback, problems the sweep finds, and what they cost. Each measure stands on its own."
    data-testid="contributors-placeholder"
  />
  <UiEmpty
    v-else icon="folder" :title="group === undefined ? 'All sources' : 'Sources'"
    :body="group === undefined ? 'Every source you can see, each linking to its group: outside file sets imported as context.' : 'Import a zip, files or a folder on your computer as context in this group, with rules for which files to take and a model that picks them.'"
    data-testid="sources-placeholder"
  />
</template>
