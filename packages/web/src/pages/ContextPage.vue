<script setup lang="ts">
/**
 * Every context item the person may see (`/context`), searched, filtered and sorted by the hub with the list's query in
 * the URL (`q`: words, origin, system, tags, status, asker...), page by page. Text is the hub's one search (words, and
 * meaning when an embedder is up, which the box's placeholder says, over each item and its heading sections), best
 * first unless a sort is chosen (last modified among them), each row saying how it was found and, under it, each
 * index's scores (`FoundScores`: the combined rank, words, meaning, a niche weight, the search decision's verdict). An
 * "Advanced" disclosure holds the rest of the search's options (`SearchOptions`: match, what meaning compares, memory
 * scopes, niches, items by name, judging, rows per page), kept in the URL (`?search=`). The admin's context search
 * decision judges the search only when turned on there; what it
 * left out is listed, collapsed, under the results (`LeftOut`), and a quiet refresh never judges again. "Context"
 * (`?remember=1`) writes a memory (every other context option folded under Advanced) and "From a resource" (`?from=1`)
 * makes context from one; each opens the item it made. Live: a change to any item refreshes the list quietly.
 *
 * Context as questions: quick filters by status (with how many items have each) and by who
 * asked; rows show their question, status and markers; an admin selects items (anyone else their own memories) and
 * approves, hides, restores or confirms their removal in bulk, with a reason. The Review tab (`?tab=review`, everyone,
 * its count in the tab bar) holds the setting for new context (admins), the queue of duplicates, contradictions and
 * items waiting for approval or removal that the person decides, and the proposed changes waiting for them.
 *
 * Context owners: the group tree beside the list (`GroupTree`) filters it to a
 * group (a `group is …` filter in the list's own query); a manager opens a group's settings (`GroupDialog`: rules,
 * new-item policy, sweep, export and import, removal) or adds a group under it. A new memory goes in a group the
 * person may add to (their own by default).
 *
 * Plans (`hub/ctx_plan`, `components/plans/`): "New plan" in the header's actions starts one in a new chat, and the
 * Plans tab (`?tab=plans`, everyone) lists them and opens one in the plan modal.
 */
import type {
  ContextDecideArgs, ContextFile, ContextFromResourceArgs, ContextGroupAddArgs, ContextGroupId, ContextGroupUpdateArgs, ContextListItem, ContextMergeArgs, ContextReviewEntry,
  ContextStatusAction, NewContextStatus, QualifiedName,
} from '@fnloom/core';
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import AppPage from '../app/AppPage.vue';
import { links, ROUTES } from '../app/routes.ts';
import { useRouteQuery } from '../app/url.ts';
import LoadState from '../admin/components/LoadState.vue';
import BulkBar from '../context/components/BulkBar.vue';
import ContextRow from '../context/components/ContextRow.vue';
import FromResourceDialog from '../context/components/FromResourceDialog.vue';
import MemoryDialog from '../context/components/MemoryDialog.vue';
import ReviewPanel from '../context/components/ReviewPanel.vue';
import GroupDialog from '../context/components/GroupDialog.vue';
import GroupTree from '../context/components/GroupTree.vue';
import ProposalsPanel from '../context/components/ProposalsPanel.vue';
import { addableGroups, exportText, ownGroupId } from '../context/logic/groups.ts';
import { proposalTotal } from '../context/logic/proposals.ts';
import StatusFilter from '../context/components/StatusFilter.vue';
import NewPlanButton from '../context/components/plans/NewPlanButton.vue';
import PlansPanel from '../context/components/plans/PlansPanel.vue';
import { useExtensions } from '../extensions/inject.ts';
import { missingAt } from '../pro/missing.ts';
import ProPanel from '../pro/ProPanel.vue';
import ListSearch from '../components/query/ListSearch.vue';
import FoundScores from '../context/components/FoundScores.vue';
import LeftOut from '../context/components/LeftOut.vue';
import SearchOptions from '../context/components/SearchOptions.vue';
import { listSearchOf, optionCount, readSearchOptions, withPer, writeSearchOptions, type ContextSearchOptions } from '../context/logic/search-options.ts';
import { ContextTab, contextPlaceholder, filterOf, isFiltered, sharedFacts, sharedText, type MemoryDraft } from '../context/logic/context.ts';
import { actionDoneText, bulkActions, fieldIs, reviewTotal, selectable, sortsByModified, withFieldIs, type Acting } from '../context/logic/review.ts';
import { useActorNames } from '../state/actor-names.ts';
import { hubListQuery, useListQuery } from '../state/query.ts';
import { useStores } from '../state/stores.ts';
import { UiButton, UiTabs, type TabItem } from '../ui/index.ts';
import { useNow } from '../ui/now.ts';

