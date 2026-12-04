/**
 * Admin › Workers: the switch for handing heavy work to the launcher's workers, the workers connected now, the work
 * queue's numbers, and how responsive the hub has been (with what held its event loop).
 */
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import App from '../app/App.vue';
import { createAppRouter } from '../app/router.ts';
import { STORES } from '../state/stores.ts';
import { fakeCaller, fakeStores } from '../test/fakes.ts';
import { adminNav } from './logic/nav.ts';
import { fakeAdmin, fakeAdminApi, workersView } from './test/fakes.ts';

afterEach(() => { document.body.innerHTML = ''; });

async function open(admin = fakeAdmin({ api: fakeAdminApi() })) {
  const fakes = fakeStores({ signedIn: true, admin });
  const router = createAppRouter(fakes.stores.session, createMemoryHistory());
  await router.push('/admin/workers');
  await router.isReady();
  mount(App, { attachTo: document.body, global: { plugins: [router], provide: { [STORES]: fakes.stores } } });
  await flushPromises();
  return fakes;
}

describe('Admin › Workers', () => {
  it('is in the Activity group of the admin nav', () => {
    const entry = adminNav({ name: 'admin-workers' }).find((one) => one.id === 'workers');
    expect(entry?.active).toBe(true);
    expect(entry?.label).toBe('Workers');
  });

  it('shows the workers, the queue and what held the hub, in plain words', async () => {
    await open();
    const list = document.body.querySelector('[data-testid="workers-list"]');
    expect(list?.textContent).toContain('2 of 2 connected');
    expect(document.body.querySelector('[data-testid="worker-local-1"]')?.textContent).toContain('Working: hub/convert');
    expect(document.body.querySelector('[data-testid="worker-local-2"]')?.textContent).toContain('Waiting');
    expect(document.body.querySelector('[data-testid="workers-held"]')?.textContent).toContain('hub/convert');
    expect(document.body.querySelector('[data-testid="workers-held"]')?.textContent).toContain('2.1 s');
    expect(document.body.querySelector('[data-testid="workers-loop"]')?.textContent).toContain('Stalled in the last minute');
    expect(document.body.querySelector('[data-testid="workers-queue"]')?.textContent).toContain('Done by workers8');
  });

  it('switches handing work to workers off', async () => {
    const { admin } = await open();
    const toggle = document.body.querySelector<HTMLButtonElement>('[data-testid="workers-enabled"] [role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    toggle?.click();
    await flushPromises();
    expect(admin.api.setWorkers.calls.at(-1)?.[0]).toEqual({ enabled: false });
  });

  it('says so when the hub was started with no workers, and the switch stays put', async () => {
    const api = { ...fakeAdminApi(), workers: fakeCaller<'workers'>(() => Promise.resolve(workersView({ mode: 'off', local: 0, workers: [] }))) };
    await open(fakeAdmin({ api }));
    expect(document.body.querySelector('[data-testid="workers-off"]')?.textContent).toContain('FNLOOM_WORKERS=off');
    expect(document.body.querySelector<HTMLButtonElement>('[data-testid="workers-enabled"] [role="switch"]')?.disabled).toBe(true);
  });
});
