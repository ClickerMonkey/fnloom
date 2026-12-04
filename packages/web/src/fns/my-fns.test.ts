/**
 * My fns (`/my-fns`): the words for each saved fn's kind and who may use it, the list narrowed by words, and the page
 * for a member: its rows (kind, why one can't run), Edit on an llm fn only, the fn modal from a name, New llm fn, and
 * the nav entry everyone has.
 */
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '../app/App.vue';
import { createAppRouter } from '../app/router.ts';
import { STORES } from '../state/stores.ts';
import { fakeStores } from '../test/fakes.ts';
import { editsOnPage, kindWords, matchingFns, visibilityWords } from './logic/my-fns.ts';
import { SAMPLE_MY_FNS } from './test/fakes.ts';

async function visit(path: string) {
  const fakes = fakeStores({ signedIn: true, member: true });
  const router = createAppRouter(fakes.stores.session, createMemoryHistory());
  await router.push(path);
  await router.isReady();
  const app = mount(App, { attachTo: document.body, global: { plugins: [router], provide: { [STORES]: fakes.stores } } });
  await flushPromises();
  return { ...fakes, router, app };
}

function find(selector: string): HTMLElement {
  const el = document.body.querySelector<HTMLElement>(selector);
  if (el === null) { throw new Error(`no ${selector}`); }
  return el;
}

beforeEach(() => { document.body.innerHTML = ''; });
afterEach(() => { document.body.innerHTML = ''; });

describe('the words of My fns', () => {
  it('names each kind as people do, and edits only an llm fn on a page', () => {
    expect(['hub/llm', 'code/program', 'api/request', 'database/query', 'input/form', 'widgets/table'].map(kindWords)).toEqual(['llm fn', 'code fn', 'api fn', 'query', 'form', 'widgets/table']);
    expect(SAMPLE_MY_FNS.map(editsOnPage)).toEqual([true, false]);
    expect(SAMPLE_MY_FNS.map(visibilityWords)).toEqual(['Only me', 'Everyone']);
  });

  it('narrows by every word typed, over the name, what it does and its kind', () => {
    expect(matchingFns(SAMPLE_MY_FNS, '').map((fn) => fn.name)).toEqual(['hub/triage_ticket', 'code/price_with_tax']);
    expect(matchingFns(SAMPLE_MY_FNS, 'CODE tax').map((fn) => fn.name)).toEqual(['code/price_with_tax']);
    expect(matchingFns(SAMPLE_MY_FNS, 'llm queue').map((fn) => fn.name)).toEqual(['hub/triage_ticket']);
    expect(matchingFns(SAMPLE_MY_FNS, 'nothing like it')).toEqual([]);
  });
});

describe('the My fns page', () => {
  it('lists a member\'s saved fns with their kind and why one can\'t run, Edit on the llm fn only', async () => {
    const { app } = await visit('/my-fns');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-my-fn]')];
    expect(rows.map((row) => row.dataset['myFn'])).toEqual(['hub/triage_ticket', 'code/price_with_tax']);
    expect(rows[0]?.textContent).toContain('llm fn');
    expect(rows[1]?.textContent).toContain('code fn');
    expect(rows[1]?.querySelector('[data-testid="my-fn-blocked"]')?.textContent).toContain('waiting for an admin to allow api.tax.example for tax_key');
    expect(rows[0]?.querySelector('[data-testid="my-fn-edit"]')).not.toBeNull();
    expect(rows[1]?.querySelector('[data-testid="my-fn-edit"]')).toBeNull();
    app.unmount();
  });

  it('opens an llm fn\'s editor, a fn\'s page (the fn modal) from its name, and New llm fn', async () => {
    const { app, router } = await visit('/my-fns');
    find('[data-my-fn="hub/triage_ticket"] [data-testid="my-fn-edit"]').click();
    await vi.waitUntil(() => router.currentRoute.value.path !== '/my-fns');
    expect(router.currentRoute.value.path).toBe('/llm-fns/hub/triage_ticket');
    await router.push('/my-fns');
    await vi.waitUntil(() => document.querySelector('[data-my-fn]') !== null);
    find('[data-my-fn="code/price_with_tax"] [data-testid="my-fn-open"]').click();
    await vi.waitUntil(() => router.currentRoute.value.query['fn'] !== undefined);
    expect(router.currentRoute.value.query['fn']).toBe('code/price_with_tax');
    await router.push('/my-fns');
    await vi.waitUntil(() => document.querySelector('[data-testid="my-fns-new-llm"]') !== null);
    find('[data-testid="my-fns-new-llm"]').click();
    await vi.waitUntil(() => router.currentRoute.value.path !== '/my-fns');
    expect(router.currentRoute.value.path).toBe('/llm-fns/new');
    app.unmount();
  });

  it('says what to do when nothing is saved yet, and is in everyone\'s nav', async () => {
    const fakes = fakeStores({ signedIn: true, member: true });
    fakes.fns.myFns.call = () => Promise.resolve([]);
    const router = createAppRouter(fakes.stores.session, createMemoryHistory());
    await router.push('/my-fns');
    await router.isReady();
    const app = mount(App, { attachTo: document.body, global: { plugins: [router], provide: { [STORES]: fakes.stores } } });
    await flushPromises();
    expect(document.body.textContent).toContain('You haven’t saved any fns yet');
    expect([...document.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/my-fns' && a.textContent.includes('My fns'))).toBe(true);
    app.unmount();
  });
});