const { context, resources, toasts, chat, session } = useStores();
const review = context.review;
const finder = resources.search();
const router = useRouter();
const now = useNow();
const query = useRouteQuery(ROUTES.context);
const search = useListQuery('contexts');
const rememberOpen = query.text('remember', { push: true });
const fromOpen = query.text('from', { push: true });
const tabChoice = query.choice('tab', ContextTab, 'items');
const optionsText = query.text('search');
/** The advanced search options, read from and written to `?search=`. */
const options = computed<ContextSearchOptions>({
  get: () => readSearchOptions(optionsText.value),
  set: (next) => { optionsText.value = writeSearchOptions(next); },
});
const optionsSet = computed(() => optionCount(options.value));
/** The Advanced panel: open from the start when any option is set. */
const advancedOpen = ref(optionsSet.value > 0);
const searching = computed(() => (search.value.text ?? '').trim() !== '');

const remembering = computed({ get: () => rememberOpen.value === '1', set: (isOpen) => { rememberOpen.value = isOpen ? '1' : ''; } });
const making = computed({ get: () => fromOpen.value === '1', set: (isOpen) => { fromOpen.value = isOpen ? '1' : ''; } });

const admin = computed(() => session.user.value?.role === 'admin');
const groups = context.groups;
const proposals = context.proposals;
const groupList = computed(() => groups.tree.value.value?.groups ?? []);
const managed = computed(() => new Set<string>(groupList.value.filter((group) => group.level === 'manage').map((group) => group.id)));
const who = computed<Acting>(() => ({ admin: admin.value, me: session.user.value?.id, manages: (group: string) => managed.value.has(group) }));
/** Review is everyone's: each person sees what they decide. */
const extensions = useExtensions();
/** Context sources, while missing (`pro/`). */
const sourcesLocked = computed(() => missingAt(extensions, 'context-tab').find((feature) => feature.id === 'context-sources'));
const tab = computed<ContextTab>({ get: () => tabChoice.value, set: (next) => { tabChoice.value = next; } });
const reviewCount = computed(() => reviewTotal(review.queue.value.value) + proposalTotal(proposals.page.value.value?.counts));
const tabs = computed<TabItem<ContextTab>[]>(() => [
  { value: 'items', label: 'Items', icon: 'book' },
  { value: 'review', label: 'Review', icon: 'check', count: reviewCount.value },
  { value: 'plans', label: 'Plans', icon: 'tree' },
  // a locked tab for context sources (fnloom Pro, coming), for admins while no extension brings them (`pro/`)
  ...(admin.value && sourcesLocked.value !== undefined ? [{ value: 'sources' as const, label: sourcesLocked.value.place.label, icon: sourcesLocked.value.place.icon }] : []),
]);

const selected = ref<ReadonlySet<QualifiedName>>(new Set());
const filter = computed(() => filterOf(withPer(hubListQuery(search.value), options.value), listSearchOf(options.value)));
onMounted(() => {
  void chat.access.load();
  // whether an embedder is up; a chat already read them for its session, which says the same
  if (chat.capabilities.value.value === undefined) { void chat.capabilities.load(undefined); }
});
watch(admin, (isAdmin) => { void review.load(isAdmin); }, { immediate: true });
onMounted(() => { void groups.load(); void proposals.load(); });
const placeholder = computed(() => contextPlaceholder(chat.capabilities.value.value?.meaning === true));
watch(() => JSON.stringify(filter.value), () => { void context.show(filter.value); selected.value = new Set(); }, { immediate: true });
context.follow();

