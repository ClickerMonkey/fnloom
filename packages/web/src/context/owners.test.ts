/**
 * Context owners on the web: the group tree laid out and folded, group forms
 * read into the hub's update, proposals as rows of before and after with partial apply (only the ticked fields sent),
 * a merge's combined text edited before it is applied, a split's parts chosen and edited, and the pages mounted on
 * fakes: the tree filtering the list, Review for a member with its proposals, and an item's owner, group and history.
 */
import { ContextProposalId, IDS, QualifiedName, type ContextGroupView } from '@fnloom/core';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '../app/App.vue';
import { createAppRouter } from '../app/router.ts';
import { notificationTarget } from '../app/routes.ts';
import { STORES } from '../state/stores.ts';
import { fakeStores } from '../test/fakes.ts';
import GroupTree from './components/GroupTree.vue';
import ProposalCard from './components/ProposalCard.vue';
import { addableGroups, exportText, groupDraft, groupRows, groupUpdate, importFiles, sweepSummaryText } from './logic/groups.ts';
import { acceptArgs, allTicked, byKind, evidenceText, fieldKey, fieldRows, mergeTexts, rejectArgs } from './logic/proposals.ts';
import { memoryRequest, ONLY_ME, PLAIN_OPTIONS } from './logic/context.ts';
import { mayAct, selectable } from './logic/review.ts';
import { bulkText } from './state/owners.ts';
import { contextRecord, fakeContext, reviewGraph, sampleGroups, sampleProposals } from './test/fakes.ts';

const groups = sampleGroups();
const [edit, merge, split] = sampleProposals();
const byId = (id: string): ContextGroupView => { const found = groups.find((group) => group.id === id); if (found === undefined) throw new Error(id); return found; };

describe('groups, the pure parts', () => {
  it('lays the tree out parents first, by name, and leaves folded sub-groups out', () => {
    const rows = groupRows(groups, new Set());
    expect(rows.map((row) => [row.group.id, row.depth])).toEqual([['systems/fs', 0], ['people', 0], ['people/act_ada', 1], ['shared', 0], ['grp_family', 1]]);
    expect(rows.find((row) => row.group.id === 'shared')?.children).toBe(1);
    expect(groupRows(groups, new Set(['shared'])).map((row) => row.group.id)).not.toContain('grp_family');
  });

  it('offers the groups a person may add to, their own first', () => {
    expect(addableGroups(groups, 'act_ada').map((group) => group.id)).toEqual(['people/act_ada', 'shared', 'grp_family']);
  });

  it('reads the group form into the hub\'s update, keeping a well-known group\'s name', () => {
    const family = groupDraft(byId('grp_family'));
    expect(family).toMatchObject({ every: '7', since: 'all', view: { visibility: 'shared' } });
    expect(groupUpdate(byId('grp_family'), { ...family, every: '', findings: ['duplicate'] })).toEqual({
      ok: true, value: {
        id: 'grp_family', name: 'Family', about: 'What the family keeps together.', view: family.view, add: family.add, manage: family.manage, newStatus: null,
        sweep: { every: null, options: { compare: ['same_owner', 'same_group', 'own_vs_shared'], findings: ['duplicate'], since: 'all' } },
      },
    });
    const shared = groupUpdate(byId('shared'), { ...groupDraft(byId('shared')), newStatus: 'pending_approval', since: 'days', days: '14' });
    expect(shared.ok && shared.value).toMatchObject({ newStatus: 'pending_approval', sweep: { options: { since: { days: 14 } } } });
    expect(shared.ok && 'name' in shared.value).toBe(false);
    expect(groupUpdate(byId('grp_family'), { ...family, every: '0' })).toMatchObject({ ok: false });
    expect(groupUpdate(byId('grp_family'), { ...family, name: ' ' })).toEqual({ ok: false, problem: 'Give the group a name.' });
  });

  it('says a sweep in one line, and round-trips exported files', () => {
    expect(sweepSummaryText({ items: 5, compared: 8, proposed: { merge: 1, link: 2 }, cost: 0.0042 })).toBe('5 items, 8 pairs compared: 1 merge, 2 links proposed · $0.0042');
    expect(sweepSummaryText({ items: 0, compared: 0, proposed: {}, cost: 0, problem: 'No decision model.' })).toContain('nothing to propose (No decision model.)');
    const files = [{ path: 'a.md', text: '---\nkey: a\n---\nA.' }, { path: 'b.md', text: '---\nkey: b\n---\nB.' }];
    expect(importFiles(exportText(files))).toEqual(files);
    expect(importFiles('---\nkey: c\n---\nC.')).toEqual([{ path: 'item.md', text: '---\nkey: c\n---\nC.' }]);
  });

  it('writes a memory into the group picked: Shared for everyone, another group by name', () => {
    const draft = { title: '', text: 'Tabs.', share: ONLY_ME, options: PLAIN_OPTIONS };
    expect(memoryRequest({ ...draft, group: 'grp_family' })).toMatchObject({ ok: true, value: { scope: 'user', group: 'grp_family' } });
    expect(memoryRequest({ ...draft, group: 'shared' })).toMatchObject({ ok: true, value: { scope: 'everyone' } });
    expect(memoryRequest({ ...draft, group: '' })).toMatchObject({ ok: true, value: { scope: 'user' } });
  });

  it('lets a manager of an item\'s group act on it, and its owner hide and restore', () => {
    const shared = { ...contextRecord('memory/x'), group: 'shared', owner: IDS.actor.parse('act_ben'), status: 'pending_approval' as const };
    const manager = { admin: false, me: 'act_ada', manages: (group: string) => group === 'shared' };
    expect(mayAct(shared, 'approve', manager)).toBe(true);
    expect(selectable(shared, manager)).toBe(true);
    expect(mayAct(shared, 'approve', { admin: false, me: 'act_ben' })).toBe(false);
    expect(mayAct({ ...shared, status: 'active' }, 'hide', { admin: false, me: 'act_ben' })).toBe(true);
    expect(bulkText({ changed: [], proposed: [{ name: QualifiedName.parse('memory/x'), proposal: ContextProposalId.parse('cpr_x') }], skipped: [] })).toMatchObject({ tone: 'ok', title: 'Proposed' });
  });
});

