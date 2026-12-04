/**
 * The API services admin page (moved here from the web app's admin): API services are records of the one `api`
 * instance. A service's draft and the record it saves (its name from the label, never a secret, no OAuth); the queries
 * the page sends (words and filters run in the hub's database); the store adding, changing (by the version it read) and
 * removing a service as a record and finding its fns by name; and the page moving between the list and a service.
 */
import { DataRecord, Json, mintId, RecordQuery, type ConnectKey } from '@fnloom/core';
import { ClientRuntime } from '@fnloom/sdk/client';
import { authDraft } from '@fnloom/sdk/client-ui';
import { fakeHost, fakeHub } from '@fnloom/sdk/client-ui/testing';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_SERVICES_PAGE, ApiService } from '../shared/index.ts';
import apiClient from './index.ts';
import { API_AUTH_KINDS, apiServiceDraft, apiServiceValue, SERVICE_TYPE, serviceFnsQuery, servicePath, serviceQuery, servicesAt, servicesQuery } from './logic.ts';
import { ApiServicesStore } from './state.ts';

afterEach(() => { document.body.innerHTML = ''; });
const LINEAR = ApiService.parse({ name: 'linear', label: 'Linear', baseUrl: 'https://api.linear.app', auth: { kind: 'bearer', per: 'shared' } });
const key = (name: string): ConnectKey => ApiService.shape.name.parse(name);

/** A service as the hub keeps it. */
const record = (service: ApiService, version = 1): DataRecord => DataRecord.parse({ id: mintId('record'), type: SERVICE_TYPE, value: Json.parse(service), title: service.label, version, createdAt: 1, updatedAt: 1 });

describe('an API service draft', () => {
  it('saves its name from the label, never a typed secret, and refuses OAuth (a service names no sign-in endpoints)', () => {
    const draft = { ...apiServiceDraft(), label: 'Linear tickets', baseUrl: 'https://api.linear.app', auth: { ...authDraft({ kind: 'bearer', per: 'shared' }), token: 'typed' }, timeout: '10', maxBody: '2' };
    const checked = apiServiceValue(draft);
    expect(checked.ok && checked.service).toEqual({ name: 'linear-tickets', label: 'Linear tickets', baseUrl: 'https://api.linear.app', allowPrivate: false, auth: { kind: 'bearer', per: 'shared' }, timeout: 10_000, maxBody: 2048 });
    // an admin's switches are kept: private addresses, and an agent-added service stays its person's until shared
    const own = apiServiceDraft(ApiService.parse({ name: 'mine', label: 'Mine', baseUrl: 'https://mine.test', privateTo: 'act_ann' }));
    expect(own).toMatchObject({ shared: false, privateTo: 'act_ann', allowPrivate: false });
    expect(apiServiceValue({ ...own, allowPrivate: true })).toMatchObject({ ok: true, service: { allowPrivate: true, privateTo: 'act_ann' } });
    const shared = apiServiceValue({ ...own, shared: true });
    expect(shared.ok && shared.service.privateTo).toBeUndefined();
    expect(apiServiceDraft(checked.ok ? checked.service : undefined)).toMatchObject({ name: 'linear-tickets', timeout: '10', maxBody: '2', auth: { kind: 'bearer', per: 'shared', token: '' } });
    const problem: unknown = expect.any(String);
    expect(apiServiceValue({ ...draft, name: 'Linear!' })).toMatchObject({ ok: false, problems: { name: problem } });
    expect(apiServiceValue({ ...draft, baseUrl: 'api.linear.app' }).ok).toBe(false);
    expect(apiServiceValue({ ...draft, auth: { ...draft.auth, kind: 'oauth', per: 'person' } }).ok).toBe(false);
    expect(API_AUTH_KINDS).not.toContain('oauth');
  });

  it('asks the hub\'s database: the services by words or by label, one by name, its fns by name; and reads the page path', () => {
    expect(servicesQuery('')).toEqual({ type: 'api/Service', query: { limit: 100, sort: [{ field: 'label', dir: 'asc' }] } });
    expect(servicesQuery(' linear ')).toEqual({ type: 'api/Service', query: { limit: 100 }, search: 'linear' });
    expect(serviceQuery('linear').query?.filters).toEqual([{ field: 'name', op: 'is', value: 'linear' }]);
    expect(serviceFnsQuery('linear').filters).toEqual([{ field: 'system', op: 'is', value: 'api' }, { field: 'name', op: 'contains', value: 'api/linear.' }]);
    expect(servicesAt([])).toEqual({ kind: 'list' });
    expect(servicesAt(['linear', 'settings'])).toEqual({ kind: 'service', service: 'linear', tab: 'settings' });
    expect(servicesAt(['linear', 'tools'])).toEqual({ kind: 'missing' });
    expect(servicePath('linear')).toEqual(['linear']);
  });
});

