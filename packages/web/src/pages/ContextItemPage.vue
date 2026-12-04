<script setup lang="ts">
/**
 * One context item (`/context/:system/:local`), titled by its title (else its description): what it is (origin,
 * system, who sees it, `/command`, the agents it is always given to, tags, size in tokens, weight,
 * when it changed), its text (without the title and description the header shows), the choices it offers the model
 * (each worded as a decision, with the title and size of the item it loads, opening it),
 * and its links both ways, grouped by relation. An injected item (admins): each of its targets with the agents it hits
 * now, and per agent how it reads there, its state and why it is left out, with that agent's switch and order. A person
 * adds a link (`?link=1`) and removes links they drew; a memory is edited (`?edit=1`, written anew) or forgotten.
 * Live: a change to this item or one it links with reloads it.
 *
 * Context as questions: the question it answers, when, who asked, when it last changed and until when it holds (flagged
 * once past), its duplicate, contradiction and split relations (linked), its metadata (which model filled which fields,
 * when, and whether its text changed since; admins re-extract it), and its status with the actions the person may take
 * and its history (who, why, when).
 *
 * Context owners: its owner and group (moved, or handed to someone; either may
 * come back as a proposal), its open proposals, and its history with Revert on the versions kept.
 */
import ItemHistory from '../components/versions/ItemHistory.vue';
import { QualifiedName, type ActorId, type ContextBulkResult, type ContextChangeRecord, type ContextDecideArgs, type ContextGroupId, type ContextLink, type ContextStatusAction, type InjectionView, type LinkTarget } from '@fnloom/core';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppPage from '../app/AppPage.vue';
import { links, ROUTES } from '../app/routes.ts';
import { useRouteQuery } from '../app/url.ts';
import ConfirmDialog from '../admin/components/ConfirmDialog.vue';
import InjectedList from '../admin/components/InjectedList.vue';
import LoadState from '../admin/components/LoadState.vue';
import FnPill from '../fns/components/FnPill.vue';
import LinkDialog from '../context/components/LinkDialog.vue';
import LinkGroups from '../context/components/LinkGroups.vue';
import MemoryDialog from '../context/components/MemoryDialog.vue';
import QuestionCards from '../context/components/QuestionCards.vue';
import ItemOwnersCards from '../context/components/ItemOwnersCards.vue';
import { bulkText } from '../context/state/owners.ts';
import { actionDoneText, bulkActions } from '../context/logic/review.ts';
import { useActorNames } from '../state/actor-names.ts';
import { AUDIENCE_WORDS, bodyText, contextLabel, linkKey, ORIGIN_WORDS, originOf, scopeText, sizeText, type LinkDraft, type MemoryDraft } from '../context/logic/context.ts';
import { targetRoute } from '../context/logic/targets.ts';
import { useStores } from '../state/stores.ts';
import { fullTime, relativeTime, UiBadge, UiBanner, UiButton, UiCard, UiIcon, UiMarkdown } from '../ui/index.ts';
import { useNow } from '../ui/now.ts';

const { context, session, toasts, chat, admin: adminStores } = useStores();
const item = context.item;
const route = useRoute();
const router = useRouter();
const now = useNow();
const query = useRouteQuery(ROUTES.contextItem);
const linkOpen = query.text('link', { push: true });
const editOpen = query.text('edit', { push: true });
const linking = computed({ get: () => linkOpen.value === '1', set: (isOpen) => { linkOpen.value = isOpen ? '1' : ''; } });
const editing = computed({ get: () => editOpen.value === '1', set: (isOpen) => { editOpen.value = isOpen ? '1' : ''; } });
const forgetting = ref(false);
const removing = ref('');