describe('proposals, the pure parts', () => {
  it('shows each change as before and after per field, only allowed fields tickable', () => {
    if (edit === undefined) throw new Error('no sample');
    const rows = fieldRows(edit);
    expect(rows.map((row) => [row.field, row.before, row.after, row.allowed])).toEqual([['title', 'Lunch', 'Lunch time', false], ['text', 'Lunch is at noon.', 'Lunch is at one.', true]]);
    expect([...allTicked(rows)]).toEqual([fieldKey(edit.items[0] ?? '', 'text')]);
    expect(byKind(sampleProposals()).map((group) => group.kind)).toEqual(['edit', 'merge', 'split']);
  });

  it('accepts whole when every allowed field is ticked, else only the ticked ones', () => {
    if (merge === undefined) throw new Error('no sample');
    const rows = fieldRows(merge);
    expect(acceptArgs(merge, { ticked: allTicked(rows) })).toEqual({ ids: [merge.id], decision: 'accept' });
    const textOnly = new Set([fieldKey(merge.merge?.keep ?? '', 'text')]);
    expect(acceptArgs(merge, { ticked: textOnly })).toEqual({
      ids: [merge.id], decision: 'accept', only: [{ name: merge.merge?.keep, fields: ['text'] }, { name: merge.merge?.drop, fields: [] }],
    });
    expect(rejectArgs(merge, ' Both true. ')).toEqual({ ids: [merge.id], decision: 'reject', note: 'Both true.' });
  });

  it('shows a merge\'s two texts and the combined one, and sends an edited combined text', () => {
    if (merge === undefined) throw new Error('no sample');
    expect(mergeTexts(merge)).toEqual({ drop: 'Lunch is at noon in the kitchen.', keep: 'Lunch: 1pm.', combined: 'Lunch is at one, in the kitchen.' });
    expect(acceptArgs(merge, { ticked: allTicked(fieldRows(merge)), combined: 'Lunch: 1pm, kitchen.' })).toMatchObject({ edits: [{ name: merge.merge?.keep, patch: { text: 'Lunch: 1pm, kitchen.' } }] });
    expect(evidenceText(merge)).toBe('same 93% · 0.91 similar · decide-model');
  });

  it('sends only the split parts kept, and parts edited in place', () => {
    if (split === undefined) throw new Error('no sample');
    const parts = split.parts ?? [];
    expect(acceptArgs(split, { ticked: allTicked(fieldRows(split)), parts, keptParts: new Set([1]) })).toEqual({ ids: [split.id], decision: 'accept', parts: [1] });
    const edited = [{ title: 'Gym', text: 'Gym on Tuesdays.' }, { title: 'Car', text: 'The car is a blue hatchback.' }];
    expect(acceptArgs(split, { ticked: allTicked(fieldRows(split)), parts: edited, keptParts: new Set([0, 1]) })).toMatchObject({ partEdits: edited });
  });
});

