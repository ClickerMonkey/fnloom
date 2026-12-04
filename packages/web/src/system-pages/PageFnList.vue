<script setup lang="ts">
/**
 * The admin pages' list of fns as a system page draws it (`SharedComponents.FnList`): the app's own `FnList`, its time
 * kept by the app and its numbers opening each fn's runs.
 */
import type { FnRecord } from '@fnloom/core';
import FnList from '../admin/components/FnList.vue';
import { links } from '../app/routes.ts';
import { useNow } from '../ui/now.ts';

defineProps<{ fns: readonly FnRecord[] }>();
const now = useNow();
</script>

<template>
  <FnList :fns="fns" :now="now" :runs-of="links.fnRuns" />
</template>
