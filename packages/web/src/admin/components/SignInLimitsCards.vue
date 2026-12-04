<script setup lang="ts">
/**
 * Settings › Hub (admins): how many password tries the hub takes (per email and per address, over a window) and how
 * many proxies in front of the hub say where requests come from.
 */
import { ProxyTrust, SignInLimits } from '@fnloom/core';
import { computed, onMounted, ref, watch } from 'vue';
import { useStores } from '../../state/stores.ts';
import { UiBanner, UiButton, UiCard, UiInput } from '../../ui/index.ts';

const { admin, toasts } = useStores();
const store = admin.signInLimits;
const settings = computed(() => store.settings.value.value);

/** The limits form, as typed: tries for one email, tries from one address, and the minutes they are counted over. */
const limitsForm = ref({ account: '', address: '', minutes: '' });
const limitsDraft = computed(() => {
  const minutes = Number(limitsForm.value.minutes) * 60_000;
  return SignInLimits.safeParse({
    account: { limit: Number(limitsForm.value.account), window: minutes },
    address: { limit: Number(limitsForm.value.address), window: minutes },
  });
});
const limitsDirty = computed(() => settings.value !== undefined && limitsDraft.value.success && JSON.stringify(limitsDraft.value.data) !== JSON.stringify(settings.value.limits));
const proxies = ref('0');
const proxyDraft = computed(() => ProxyTrust.safeParse({ proxies: Number(proxies.value) }));
const proxyDirty = computed(() => settings.value !== undefined && proxyDraft.value.success && proxyDraft.value.data.proxies !== settings.value.proxy.proxies);

watch(() => settings.value?.limits, (limits) => {
  if (limits === undefined) return;
  limitsForm.value = { account: String(limits.account.limit), address: String(limits.address.limit), minutes: String(Math.round(limits.account.window / 60_000)) };
}, { immediate: true });
watch(() => settings.value?.proxy, (proxy) => { if (proxy !== undefined) proxies.value = String(proxy.proxies); }, { immediate: true });

onMounted(() => { void store.load(); });

async function saveLimits(): Promise<void> {
  if (!limitsDraft.value.success) return;
  const done = await store.setLimits(limitsDraft.value.data);
  if (done.ok) toasts.ok('Saved the sign-in limits'); else toasts.error(done.problem);
}

async function saveProxy(): Promise<void> {
  if (!proxyDraft.value.success) return;
  const done = await store.setProxy(proxyDraft.value.data);
  if (done.ok) toasts.ok('Saved the proxy setting'); else toasts.error(done.problem);
}
</script>

<template>
  <UiBanner v-if="store.settings.problem.value !== ''" tone="danger">{{ store.settings.problem.value }}</UiBanner>
  <UiCard title="Password tries" subtitle="Slows down guessing. Counted per address, so tries from elsewhere never lock you out." data-testid="sign-in-limits">
    <div class="limits">
      <UiInput v-model="limitsForm.account" label="Tries for one email" type="number" hint="From one address." data-testid="limit-account" />
      <UiInput v-model="limitsForm.address" label="Tries in all" type="number" hint="From one address, any email." data-testid="limit-address" />
      <UiInput v-model="limitsForm.minutes" label="Every (minutes)" type="number" hint="How long tries are counted." data-testid="limit-minutes" />
    </div>
    <p v-if="!limitsDraft.success" class="problem" role="alert">Use whole numbers: at least 1 try, over 1 minute to 1 day.</p>
    <template #footer>
      <UiButton variant="primary" :disabled="!limitsDirty" :loading="store.save.busy.value" data-testid="save-limits" @click="saveLimits">Save</UiButton>
    </template>
  </UiCard>
  <UiCard title="Proxy" subtitle="Where requests come from. Only change this when every request reaches the hub through a reverse proxy." data-testid="proxy-trust">
    <UiInput
      v-model="proxies" label="Proxies in front of the hub" type="number" data-testid="proxy-count"
      hint="0: none, the connection's own address counts. Trusting a proxy that isn't there lets anyone pick their address."
      :error="proxyDraft.success ? '' : 'A whole number from 0 to 5.'"
    />
    <template #footer>
      <UiButton variant="primary" :disabled="!proxyDirty" :loading="store.save.busy.value" data-testid="save-proxy" @click="saveProxy">Save</UiButton>
    </template>
  </UiCard>
</template>

<style scoped>
.limits { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); align-items: start; gap: var(--space-3); }
.problem { margin: 0; color: var(--danger); font-size: var(--text-sm); }
</style>
