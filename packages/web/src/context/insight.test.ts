/**
 * The Context page group first: which tabs show for every group and for one group (by level), "Just this group"
 * remembered per person and turning the list's group filter from the subtree into the group alone, the Search tab's
 * tester filling the trace tree live, the Costs tab's charts and CSV, Activity, Review's answer feedback, the
 * Contributors tab's open-edition text, and the pure parts: the trace as a tree, verdicts, CSV and money.
 */
import { IDS, type ContextGroupView } from '@fnloom/core';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '../app/App.vue';
import { createAppRouter } from '../app/router.ts';
import { STORES } from '../state/stores.ts';
import { fakeStores } from '../test/fakes.ts';
import { changeText, csv, money, scopeOf, subtree, traceTree, verdictText, visibleTabs } from './logic/insight.ts';
import { fakeContext, reviewGraph, sampleGroups, sampleTrace } from './test/fakes.ts';

const groups = sampleGroups();
const group = (id: string): ContextGroupView => { const found = groups.find((one) => one.id === id); if (found === undefined) throw new Error(id); return found; };

describe('the group-first page, the pure parts', () => {
  it('shows every tab to a manager of a group, and hides those a viewer lacks the level for', () => {
    expect(visibleTabs({ group: { level: 'manage' }, admin: false, contributors: 'placeholder' }).map((tab) => tab.value))
      .toEqual(['items', 'settings', 'search', 'sources', 'contributors', 'review', 'costs', 'activity']);
    expect(visibleTabs({ group: { level: 'view' }, admin: false, contributors: 'placeholder' }).map((tab) => tab.value)).toEqual(['items', 'search', 'sources', 'review', 'activity']);
  });

  it('shows Items, Search, Review, Costs, Contributors and All sources for every group, Costs and Contributors to admins only', () => {
    expect(visibleTabs({ group: undefined, admin: true, contributors: 'extension' }).map((tab) => tab.label)).toEqual(['Items', 'Search', 'Review', 'Costs', 'Contributors', 'All sources']);
    expect(visibleTabs({ group: undefined, admin: false, contributors: 'extension' }).map((tab) => tab.label)).toEqual(['Items', 'Search', 'Review', 'All sources']);
  });

  it('scopes a view to a group and those under it, or the group alone', () => {
    expect(scopeOf('', true)).toEqual({});
    expect(scopeOf('shared', false)).toEqual({ group: 'shared' });
    expect(scopeOf('shared', true)).toEqual({ group: 'shared', justThisGroup: true });
    expect(subtree('shared', groups)).toEqual(['shared', 'grp_family']);
    expect(group('grp_family').parent).toBe('shared');
  });

  it('lays a crawl out as a tree, each start with what it imported and the links asked about', () => {
    const tree = traceTree(sampleTrace().nodes);
    expect(tree.map((branch) => branch.node.name)).toEqual(['memory/handbook-overtime']);
    expect(tree[0]?.children.map((branch) => [branch.node.name, branch.node.loaded])).toEqual([['memory/holiday-pay', true], ['memory/night-shifts', false], ['memory/union-contract', false]]);
    expect(tree[0]?.children[0]?.children.map((branch) => branch.node.name)).toEqual(['memory/holiday-calendar']);
    expect(verdictText({ probability: 0.88, threshold: 0.5 })).toBe('yes 0.88 (needs 0.50)');
    expect(verdictText({ probability: 0.21, threshold: 0.5 })).toBe('no 0.21 (needs 0.50)');
  });

  it('writes CSV with quoting, money for small amounts, and the change on the window before', () => {
    expect(csv(['a', 'b'], [['x, y', 1], ['say "hi"', 2]])).toBe('a,b\n"x, y",1\n"say ""hi""",2\n');
    expect(money(0.00255)).toBe('$0.0026');
    expect(money(12.5)).toBe('$12.50');
    expect(changeText(1.2, 1)).toBe('up 20% on the window before');
  });
});