describe('the components', () => {
  it('renders the tree and says what was chosen, folded or asked to manage', async () => {
    const wrapper = mount(GroupTree, { props: { groups, selected: 'shared' } });
    expect(wrapper.findAll('[data-testid="group-row"]').map((row) => row.attributes('data-group'))).toEqual(['systems/fs', 'people', 'people/act_ada', 'shared', 'grp_family']);
    expect(wrapper.get('[data-group="shared"] [data-testid="group-proposals"]').text()).toBe('2');
    await wrapper.get('[data-group="grp_family"] [data-testid="group-pick"]').trigger('click');
    expect(wrapper.emitted('select')?.[0]).toEqual(['grp_family']);
    await wrapper.get('[data-group="shared"] [data-testid="group-fold"]').trigger('click');
    expect(wrapper.findAll('[data-testid="group-row"]').map((row) => row.attributes('data-group'))).not.toContain('grp_family');
    await wrapper.get('[data-testid="group-add"]').trigger('click');
    expect(wrapper.emitted('add')?.[0]).toEqual(['shared']);
    await wrapper.get('[data-group="shared"] [data-testid="group-manage"]').trigger('click');
    expect(wrapper.emitted('manage')?.[0]).toEqual(['shared']);
    expect(wrapper.find('[data-group="systems/fs"] [data-testid="group-manage"]').exists()).toBe(false);
    // only an admin is offered a top-level group
    expect(wrapper.find('[data-testid="group-add-top"]').exists()).toBe(false);
    await wrapper.setProps({ topLevel: true });
    await wrapper.get('[data-testid="group-add-top"]').trigger('click');
    expect(wrapper.emitted('add')?.[1]).toEqual([undefined]);
    wrapper.unmount();
  });

  it('applies part of a proposal: unticking a field sends only the rest', async () => {
    if (merge === undefined) throw new Error('no sample');
    const wrapper = mount(ProposalCard, { props: { proposal: merge, now: merge.createdAt } });
    expect(wrapper.get('[data-testid="proposal-merge"]').text()).toContain('Lunch is at noon in the kitchen.');
    const ticks = wrapper.findAll('[data-testid="proposal-tick"]');
    expect(ticks).toHaveLength(2);
    await ticks[1]?.setValue(false);
    await wrapper.get('[data-testid="proposal-combined"] textarea').setValue('Lunch at one.');
    await wrapper.get('[data-testid="proposal-accept"]').trigger('click');
    expect(wrapper.emitted('decide')?.[0]?.[0]).toEqual({
      ids: [merge.id], decision: 'accept', only: [{ name: merge.merge?.keep, fields: ['text'] }, { name: merge.merge?.drop, fields: [] }], edits: [{ name: merge.merge?.keep, patch: { text: 'Lunch at one.' } }],
    });
    wrapper.unmount();
  });

  it('keeps the parts of a split chosen, and shows a proposal read-only to one who can\'t decide it', async () => {
    if (split === undefined || edit === undefined) throw new Error('no sample');
    const wrapper = mount(ProposalCard, { props: { proposal: split, now: split.createdAt } });
    expect(wrapper.findAll('[data-testid="proposal-part"]')).toHaveLength(2);
    await wrapper.findAll('[data-testid="proposal-part-keep"]')[0]?.setValue(false);
    await wrapper.get('[data-testid="proposal-accept"]').trigger('click');
    expect(wrapper.emitted('decide')?.[0]?.[0]).toEqual({ ids: [split.id], decision: 'accept', parts: [1] });
    wrapper.unmount();
    const theirs = mount(ProposalCard, { props: { proposal: { ...edit, mayDecide: false }, now: edit.createdAt } });
    expect(theirs.find('[data-testid="proposal-accept"]').exists()).toBe(false);
    expect(theirs.find('[data-testid="proposal-tick"]').exists()).toBe(false);
    theirs.unmount();
  });
});