const name = computed(() => {
  const parsed = QualifiedName.safeParse(`${String(route.params['system'])}/${String(route.params['local'])}`);
  return parsed.success ? parsed.data : undefined;
});
const view = computed(() => item.view.value.value);
const record = computed(() => view.value?.record);
const title = computed(() => (record.value === undefined ? name.value ?? 'Context' : contextLabel(record.value.decl)));
/** Each choice with the item it loads, when the hub gave it (its title and size). */
const choices = computed(() => (record.value?.decl.choices ?? []).map((choice) => ({ ...choice, target: item.choiceTargets.value.get(choice.to) })));
/** Its text without the title and description the header already shows. */
const body = computed(() => (view.value?.text === undefined || record.value === undefined ? '' : bodyText(view.value.text, record.value.decl)));
const origin = computed(() => (record.value === undefined ? undefined : ORIGIN_WORDS[originOf(record.value)]));
const memory = computed(() => (record.value?.origin?.type === 'memory' ? record.value.origin : undefined));
const fromResource = computed(() => (record.value?.origin?.type === 'resource' ? record.value.origin : undefined));
const admin = computed(() => session.user.value?.role === 'admin');
const metadata = computed(() => item.metadata.value.value);
/** The status actions the person may take on this item (an admin any its status allows; a memory's author hide and restore). */
const owners = context.owners;
const groupList = computed(() => context.groups.tree.value.value?.groups ?? []);
const managed = computed(() => new Set<string>(groupList.value.filter((group) => group.level === 'manage').map((group) => group.id)));
const statusActions = computed(() => (record.value === undefined ? [] : bulkActions([record.value], { admin: admin.value, me: session.user.value?.id, manages: (group: string) => managed.value.has(group) })));
const { nameOf } = useActorNames(chat.pickers.source('person'), () => [
  ...(metadata.value?.statusHistory.map((change) => change.by) ?? []), ...(owners.history.value.value?.items.map((change) => change.by) ?? []),
  ...(record.value?.owner === undefined ? [] : [record.value.owner]),
]);

function said(result: { ok: true; value: ContextBulkResult } | { ok: false; problem: string }): void {
  if (!result.ok) { toasts.error("Couldn't do that", result.problem); return; }
  const words = bulkText(result.value);
  if (words.tone === 'ok') { toasts.ok(words.title, words.body); } else { toasts.error(words.title, words.body); }
  void item.reload();
}
async function moveTo(group: ContextGroupId): Promise<void> { said(await owners.move(group)); }
async function handTo(owner: ActorId): Promise<void> { said(await owners.setOwner(owner)); }
async function revert(change: ContextChangeRecord): Promise<void> {
  const result = await owners.revert(change.id);
  if (!result.ok) { toasts.error("Couldn't put it back", result.problem); return; }
  toasts.ok(result.value.applied ? 'Put back' : 'Proposed', result.value.applied ? undefined : 'Its owner or a manager accepts it in Review.');
  void item.reload();
}
async function decide(args: ContextDecideArgs): Promise<void> {
  const result = await context.proposals.decide(args);
  if (!result.ok) { toasts.error("Couldn't decide that", result.problem); return; }
  const [skipped] = result.value.skipped;
  if (skipped !== undefined) { toasts.error("Couldn't decide that", skipped.reason); return; }
  toasts.ok(result.value.decided[0]?.status === 'rejected' ? 'Rejected' : 'Applied');
  void item.reload();
  void owners.reload();
}

async function reextract(): Promise<void> {
  const result = await item.reextract();
  if (!result.ok) { toasts.error("Couldn't fill its metadata again", result.problem); return; }
  const [failed] = result.value.failed;
  if (failed !== undefined) { toasts.error("Couldn't fill its metadata again", failed.reason); return; }
  const split = result.value.done[0]?.split?.length ?? 0;
  toasts.ok('Metadata filled again', split > 0 ? `Split into ${split} items, one per question.` : undefined);
}

async function setStatus(action: ContextStatusAction, reason: string | undefined): Promise<void> {
  const target = record.value;
  if (target === undefined) { return; }
  const result = await context.review.setStatus({ names: [target.name], action, ...(reason === undefined ? {} : { reason }) });
  if (!result.ok) { toasts.error("Couldn't change its status", result.problem); return; }
  const [skipped] = result.value.skipped;
  if (skipped !== undefined) { toasts.error("Couldn't change its status", skipped.reason); return; }
  toasts.ok(actionDoneText(action, result.value.changed.length, 0));
  if (result.value.changed[0]?.status === 'removed') { await router.replace(links.context()); return; }
  await item.reload();
}
const routeOf = (target: LinkTarget) => targetRoute(target, admin.value);
const navigate = (href: string): void => { void router.push(href); };