const items = computed(() => context.list.items.value);
const filtered = computed(() => isFiltered(filter.value));
/** What every listed item shares, said once above the list instead of on every row. */
const shared = computed(() => sharedFacts(items.value));
const sharedLine = computed(() => sharedText(shared.value));
const modified = computed(() => sortsByModified(search.value));

// ─── Selecting and acting in bulk ───

const canSelect = (record: ContextListItem): boolean => selectable(record, who.value);
const pickable = computed(() => items.value.filter(canSelect));
const selecting = computed(() => pickable.value.length > 0);
const selectedRecords = computed(() => items.value.filter((record) => selected.value.has(record.name)));
const actions = computed(() => bulkActions(selectedRecords.value, who.value));
const allPicked = computed(() => pickable.value.length > 0 && pickable.value.every((record) => selected.value.has(record.name)));

function toggle(name: QualifiedName): void {
  const next = new Set(selected.value);
  if (next.has(name)) { next.delete(name); } else { next.add(name); }
  selected.value = next;
}

function toggleAll(): void {
  selected.value = allPicked.value ? new Set() : new Set(pickable.value.map((record) => record.name));
}

async function act(action: ContextStatusAction, names: readonly QualifiedName[], reason: string | undefined, key = ''): Promise<void> {
  const result = await review.setStatus({ names: [...names], action, ...(reason === undefined ? {} : { reason }) }, key);
  if (!result.ok) { toasts.error("Couldn't change that", result.problem); return; }
  const { changed, skipped } = result.value;
  const [firstSkipped] = skipped;
  toasts.ok(actionDoneText(action, changed.length, skipped.length), firstSkipped === undefined ? undefined : `${firstSkipped.name}: ${firstSkipped.reason}`);
  const done = new Set<string>(changed.map((change) => change.name));
  selected.value = new Set([...selected.value].filter((name) => !done.has(name)));
  void context.list.refresh();
}

// ─── Review ───

const { nameOf } = useActorNames(chat.pickers.source('person'), () => {
  const setBy = review.setting.value.value?.setBy;
  return setBy === undefined ? [] : [setBy];
});

async function merge(args: ContextMergeArgs, key: string): Promise<void> {
  const result = await review.merge(args, key);
  if (!result.ok) { toasts.error("Couldn't merge them", result.problem); return; }
  toasts.ok('Merged', `Kept ${result.value.kept}; ${result.value.hidden} is hidden.`);
  void context.list.refresh();
}

async function notDuplicate(entry: ContextReviewEntry, key: string): Promise<void> {
  if (entry.other === undefined) { return; }
  const result = await review.notDuplicate({ name: entry.item.name, of: entry.other.name }, key);
  if (!result.ok) { toasts.error("Couldn't clear that flag", result.problem); return; }
  toasts.ok('Not a duplicate', 'The pair won’t be flagged again.');
  void context.list.refresh();
}

async function saveSetting(value: NewContextStatus): Promise<void> {
  const result = await review.saveSetting(value);
  if (result.ok) { toasts.ok('Setting saved'); }
}

async function remember(draft: MemoryDraft): Promise<void> {
  // who sees it is its group's: the person's own by default, or the group picked
  const result = await context.remember(draft);
  if (!result.ok) { return; }
  toasts.ok('Context added', result.value);
  await router.replace(links.contextItem(result.value));
}

// ─── Groups ───

/** The group the list is narrowed to ('' for every group): a `group is …` filter in the list's own query. */
const chosenGroup = computed(() => fieldIs(search.value, 'group') ?? '');
function chooseGroup(group: string): void {
  search.value = withFieldIs(search.value, 'group', group === '' ? undefined : group);
}
const addable = computed(() => addableGroups(groupList.value, session.user.value?.id));
const ownGroup = computed(() => ownGroupId(session.user.value?.id));