describe('the pages', () => {
  const mounted: { unmount: () => void }[] = [];
  async function start(path: string, member = false) {
    const context = fakeContext(reviewGraph(), { actor: IDS.actor.parse('act_ada'), admin: !member });
    const fakes = fakeStores({ signedIn: true, context, member });
    const r = createAppRouter(fakes.stores.session, createMemoryHistory());
    await r.push(path);
    await r.isReady();
    const app = mount(App, { attachTo: document.body, global: { plugins: [r], provide: { [STORES]: fakes.stores } } });
    mounted.push(app);
    await flushPromises();
    return { ...fakes, context, router: r, app };
  }
  beforeEach(() => { document.body.innerHTML = ''; });
  afterEach(() => { for (const app of mounted.splice(0)) { app.unmount(); } });

  it('filters the list by the group chosen in the tree', async () => {
    const { app, router: r, context } = await start('/context');
    await app.get('[data-group="grp_family"] [data-testid="group-pick"]').trigger('click');
    await flushPromises();
    expect(String(r.currentRoute.value.query['q'])).toContain('group:grp_family');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { filters: [{ field: 'group', op: 'is', value: 'grp_family' }] } });
  });

  it('adds a top-level group for an admin, and offers none to a member', async () => {
    const { app, context } = await start('/context');
    await app.get('[data-testid="group-add-top"]').trigger('click');
    await flushPromises();
    const dialog = document.body.querySelector('[data-testid="group-form"]')?.closest('[role="dialog"]');
    expect(dialog?.textContent).toContain('New top-level group');
    const name = document.body.querySelector<HTMLInputElement>('[data-testid="group-name"] input');
    if (name === null) throw new Error('no name field');
    name.value = 'Clubs';
    name.dispatchEvent(new Event('input'));
    document.body.querySelector<HTMLFormElement>('[data-testid="group-form"]')?.requestSubmit();
    await flushPromises();
    const sent = context.api.addGroup.calls.at(-1)?.[0];
    expect(sent).toMatchObject({ name: 'Clubs', view: { visibility: 'private' } });
    expect(sent && 'parent' in sent).toBe(false);
    for (const app of mounted.splice(0)) { app.unmount(); }
    const member = await start('/context', true);
    expect(member.app.find('[data-testid="group-add-top"]').exists()).toBe(false);
  });

  it('shows Review to a member, with the proposals they decide, and decides one in part', async () => {
    const { app, context } = await start('/context?tab=review', true);
    expect(app.find('[data-testid="context-review"]').exists()).toBe(true);
    expect(app.find('[data-testid="new-context-setting"]').exists()).toBe(false);
    expect(app.findAll('[data-testid="proposal"]').map((one) => one.attributes('data-kind'))).toEqual(['edit', 'merge', 'split']);
    await app.get('[data-proposal="cpr_edit1"] [data-testid="proposal-accept"]').trigger('click');
    await flushPromises();
    expect(context.owners.decided.at(-1)).toEqual({ ids: ['cpr_edit1'], decision: 'accept' });
    expect(app.findAll('[data-testid="proposal"]').map((one) => one.attributes('data-proposal'))).not.toContain('cpr_edit1');
  });

  it('shows an item\'s owner, group and history, and moves it', async () => {
    const { app, context } = await start('/context/fs/guide');
    expect(app.get('[data-testid="context-owner"]').text()).toContain('Owner');
    expect(app.findAll('[data-testid="context-change"]').map((one) => one.attributes('data-action'))).toEqual(['status', 'edit', 'create']);
    expect(app.findAll('[data-testid="context-revert"]')).toHaveLength(1);
    await app.get('[data-testid="context-move-to"] select').setValue('grp_family');
    await app.get('[data-testid="context-move"]').trigger('click');
    await flushPromises();
    expect(context.owners.moved).toEqual([{ names: ['fs/guide'], group: 'grp_family' }]);
  });

  it('opens Review from a context notification', async () => {
    expect(await notificationTarget({ context: '', tab: 'review' }, () => Promise.resolve(undefined))).toEqual({ name: 'context', query: { tab: 'review' } });
    expect(await notificationTarget({ context: 'memory/x' }, () => Promise.resolve(undefined))).toMatchObject({ name: 'context-item', params: { system: 'memory', local: 'x' } });
  });
});