/** An injected item, for an admin: its targets with the agents each hits, and how it reads in each agent. */
const injected = adminStores.itemInjected;
const injects = computed(() => admin.value && record.value?.decl.inject !== undefined);
const injectedPage = computed(() => injected.page.value.value);
watch([name, injects], ([next, yes]) => { if (yes && next !== undefined) { void injected.open({ context: next }); } else { injected.close(); } }, { immediate: true });
onBeforeUnmount(() => { injected.close(); });

async function switchInjected(view: InjectionView, on: boolean): Promise<void> {
  if (!(await injected.switchOn(view, on))) { toasts.error("Couldn't switch that", injected.saving.problem.value); }
}

async function reorderInjected(view: InjectionView, order: number | null): Promise<void> {
  if (!(await injected.reorder(view, order))) { toasts.error("Couldn't change its order", injected.saving.problem.value); }
}

onMounted(() => { void chat.access.load(); void context.groups.load(true); });
watch(name, (next) => { if (next !== undefined) { void item.open(next); void owners.open(next); } }, { immediate: true });
context.follow();
onBeforeUnmount(() => { item.close(); owners.close(); });

async function addLink(draft: LinkDraft): Promise<void> {
  const result = await item.addLink(draft);
  if (result.ok) { linking.value = false; toasts.ok('Link added'); }
}

async function removeLink(link: ContextLink): Promise<void> {
  removing.value = linkKey(link);
  const result = await item.removeLink(link);
  removing.value = '';
  if (result.ok) { toasts.ok('Link removed'); } else { toasts.error("Couldn't remove that link", result.problem); }
}

async function forget(): Promise<void> {
  const result = await item.forget();
  forgetting.value = false;
  if (result.ok) { toasts.ok('Forgotten', 'It is left out of every selection and search.'); } else { toasts.error("Couldn't forget it", result.problem); }
}

async function save(draft: MemoryDraft): Promise<void> {
  const result = await item.edit(draft);
  if (!result.ok) { return; }
  toasts.ok('Memory saved');
  await router.replace(links.contextItem(result.value));
}
</script>