describe('the Context page', () => {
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

  it('lists a group and the groups under it, or with "Just this group" only its own, and remembers the choice', async () => {
    const { app, context, stores } = await start('/context?group=shared');
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { filters: [{ field: 'group', op: 'in', values: ['shared', 'grp_family'] }] } });
    await app.get('[data-testid="just-this-group"] [role="switch"]').trigger('click');
    await flushPromises();
    expect(context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { filters: [{ field: 'group', op: 'is', value: 'shared' }] } });
    expect(stores.layout.contextJust(stores.session.user.value?.id)).toBe(true);
  });

  it('runs a test in the Search tab and shows the trace as a tree, with saved traces and test questions', async () => {
    const { app, insight } = await start('/context?group=shared&tab=search');
    await app.get('[data-testid="trace-question"] textarea').setValue('What is the overtime rate?');
    await app.get('[data-testid="trace-form"]').trigger('submit');
    await flushPromises();
    expect(insight.api.trace.calls.at(-1)?.[0]).toMatchObject({ text: 'What is the overtime rate?', group: 'shared', judge: true, crawl: { maxDepth: 3 } });
    expect(app.findAll('[data-testid="trace-hit"]').map((row) => row.attributes('data-kept'))).toEqual(['yes', 'yes', 'no']);
    expect(app.findAll('[data-testid="trace-node"]')).toHaveLength(5);
    expect(app.get('[data-testid="trace-summary"]').text()).toContain('tokens loaded');
    expect(app.findAll('[data-testid="trace-saved-row"]').length).toBeGreaterThan(0);
    expect(app.findAll('[data-testid="test-question"]')).toHaveLength(2);
    expect(app.get('[data-testid="coverage-map"]').text()).toContain('parking visitors');
  });

  it('draws the Costs tab for a manager: spend over time, breakdowns, top lists, budgets and receipts', async () => {
    const { app } = await start('/context?group=shared&tab=costs');
    expect(app.get('[data-testid="costs-kpis"]').text()).toContain('Top source');
    expect(app.findAll('[data-testid="costs-series"] .column').length).toBe(30);
    expect(app.get('[data-testid="costs-by-source"]').text()).toContain('Handbook (zip)');
    expect(app.get('[data-testid="costs-budgets"]').text()).toContain('Shared › HR budget');
    expect(app.get('[data-testid="costs-receipts"]').text()).toContain('14 seen');
  });

  it('shows Activity, Review’s answer feedback, and what Contributors would hold in the open app', async () => {
    const activity = await start('/context?group=shared&tab=activity');
    expect(activity.app.findAll('[data-testid="activity-entry"]').length).toBe(6);
    const review = await start('/context?group=shared&tab=review');
    expect(review.app.get('[data-testid="review-feedback"]').text()).toContain('It quoted last year’s holiday rate.');
    const contributors = await start('/context?group=shared&tab=contributors');
    expect(contributors.app.get('[data-testid="contributors-placeholder"]').text()).toContain('fnloom Enterprise');
  });

  it('keeps "Just this group" on the hub, and starts from the hub’s choice on another device', async () => {
    const first = await start('/context?group=shared');
    await first.app.get('[data-testid="just-this-group"] [role="switch"]').trigger('click');
    await flushPromises();
    expect(first.insight.api.setPrefs.calls.at(-1)?.[0]).toEqual({ justThisGroup: true });
    // another device: nothing cached here, the hub says on
    for (const app of mounted.splice(0)) { app.unmount(); }
    const fakes = fakeStores({ signedIn: true, context: fakeContext(reviewGraph(), { actor: IDS.actor.parse('act_ada'), admin: true }) });
    fakes.insight.double.prefs = { justThisGroup: true };
    const r = createAppRouter(fakes.stores.session, createMemoryHistory());
    await r.push('/context?group=shared');
    await r.isReady();
    const app = mount(App, { attachTo: document.body, global: { plugins: [r], provide: { [STORES]: fakes.stores } } });
    mounted.push(app);
    await flushPromises();
    expect(fakes.context.api.list.calls.at(-1)?.[0]).toMatchObject({ query: { filters: [{ field: 'group', op: 'is', value: 'shared' }] } });
  });

  it('lets a manager set and clear the group’s budget from its Costs tab, and says why one above the hub budget is refused', async () => {
    const { app, insight, stores } = await start('/context?group=shared&tab=costs');
    await app.get('[data-testid="group-budget-amount"] input').setValue('25');
    await app.get('[data-testid="group-budget-form"]').trigger('submit');
    await flushPromises();
    expect(insight.api.setBudget.calls.at(-1)?.[0]).toMatchObject({ group: 'shared', maxCost: 25, days: 30, onLimit: 'ask' });
    expect(stores.toasts.items.at(-1)?.body).toContain('more than the hub budget of $10.00');
    await app.get('[data-testid="group-budget-amount"] input').setValue('4');
    await app.get('[data-testid="group-budget-form"]').trigger('submit');
    await flushPromises();
    expect(insight.api.setBudget.calls.at(-1)?.[0]).toMatchObject({ maxCost: 4 });
    expect(stores.toasts.items.at(-1)?.title).toBe('Budget set');
  });

  it('hides Costs and Settings from someone who only views a group', async () => {
    const { app } = await start('/context?group=systems/fs&tab=costs', true);
    const labels = app.findAll('[data-testid="context-tabs"] [role="tab"]').map((tab) => tab.text());
    expect(labels.some((label) => label.startsWith('Costs'))).toBe(false);
    expect(labels.some((label) => label.startsWith('Settings'))).toBe(false);
  });
});