const groupOpen = ref(false);
const editingGroup = ref<ContextGroupId | undefined>(undefined);
const parentGroup = ref<ContextGroupId | undefined>(undefined);
const openGroup = computed(() => (editingGroup.value === undefined ? undefined : groups.group(editingGroup.value)));
const openParent = computed(() => (parentGroup.value === undefined ? undefined : groups.group(parentGroup.value)));
function manageGroup(id: ContextGroupId): void { editingGroup.value = id; parentGroup.value = undefined; groupOpen.value = true; }
function newGroup(parent: ContextGroupId): void { editingGroup.value = undefined; parentGroup.value = parent; groupOpen.value = true; }

async function addGroup(args: ContextGroupAddArgs): Promise<void> {
  const result = await groups.add(args);
  if (!result.ok) { return; }
  toasts.ok('Group added', result.value.name);
  editingGroup.value = result.value.id;
  parentGroup.value = undefined;
}

async function saveGroup(args: ContextGroupUpdateArgs): Promise<void> {
  const result = await groups.update(args);
  if (result.ok) { toasts.ok('Group saved', result.value.name); }
}

async function sweepGroup(id: ContextGroupId): Promise<void> {
  const result = await groups.sweep(id);
  if (!result.ok) { toasts.error("Couldn't sweep it", result.problem); return; }
  const made = result.value.proposals.length;
  toasts.ok(made === 0 ? 'Swept: nothing to propose' : `Swept: ${String(made)} proposals`, made === 0 ? undefined : 'They wait in Review.');
  void proposals.load(true);
}