<template>
  <AppPage :title="title" :description="record?.decl.title === undefined ? '' : record.decl.description" keep-title>
    <template #crumb>
      <RouterLink :to="links.context()" class="crumb" data-testid="back-to-context"><UiIcon name="chevron-left" :size="14" />Context</RouterLink>
    </template>
    <template v-if="record" #actions>
      <UiButton v-if="memory && record.status !== 'hidden'" icon="edit" data-testid="memory-edit" @click="editing = true">Edit</UiButton>
      <UiButton v-if="memory && record.status !== 'hidden'" icon="forget" data-testid="memory-forget" @click="forgetting = true">Forget</UiButton>
      <UiButton variant="primary" icon="link" data-testid="add-link" @click="linking = true">Add link</UiButton>
    </template>
    <LoadState :loading="item.view.loading.value" :problem="item.view.problem.value" :ready="view !== undefined" :empty="false" :lines="6" @retry="name && item.open(name)">
      <div v-if="view && record && origin" class="layout" data-testid="context-item" :data-context="record.name">
        <div class="main">
          <UiBanner v-if="record.status === 'hidden'" icon="forget" data-testid="context-forgotten">{{ memory ? 'Forgotten' : 'Hidden' }}: it is left out of every selection and search.</UiBanner>
          <UiBanner v-else-if="record.stale" tone="warn" icon="warning">The resource it was made from has changed since; make it again to bring it up to date.</UiBanner>
          <UiCard title="About" compact>
            <dl class="facts" data-testid="context-facts">
              <div><dt>Origin</dt><dd><UiIcon :name="origin.icon" :size="14" /> {{ origin.label }}</dd></div>
              <div><dt>System</dt><dd><code>{{ record.system }}</code></dd></div>
              <div><dt>Seen by</dt><dd>{{ AUDIENCE_WORDS[record.decl.visible] }}</dd></div>
              <div v-if="memory?.scope.to === 'session'"><dt>For</dt><dd>{{ scopeText(memory.scope) }}</dd></div>
              <div v-if="fromResource"><dt>Made from</dt><dd><RouterLink :to="links.resources({ uri: fromResource.uri })" class="uri">{{ fromResource.uri }}</RouterLink><template v-if="fromResource.section"> § {{ fromResource.section }}</template></dd></div>
              <div v-if="fromResource"><dt>Text</dt><dd>{{ fromResource.copy === 'live' ? 'Live: read when loaded' : 'A snapshot' }}</dd></div>
              <div v-if="record.decl.command"><dt>Command</dt><dd><code>/{{ record.decl.command.name }}</code></dd></div>
              <div v-if="record.decl.inject"><dt>Injected into</dt><dd class="chips"><code v-for="target in record.decl.inject.into" :key="target">{{ target }}</code><span class="dim-order">order {{ record.decl.inject.order }}</span></dd></div>
              <div v-if="record.tokens" class="wide"><dt>Size</dt><dd>{{ sizeText(record) }}<template v-if="record.decl.content !== undefined || record.tokens.full > 0">, {{ record.tokens.summary.toLocaleString() }} as a summary</template></dd></div>
              <div><dt>Weight</dt><dd>{{ (record.decl.weight ?? 1).toFixed(2) }}</dd></div>
              <div v-if="record.decl.tags.length > 0"><dt>Tags</dt><dd class="chips"><UiBadge v-for="tag in record.decl.tags" :key="tag">{{ tag }}</UiBadge></dd></div>
              <div><dt>Changed</dt><dd><time :datetime="new Date(record.updatedAt).toISOString()" :title="fullTime(record.updatedAt)">{{ relativeTime(record.updatedAt, now) }}</time></dd></div>
            </dl>
          </UiCard>
          <QuestionCards
            v-if="metadata" :view="metadata" :now="now" :admin="admin" :actions="statusActions" :busy="context.review.acting.busy.value"
            :reextracting="item.reextracting.busy.value" :name-of="nameOf" @reextract="reextract" @status="setStatus"
          />
          <ItemOwnersCards
            :record="record" :groups="groupList" :history="owners.history.value.value" :history-loading="owners.history.loading.value" :history-problem="owners.history.problem.value"
            :proposals="owners.proposals.value.value" :now="now" :busy="owners.acting.busy.value" :busy-id="context.proposals.busyId.value" :name-of="nameOf"
            @move="moveTo" @owner="handTo" @revert="revert" @decide="decide" @retry="owners.reload()"
          />
          <!-- a text that only repeats the title and description above has no card -->
          <UiCard v-if="body !== '' || record.decl.content === undefined" title="Text" compact>
            <div v-if="body !== ''" class="text" data-testid="context-text"><UiMarkdown :source="body" :navigate="navigate" /></div>
            <p v-else class="none">Its system writes this text when it is loaded.</p>
          </UiCard>
          <UiCard v-if="injects" title="Injected into" subtitle="The agents whose system prompts it goes into, and how it reads in each." compact data-testid="context-injected">
            <ul v-if="injectedPage" class="targets">
              <li v-for="target in injectedPage.targets" :key="target.target" class="target" data-testid="context-inject-target">
                <code>{{ target.target }}</code>
                <span class="arrow" aria-hidden="true">→</span>
                <span v-if="target.agents.length > 0" class="chips"><FnPill v-for="agent in target.agents" :key="agent" :name="agent" /></span>
                <span v-else class="none">hits no agent yet</span>
              </li>
            </ul>
            <InjectedList
              per="item" :views="injectedPage?.injections ?? []" :loading="injected.page.loading.value" :problem="injected.page.problem.value" :busy="injected.busyKey.value" :now="now"
              @switch="switchInjected" @reorder="reorderInjected" @retry="name && injected.open({ context: name })"
            />
          </UiCard>
          <ItemHistory :item="{ system: record.system, section: 'context', name: record.name }" />
        </div>
        <div class="side">
          <UiCard v-if="choices.length > 0" :title="`Choices · ${choices.length}`" subtitle="What the model may load next, and when." compact data-testid="context-choices">
            <ul class="choices">
              <li v-for="choice in choices" :key="choice.to">
                <RouterLink :to="links.contextItem(choice.to)" class="choice" data-testid="context-choice">
                  <span class="choice-top">
                    <span class="choice-title">{{ choice.target === undefined ? 'Another item' : contextLabel(choice.target.decl) }}</span>
                    <span v-if="choice.target !== undefined && sizeText(choice.target) !== undefined" class="choice-size">{{ sizeText(choice.target) }}</span>
                  </span>
                  <span class="choice-when">{{ choice.when }}</span>
                </RouterLink>
              </li>
            </ul>
          </UiCard>
          <UiCard :title="`Links out · ${view.links.length}`" subtitle="What this item links to." compact data-testid="links-out">
            <template #actions><UiButton size="sm" variant="ghost" icon="plus" @click="linking = true">Add</UiButton></template>
            <LinkGroups :links="view.links" direction="out" :route-of="routeOf" :removing="removing" empty="It links to nothing yet." @remove="removeLink" />
          </UiCard>
          <UiCard :title="`Links in · ${view.backlinks.length}`" subtitle="What links to this item." compact data-testid="links-in">
            <LinkGroups :links="view.backlinks" direction="in" :route-of="routeOf" empty="Nothing links here yet." />
          </UiCard>
        </div>
      </div>
    </LoadState>
    <LinkDialog v-if="name" v-model:open="linking" :from="name" :busy="item.linking.busy.value" :problem="item.linking.problem.value" @save="addLink" />
    <MemoryDialog v-model:open="editing" :multi-user="chat.access.multiUser.value" :memory="record" :busy="item.saving.busy.value" :problem="item.saving.problem.value" @save="save" />
    <ConfirmDialog
      v-model:open="forgetting" title="Forget this memory?" body="It is turned off and left out of every selection and search. Its record stays, so the runs that used it still say so."
      confirm="Forget" :busy="item.forgetting.busy.value" @confirm="forget"
    />
  </AppPage>