/** The hub's records of services in memory: a `name is` filter and words narrow a page, a save adds or replaces, a remove removes. */
function world(kept: DataRecord[] = [record(LINEAR)]) {
  const valueOf = (row: DataRecord, field: string): unknown => (typeof row.value === 'object' && row.value !== null && !Array.isArray(row.value) ? row.value[field] : undefined);
  const made = fakeHub({
    records: (body) => {
      const query = RecordQuery.parse(body);
      const named = query.query?.filters?.find((filter) => filter.field === 'name' && filter.op === 'is');
      const words = query.search?.toLowerCase();
      return { items: kept.filter((row) => (named === undefined || !('value' in named) || valueOf(row, 'name') === named.value) && (words === undefined || JSON.stringify(row.value).toLowerCase().includes(words))) };
    },
    saveRecord: (body) => {
      const save = z.object({ id: z.string().optional(), value: Json }).parse(body);
      const id = save.id;
      const value = save.value;
      const before = kept.find((row) => row.id === id);
      const next = DataRecord.parse({ ...(before ?? record(ApiService.parse(value))), value, version: (before?.version ?? 0) + 1 });
      kept.splice(0, kept.length, ...kept.filter((row) => row.id !== next.id), next);
      return next;
    },
    removeRecord: (body) => {
      const id: unknown = Reflect.get(Object(body), 'id');
      const before = kept.length;
      kept.splice(0, kept.length, ...kept.filter((row) => row.id !== id));
      return { removed: kept.length < before };
    },
    fns: () => ({ items: [] }),
  });
  return { ...made, kept, store: new ApiServicesStore(made.hub) };
}

describe('the API services store', () => {
  it('lists and opens services as records, with the fns sent to them', async () => {
    const { store, calls } = world();
    await store.load('lin');
    expect(store.list.value.value?.map((row) => row.service.name)).toEqual(['linear']);
    await store.show(key('linear'));
    expect(store.service.value.value?.service).toEqual(LINEAR);
    expect(calls['fns']?.at(-1)).toEqual(serviceFnsQuery('linear'));
    await store.show(key('gone'));
    expect(store.service.value.value).toBeUndefined();
  });

  it('adds a service once by its name, changes one by the version it read, and removes it', async () => {
    const { store, calls, kept } = world();
    const board = ApiService.parse({ name: 'board', label: 'Board', baseUrl: 'https://board.test' });
    expect((await store.save(board)).ok).toBe(true);
    expect(await store.save(board)).toMatchObject({ ok: false });
    expect(store.saving.problem.value).toContain('named board already');
    await store.show(key('linear'));
    const row = store.service.value.value;
    if (row === undefined) throw new Error('no service');
    const changed = await store.save({ ...LINEAR, label: 'Linear (EU)' }, row);
    expect(changed).toMatchObject({ ok: true, value: { version: 2, service: { label: 'Linear (EU)' } } });
    expect(calls['saveRecord']?.at(-1)).toMatchObject({ id: row.id, expect: 1 });
    expect(store.service.value.value?.service.label).toBe('Linear (EU)');
    expect(await store.remove(row)).toBe(true);
    expect(kept.map((left) => left.value)).toEqual([expect.objectContaining({ name: 'board' })]);
  });
});

/** The api client build, loaded into the SDK's runtime as the app loads it. */
const runtime = new ClientRuntime({
  online: () => true, act: () => Promise.reject(new Error('no actions here')), invoke: () => Promise.reject(new Error('no runs here')),
  submit: () => Promise.reject(new Error('no forms here')), follow: () => Promise.reject(new Error('no deliveries here')),
});
runtime.register(apiClient);

describe('the API services page', () => {
  async function page(path: readonly string[] = [], query: Record<string, string> = {}) {
    const made = world();
    const view = fakeHost({ hub: made.hub, system: 'api', page: API_SERVICES_PAGE, path, query });
    const mounted = runtime.pageView('api', API_SERVICES_PAGE, { path, host: view.host });
    if (mounted === undefined) { throw new Error('the page should mount'); }
    const wrapper = mount(mounted.component, { props: mounted.props, global: { provide: view.provide }, attachTo: document.body });
    await flushPromises();
    return { wrapper, ...made, ...view };
  }

  it('lists the services with how they sign in, and opens one', async () => {
    const { wrapper, moves } = await page();
    const row = wrapper.find('[data-testid="api-services"] [data-service="linear"]');
    expect(row.text()).toContain('Shared sign-in');
    await row.find('a').trigger('click', { button: 0 });
    expect(moves).toEqual([{ path: ['linear'] }]);
  });

  it('adds a service from the dialog and goes to it', async () => {
    const { wrapper, moves, notes, kept } = await page([], { add: '1' });
    await wrapper.find('[data-testid="service-label"] input').setValue('Status board');
    await wrapper.find('[data-testid="service-base-url"] input').setValue('https://status.test');
    await wrapper.find('[data-testid="add-service-save"]').trigger('click');
    await flushPromises();
    expect(kept.map((row) => ApiService.safeParse(row.value).data?.name)).toContain('status-board');
    expect(notes[0]?.title).toBe('Added Status board');
    expect(moves.at(-1)).toEqual({ path: ['status-board'], query: {} });
  });

  it('shows one service with its facts and fns, saves its settings and removes it', async () => {
    const { wrapper, calls, moves } = await page(['linear']);
    expect(wrapper.find('[testid="service-facts"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="service-connections"]').text()).toContain('Set its shared sign-in');
    await wrapper.find('[data-pick="settings"]').trigger('click');
    expect(moves).toContainEqual({ path: ['linear', 'settings'] });
    const settings = await page(['linear', 'settings']);
    await settings.wrapper.find('[data-testid="service-settings"]').trigger('submit');
    await flushPromises();
    expect(settings.calls['saveRecord']?.at(-1)).toMatchObject({ type: 'api/Service', expect: 1 });
    await settings.wrapper.find('[data-testid="service-remove"]').trigger('click');
    await settings.wrapper.find('[data-action="confirm"]').trigger('click');
    await flushPromises();
    expect(settings.calls['removeRecord']).toHaveLength(1);
    expect(settings.moves.at(-1)).toEqual({ path: [] });
    expect(calls['records']?.length).toBeGreaterThan(0);
  });
});