async function exportGroup(id: ContextGroupId): Promise<void> {
  const result = await groups.export(id);
  if (!result.ok) { toasts.error("Couldn't export it", result.problem); return; }
  const url = URL.createObjectURL(new Blob([exportText(result.value.files)], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${id.replace(/[^a-z0-9]+/gi, '-')}.md`;
  link.click();
  URL.revokeObjectURL(url);
}

async function importGroup(id: ContextGroupId, files: ContextFile[]): Promise<void> {
  const result = await groups.import(id, files);
  if (!result.ok) { toasts.error("Couldn't import them", result.problem); return; }
  const { created, updated, proposed, skipped } = result.value;
  const notes = [proposed.length > 0 ? `${String(proposed.length)} proposed` : '', skipped[0] === undefined ? '' : `${skipped[0].path}: ${skipped[0].reason}`].filter((part) => part !== '');
  toasts.ok(`Imported ${String(created.length + updated.length)}`, notes.length === 0 ? undefined : notes.join(' · '));
  void context.list.refresh();
}

async function removeGroup(id: ContextGroupId, moveTo: ContextGroupId | undefined): Promise<void> {
  const result = await groups.remove(id, moveTo);
  if (!result.ok) { return; }
  toasts.ok('Group removed', result.value.moved > 0 ? `${String(result.value.moved)} items moved` : undefined);
  groupOpen.value = false;
  if (chosenGroup.value === id) { chooseGroup(''); }
}

async function decide(args: ContextDecideArgs): Promise<void> {
  const result = await proposals.decide(args);
  if (!result.ok) { toasts.error("Couldn't decide that", result.problem); return; }
  const [skippedOne] = result.value.skipped;
  if (skippedOne !== undefined) { toasts.error("Couldn't decide that", skippedOne.reason); return; }
  const done = result.value.decided[0];
  toasts.ok(done?.status === 'rejected' ? 'Rejected' : done?.status === 'partial' ? 'Partly applied' : 'Applied');
  void context.list.refresh();
  void review.loadQueue();
}
watch(() => proposals.mine.value, () => { void proposals.load(); });

async function fromResource(args: ContextFromResourceArgs): Promise<void> {
  const result = await context.fromResource(args);
  if (!result.ok) { return; }
  const made = [...result.value.created, ...result.value.updated];
  const first = made[0];
  toasts.ok(result.value.created.length > 0 ? `Made ${made.length} context ${made.length === 1 ? 'item' : 'items'}` : 'Context updated', `${result.value.links} links`);
  await router.replace(first === undefined ? links.context() : links.contextItem(first));
}
</script>

<template>
  <AppPage title="Context" description="What agents can be given: systems’ skills and guides, memory, and context made from resources, linked as a graph.">
    <template #actions>
      <NewPlanButton />
      <UiButton icon="file" data-testid="context-from-resource" @click="making = true">From a resource</UiButton>
      <UiButton variant="primary" icon="plus" data-testid="context-remember" @click="remembering = true">Context</UiButton>
    </template>
    <UiTabs v-model="tab" :tabs="tabs" label="Context sections" data-testid="context-tabs">
      <template #default="{ value }">
        <div v-if="value === 'items'" class="with-tree">
          <GroupTree
            :groups="groupList" :selected="chosenGroup" :loading="groups.tree.loading.value" :problem="groups.tree.problem.value"
            @select="chooseGroup" @manage="manageGroup" @add="newGroup"
          />
          <div class="items">
            <ListSearch v-model="search" list="contexts" label="context" :placeholder="placeholder" ranked :count="items.length" :more="context.list.hasMore.value" :partial="context.list.partial.value" data-testid="context-filters">
              <UiButton
                variant="ghost" size="sm" icon="filter" :aria-expanded="advancedOpen ? 'true' : 'false'" aria-controls="context-advanced" data-testid="context-advanced"
                @click="advancedOpen = !advancedOpen"
              >
                Advanced{{ optionsSet > 0 ? ` (${optionsSet})` : '' }}
              </UiButton>
            </ListSearch>
            <SearchOptions v-if="advancedOpen" id="context-advanced" v-model="options" :searching="searching" :meaning="chat.capabilities.value.value?.meaning !== false" :decision="context.judging.value" />
            <StatusFilter v-model="search" :status-counts="review.statusCounts.value.value" :asker-counts="review.askerCounts.value.value" />
            <BulkBar v-if="selected.size > 0" :count="selected.size" :actions="actions" :busy="review.acting.busy.value" @act="act" @clear="selected = new Set()" />
            <LoadState
              :loading="context.list.loading.value && !context.list.loaded.value" :problem="context.list.problem.value" :ready="context.list.loaded.value" :empty="items.length === 0"
              :empty-title="filtered ? 'Nothing matches' : 'No context yet'"
              :empty-body="filtered ? 'Try other words, another status, or every origin.' : 'Systems add their skills and guides here; memory and context made from resources join them.'"
              empty-icon="book" @retry="context.show(filter)"
            >
              <p v-if="sharedLine !== ''" class="shared" data-testid="context-shared">{{ sharedLine }}</p>
              <label v-if="selecting" class="check-all">
                <input type="checkbox" :checked="allPicked" data-testid="context-select-all" @change="toggleAll" />Select every item shown{{ admin ? '' : ' that is yours' }}
              </label>
              <ul class="list" :class="{ refreshing: context.list.loading.value, selecting }" data-testid="context-list">
                <li v-for="record in items" :key="record.name" :class="{ picked: selected.has(record.name) }">
                  <label v-if="selecting" class="check" :class="{ blank: !canSelect(record) }">
                    <input
                      v-if="canSelect(record)" type="checkbox" :checked="selected.has(record.name)" :aria-label="`Select ${record.decl.title ?? record.decl.description}`"
                      data-testid="context-select" :data-context="record.name" @change="toggle(record.name)"
                    />
                  </label>
                  <div class="row-cell">
                    <ContextRow :record="record" :to="links.contextItem(record.name)" :now="now" :shared="shared" :found="record.found" :modified="modified" />
                    <FoundScores :found="record.found" />
                  </div>
                </li>
              </ul>
              <div v-if="context.list.hasMore.value" class="more">
                <UiButton variant="ghost" :loading="context.list.loadingMore.value" data-testid="more" @click="context.list.more()">Show more</UiButton>
              </div>
            </LoadState>
            <LeftOut v-if="context.list.loaded.value" :filtered="context.leftOut.value" />
          </div>
        </div>
        <div v-else-if="value === 'review'" class="review-tab">
          <ProposalsPanel
            v-model:mine="proposals.mine.value" :page="proposals.page.value.value" :loading="proposals.page.loading.value" :problem="proposals.page.problem.value"
            :now="now" :busy-id="proposals.busyId.value" :name-of="nameOf" @retry="proposals.load()" @decide="decide"
          />
          <ReviewPanel
            :show-setting="admin"
            :page="review.queue.value.value" :loading="review.queue.loading.value" :problem="review.queue.problem.value"
            :setting="review.setting.value.value" :setting-busy="review.saving.busy.value" :setting-problem="review.saving.problem.value"
            :now="now" :busy-key="review.busyKey.value" :name-of="nameOf"
            @retry="review.loadQueue(false)" @setting="saveSetting" @status="(action, name, reason, key) => act(action, [name], reason, key)" @merge="merge" @not-duplicate="notDuplicate"
          />
        </div>
        <PlansPanel v-else-if="value === 'plans'" :now="now" />
        <ProPanel v-else-if="value === 'sources' && sourcesLocked" :feature="sourcesLocked" />
      </template>
    </UiTabs>
    <MemoryDialog
      v-model:open="remembering" :multi-user="chat.access.multiUser.value" :groups="addable" :default-group="ownGroup" :busy="context.remembering.busy.value"
      :problem="context.remembering.problem.value" @save="remember"
    />
    <GroupDialog
      v-model:open="groupOpen" :group="openGroup" :parent="openParent" :groups="groupList" :busy="groups.saving.busy.value" :sweeping="groups.sweeping.busy.value"
      :problem="groups.saving.problem.value" :swept="openGroup === undefined ? undefined : groups.swept.value.get(openGroup.id)"
      @add="addGroup" @save="saveGroup" @sweep="sweepGroup" @export="exportGroup" @import="importGroup" @remove="removeGroup"
    />
    <FromResourceDialog
      v-model:open="making" :busy="context.making.busy.value" :problem="context.making.problem.value"
      :found="finder.found.value.value ?? []" :finding="finder.found.loading.value" :find-problem="finder.found.problem.value" @find="finder.search($event)" @save="fromResource"
    />
  </AppPage>
</template>

<style scoped>
.items { display: grid; align-content: start; gap: var(--space-3); min-width: 0; }
.with-tree { display: grid; gap: var(--space-3); min-width: 0; }
.review-tab { display: grid; gap: var(--space-5); min-width: 0; }
@media (min-width: 900px) {
  .with-tree { grid-template-columns: minmax(200px, 260px) minmax(0, 1fr); align-items: start; }
}
.list {
  display: grid; margin: 0; padding: 0; border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--shadow-sm);
  list-style: none; overflow: hidden; transition: opacity var(--fast) var(--ease);
}
.list > li + li { border-top: 1px solid var(--border); }
.list.selecting > li { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: stretch; }
.list > li.picked { background: color-mix(in oklab, var(--accent) 6%, var(--surface)); }
.check { display: grid; place-items: center; width: calc(16px + var(--space-3) * 2); padding-left: var(--space-2); cursor: pointer; }
.check.blank { cursor: default; }
.check input, .check-all input { width: 16px; height: 16px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.check-all { display: inline-flex; align-items: center; gap: var(--space-2); justify-self: start; color: var(--text-dim); font-size: var(--text-sm); cursor: pointer; }
.shared { margin: 0 0 var(--space-2); color: var(--text-dim); font-size: var(--text-sm); }
.refreshing { opacity: 0.7; }
.row-cell { display: grid; min-width: 0; }
.more { display: flex; justify-content: center; }
</style>