</template>

<style scoped>
.crumb { display: inline-flex; align-items: center; gap: 2px; margin-left: -2px; color: var(--text-dim); font-weight: var(--weight-medium); text-decoration: none; }
.crumb:hover { color: var(--accent); }
.layout { display: grid; gap: var(--space-4); align-items: start; }
.main, .side { display: grid; gap: var(--space-4); min-width: 0; }
.facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 140px), 1fr)); gap: var(--space-3) var(--space-5); margin: 0; }
.facts > .wide { grid-column: span 2; }
.facts > div { display: grid; align-content: start; gap: 2px; min-width: 0; }
.facts dt { color: var(--text-faint); font-size: var(--text-xs); }
.facts dd { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); margin: 0; font-size: var(--text-sm); overflow-wrap: anywhere; }
.chips { gap: var(--space-1); }
.uri { font-family: var(--mono); font-size: var(--text-xs); overflow-wrap: anywhere; }
.text { max-height: 60vh; overflow: auto; }
.choices { display: grid; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.choice { display: grid; gap: 2px; padding: var(--space-2); border-radius: var(--radius); color: var(--text); font-size: var(--text-sm); text-decoration: none; }
.choice:hover { background: var(--surface-2); text-decoration: none; }
.choice:focus-visible { outline: none; box-shadow: var(--ring); }
.choice-top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); min-width: 0; }
.choice-title { font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.choice-size { flex: none; color: var(--text-faint); font-size: var(--text-xs); white-space: nowrap; }
.choice-when { color: var(--text-dim); }
.none { margin: 0; color: var(--text-faint); font-size: var(--text-sm); }
.dim-order { color: var(--text-faint); font-size: var(--text-xs); }
.targets { display: grid; gap: var(--space-1); margin: 0 0 var(--space-3); padding: 0; list-style: none; font-size: var(--text-sm); }
.target { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-2); min-width: 0; }
.target code { overflow-wrap: anywhere; }
.arrow { color: var(--text-faint); }
.target .chips { display: flex; flex-wrap: wrap; }
@media (min-width: 1100px) {
  .layout { grid-template-columns: minmax(0, 1fr) minmax(360px, 440px); }
}
</style>
