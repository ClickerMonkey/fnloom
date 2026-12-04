/**
 * The Files tab's panes, each mounted on its own over the fake machine (with stand-ins that work like the app's
 * fields): search with its toggles and folder, quick open by keyboard, a file's history a page at a time, a picture's
 * before and after, the comment box with its photos, a folder's crumbs, filter, thumbnails and zip, one commit's files,
 * the repository history with its search and paging, the work tree's changes, and a comment thread's actions — and
 * what each shows when the machine answers with nothing, or with a problem.
 */
import type { ButtonProps, DialogProps, IconProps, InputProps, LoadStateProps, PageHost, SelectProps, SharedComponents, TextareaProps } from '@fnloom/sdk';
import { flushPromises, mount, type DOMWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, type FunctionalComponent } from 'vue';
import type { Comment, CommitLine, CommitView, FileDiff, FileLog, FolderView, GitStatusView, PathList, RepoHistory, SearchHits } from '../../../shared/files-page.ts';
import type { FilesApi, PhotoData, SearchQuery } from './api.ts';
import ChangesPane from './ChangesPane.vue';
import CommentComposer from './CommentComposer.vue';
import CommentThread from './CommentThread.vue';
import CommitPane from './CommitPane.vue';
import ComparePane from './ComparePane.vue';
import type * as Ink from './ink.ts';
import { FakeFilesApi, fakeHost, LOGO_URL, STAND_INS, startingComments } from './fakes.ts';
import FileHistory from './FileHistory.vue';
import FolderPane from './FolderPane.vue';
import HistoryPane from './HistoryPane.vue';
import QuickOpen from './QuickOpen.vue';
import SearchPane from './SearchPane.vue';
import { FILES_CONTEXT, FilesState, QUERY, type FilesContext } from './state.ts';

const shrink = vi.hoisted(() => vi.fn<(file: File) => Promise<PhotoData & { url: string }>>());
vi.mock('./ink.ts', async (original) => ({ ...await original<typeof Ink>(), shrinkPhoto: shrink }));

/** A text field that works with `v-model`, labelled so a test finds it. */
const Input: FunctionalComponent<InputProps, { 'update:modelValue': [value: string] }> = (props, { emit }) =>
  h('input', { 'data-ui': 'Input', 'aria-label': props.label, value: props.modelValue, onInput: (event: Event) => { if (event.target instanceof HTMLInputElement) { emit('update:modelValue', event.target.value); } } });
const Textarea: FunctionalComponent<TextareaProps, { 'update:modelValue': [value: string] }> = (props, { emit }) =>
  h('textarea', { value: props.modelValue, placeholder: props.placeholder, onInput: (event: Event) => { if (event.target instanceof HTMLTextAreaElement) { emit('update:modelValue', event.target.value); } } });
const Select: FunctionalComponent<SelectProps, { 'update:modelValue': [value: string] }> = (props, { emit }) =>
  h('select', { 'data-ui': 'Select', value: props.modelValue, onChange: (event: Event) => { if (event.target instanceof HTMLSelectElement) { emit('update:modelValue', event.target.value); } } },
    props.options.map((o) => h('option', { value: o.value, selected: o.value === props.modelValue }, o.label)));
/** A button that can be disabled, as the app's is. */
const Button: FunctionalComponent<ButtonProps, { click: [] }> = (props, { slots, emit }) =>
  h('button', { 'data-ui': 'Button', type: props.type ?? 'button', disabled: props.disabled === true, onClick: () => { emit('click'); } }, slots['default']?.());
Button.inheritAttrs = false;
const Icon: FunctionalComponent<IconProps> = (props) => h('span', { 'data-ui': 'Icon', 'data-icon': props.name });
/** A dialog with a Close button, drawing nothing while closed. */
const Dialog: FunctionalComponent<DialogProps, { 'update:open': [open: boolean] }> = (props, { slots, emit }) =>
  (props.open ? h('div', { 'data-ui': 'Dialog' }, [slots['default']?.(), h('button', { class: 'close', type: 'button', onClick: () => { emit('update:open', false); } }, 'Close')]) : null);
/** A load state with its Retry and its empty state, as the app's has. */
const LoadState: FunctionalComponent<LoadStateProps, { retry: [] }> = (props, { slots, emit }) => {
  if (props.problem !== '') { return h('div', { class: 'problem' }, [h('p', props.problem), h('button', { class: 'retry', type: 'button', onClick: () => { emit('retry'); } }, 'Retry')]); }
  if (props.loading) { return h('p', { class: 'loading' }, 'Loading'); }
  if (props.empty) { return h('p', { class: 'empty' }, props.emptyTitle); }
  return props.ready ? h('div', slots['default']?.()) : null;
};
LoadState.props = ['loading', 'problem', 'ready', 'empty', 'emptyTitle'];
const PARTS: SharedComponents = { ...STAND_INS, Input, Textarea, Select, Button, Icon, Dialog, LoadState };

/** Something the machine will answer later, so a test sees what shows while it waits. */
function later<T>(): { promise: Promise<T>; give: (value: T) => void; fail: (error: Error) => void } {
  let give: (value: T) => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => { give = resolve; fail = reject; });
  return { promise, give, fail };
}

/** A hub answer that isn't an Error (the panes say it as it is). */
function notAnError(words: string): Promise<never> {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the hub's failures aren't always Errors
  return Promise.reject(words);
}

/** How a pane is mounted: attached to the page, with the Files tab's state provided. */
// a type, not an interface: mount's options are checked as a plain record
type PartMount = { readonly attachTo: HTMLElement; readonly global: { readonly provide: Record<symbol, FilesContext> } };

/** The fake machine typed as the api it stands in for, so a test's machine can answer differently. */
const Machine: new () => FilesApi & Omit<FakeFilesApi, keyof FilesApi> = FakeFilesApi;

/** Mount one pane (`make` mounts it with the options given) over a fake machine, at a place given as the URL query. */
async function part<W>(make: (options: PartMount) => W, options: { api?: FilesApi; query?: Record<string, string>; user?: PageHost['user'] } = {}) {
  const api = options.api ?? new FakeFilesApi();
  const base = fakeHost(PARTS, options.query ?? {});
  const host: PageHost & { readonly toasts: string[] } = options.user === undefined ? base : Object.assign(base, { user: options.user });
  const state = new FilesState(api, host);
  const wrapper = make({ attachTo: document.body, global: { provide: { [FILES_CONTEXT]: { api, host, ui: PARTS, state } } } });
  await flushPromises();
  return { api, host, state, wrapper };
}

/** A field's element, to read what it holds. */
function fieldOf(found: DOMWrapper<Element>): HTMLInputElement | HTMLTextAreaElement {
  const element = found.element;
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) { return element; }
  throw new Error('That is not a field.');
}

/** A pane's button by its words. */
const button = (wrapper: { findAll: (selector: string) => Array<DOMWrapper<Element>> }, words: string) => wrapper.findAll('button').find((b) => b.text() === words);
/** Click a pane's button by its words (failing when there is none). */
async function press(wrapper: { findAll: (selector: string) => Array<DOMWrapper<Element>> }, words: string): Promise<void> {
  const found = button(wrapper, words);
  if (found === undefined) { throw new Error(`There is no ${words} button.`); }
  await found.trigger('click');
  await flushPromises();
}

afterEach(() => { document.body.innerHTML = ''; });

describe('searching the files', () => {
  class SearchApi extends Machine {
    asked: SearchQuery[] = [];
    answer: (query: SearchQuery) => Promise<SearchHits> = (query) => super.search(query);
    override search(query: SearchQuery): Promise<SearchHits> { this.asked.push(query); return this.answer(query); }
  }

  it('searches the open folder with the toggles and include pattern chosen, keeps the words in the URL, and groups matches by file', async () => {
    const api = new SearchApi();
    const { wrapper, host } = await part((o) => mount(SearchPane, o), { api, query: { [QUERY.dir]: 'app/src' } });
    const here = wrapper.find('.here input');
    expect(wrapper.find('.here').text()).toBe('Only in app/src');
    expect(here.element).toHaveProperty("checked", true);
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined();
    await wrapper.find('input[aria-label="Search for"]').setValue('  cart ');
    await wrapper.find('input[aria-label="Files to include"]').setValue(' *.ts ');
    for (const title of ['Match case', 'Whole words', 'Regular expression']) { await wrapper.find(`.toggle[title="${title}"]`).trigger('click'); }
    expect(wrapper.findAll('.toggle').map((t) => t.attributes('aria-pressed'))).toEqual(['true', 'true', 'true']);
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.asked).toEqual([{ query: 'cart', regex: true, caseSensitive: true, word: true, include: '*.ts', path: 'app/src' }]);
    expect(host.query.get(QUERY.search)).toBe('cart');
    expect(wrapper.find('.note').text()).toBe('4 matches in 1 file');
    expect(wrapper.findAll('.group .path').map((p) => p.text())).toEqual(['app/src/main.ts']);
    expect(wrapper.findAll('.group .line .n').map((n) => n.text())).toEqual(['2', '4', '7', '8']);
    await wrapper.find('.group .line').trigger('click');
    expect(host.query.get(QUERY.open)).toBe('app/src/main.ts');
    expect(host.query.get(QUERY.dir)).toBe('app/src');
  });

  it('searches everywhere once "Only in" is unticked, and without an include pattern when none is given', async () => {
    const api = new SearchApi();
    const { wrapper, host } = await part((o) => mount(SearchPane, o), { api, query: { [QUERY.dir]: 'app', [QUERY.search]: 'Checkout' } });
    expect(fieldOf(wrapper.find('input[aria-label="Search for"]')).value).toBe('Checkout');
    await wrapper.find('.here input').setValue(false);
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.asked).toEqual([{ query: 'Checkout', regex: false, caseSensitive: false, word: false, include: undefined, path: undefined }]);
    expect(wrapper.find('.note').text()).toBe('3 matches in 2 files');
    await wrapper.findAll('.group .path').at(1)?.trigger('click');
    expect(host.query.get(QUERY.open)).toBe('app/docs/plan.md');
  });

  it('has no folder to limit to at the roots, and doesn\'t search for blank words', async () => {
    const api = new SearchApi();
    const { wrapper } = await part((o) => mount(SearchPane, o), { api });
    expect(wrapper.find('.here').exists()).toBe(false);
    await wrapper.find('input[aria-label="Search for"]').setValue('   ');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.asked).toEqual([]);
    expect(wrapper.find('.note').exists()).toBe(false);
    await wrapper.find('input[aria-label="Search for"]').setValue('Taipei');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(api.asked[0]?.path).toBeUndefined();
    expect(wrapper.find('.note').text()).toBe('1 match in 1 file');
  });

  it('says when there are more matches than shown, and how many are in sensitive files', async () => {
    const api = new SearchApi();
    api.answer = () => Promise.resolve({ matches: [], hidden: 2, truncated: true });
    const { wrapper } = await part((o) => mount(SearchPane, o), { api, query: { [QUERY.search]: 'secret' } });
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.note').text()).toBe('0 matches in 0 files, and more · 2 in sensitive files not shown');
    expect(wrapper.findAll('.group')).toHaveLength(0);
  });

  it('shows the hub\'s problem, and clears it on the next search', async () => {
    const api = new SearchApi();
    api.answer = () => Promise.reject(new Error('The machine desk is offline.'));
    const { wrapper } = await part((o) => mount(SearchPane, o), { api, query: { [QUERY.search]: '(' } });
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('The machine desk is offline.');
    api.answer = () => notAnError('bad pattern');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('bad pattern');
    api.answer = (query) => new FakeFilesApi().search(query);
    await wrapper.find('input[aria-label="Search for"]').setValue('Taipei');
    await wrapper.find('form').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.bad').exists()).toBe(false);
    expect(wrapper.find('.note').text()).toBe('1 match in 1 file');
  });
});

describe('quick open', () => {
  class PathsApi extends Machine {
    listed = 0;
    answer: () => Promise<PathList> = () => super.paths();
    override paths(): Promise<PathList> { this.listed += 1; return this.answer(); }
  }

  async function opened(api = new PathsApi()) {
    const mounted = await part((o) => mount(QuickOpen, { ...o, props: { open: false, 'onUpdate:open': (now: boolean) => { void mounted.wrapper.setProps({ open: now }); } } }), { api });
    await mounted.wrapper.setProps({ open: true });
    await flushPromises();
    return mounted;
  }

  it('lists the files when it opens, focused on the field, and opens the one picked with the arrows and Enter', async () => {
    const api = new PathsApi();
    const { wrapper, host } = await opened(api);
    expect(api.listed).toBe(1);
    expect(document.activeElement).toBe(fieldOf(wrapper.find('input.field')));
    expect(wrapper.findAll('.match .where').map((m) => m.text())).toHaveLength(7);
    await wrapper.find('input.field').setValue('md');
    expect(wrapper.findAll('.match .where').map((m) => m.text())).toEqual(['app/docs/plan.md', 'app/README.md']);
    expect(wrapper.findAll('[role="option"]').map((o) => o.attributes('aria-selected'))).toEqual(['true', 'false']);
    const input = wrapper.find('input.field');
    await input.trigger('keydown', { key: 'ArrowDown' });
    await input.trigger('keydown', { key: 'ArrowDown' });
    expect(wrapper.findAll('.match.at').map((m) => m.find('.name').text())).toEqual(['README.md']);
    await input.trigger('keydown', { key: 'ArrowUp' });
    await input.trigger('keydown', { key: 'ArrowUp' });
    expect(wrapper.find('.match.at .name').text()).toBe('plan.md');
    await input.trigger('keydown', { key: 'ArrowDown' });
    await input.trigger('keydown', { key: 'Enter' });
    expect(wrapper.props('open')).toBe(false);
    expect(host.query.get(QUERY.open)).toBe('app/README.md');
    expect(wrapper.find('input.field').exists()).toBe(false);
  });

  it('starts afresh each time it opens without listing the files again, and picks by pointer too', async () => {
    const api = new PathsApi();
    const { wrapper, host } = await opened(api);
    await wrapper.find('input.field').setValue('cart');
    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(fieldOf(wrapper.find('input.field')).value).toBe('');
    expect(api.listed).toBe(1);
    await wrapper.find('input.field').setValue('csv');
    await wrapper.find('.match').trigger('mousemove');
    await wrapper.find('.match').trigger('click');
    expect(host.query.get(QUERY.open)).toBe('app/data/people.csv');
    expect(wrapper.props('open')).toBe(false);
  });

  it('does nothing on Enter when no file matches, and ignores other keys', async () => {
    const { wrapper, host } = await opened();
    await wrapper.find('input.field').setValue('zzzz');
    expect(wrapper.findAll('.match')).toHaveLength(0);
    await wrapper.find('input.field').trigger('keydown', { key: 'a' });
    await wrapper.find('input.field').trigger('keydown', { key: 'Enter' });
    expect(wrapper.props('open')).toBe(true);
    expect(host.query.get(QUERY.open)).toBeUndefined();
  });

  it('says it is listing while the machine answers, and when only the first files are listed', async () => {
    const api = new PathsApi();
    const wait = later<PathList>();
    api.answer = () => wait.promise;
    const { wrapper } = await opened(api);
    expect(wrapper.find('.note').text()).toBe('Listing the files…');
    wait.give({ paths: ['a/one.ts', 'a/two.ts'], truncated: true });
    await flushPromises();
    expect(wrapper.findAll('.match')).toHaveLength(2);
    expect(wrapper.find('.note').text()).toBe('Only the first files are listed; a deeper search finds the rest.');
  });

  it('shows why the files couldn\'t be listed, and tries again the next time it opens', async () => {
    const api = new PathsApi();
    api.answer = () => Promise.reject(new Error('The machine desk is offline.'));
    const { wrapper } = await opened(api);
    expect(wrapper.find('.bad').text()).toBe('The machine desk is offline.');
    expect(wrapper.findAll('.match')).toHaveLength(0);
    api.answer = () => Promise.resolve({ paths: ['a/one.ts'], truncated: false });
    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(api.listed).toBe(2);
    expect(wrapper.find('.bad').exists()).toBe(false);
    expect(wrapper.findAll('.match .where').map((m) => m.text())).toEqual(['a/one.ts']);
  });
});

/** Commits for a history, newest first. */
function commitsOf(n: number, from = 0): CommitLine[] {
  return Array.from({ length: n }, (_, i) => ({ hash: `${String(from + i).padStart(4, '0')}${'f'.repeat(36)}`, short: `c${from + i}`, author: 'Ada', time: Date.now() - 60_000, subject: `Change ${from + i}`, parents: [], state: 'pushed' as const }));
}

describe('a file\'s history', () => {
  class LogApi extends Machine {
    logs: Array<{ path: string; skip: number; limit: number }> = [];
    diffs: Array<{ path: string; rev: string | undefined }> = [];
    blobs: string[] = [];
    answerLog: (path: string, skip: number, limit: number) => Promise<FileLog> = (path, skip, limit) => super.log(path, skip, limit);
    answerDiff: (path: string) => Promise<FileDiff> = (path) => super.diff(path);
    override log(path: string, skip: number, limit: number): Promise<FileLog> { this.logs.push({ path, skip, limit }); return this.answerLog(path, skip, limit); }
    override diff(path: string, rev?: string): Promise<FileDiff> { this.diffs.push({ path, rev }); return this.answerDiff(path); }
    override blob(path: string, rev: string) { this.blobs.push(`${path}@${rev}`); return super.blob(path, rev); }
  }

  it('lists the commits that changed a file, marks the local ones, and shows a commit\'s diff of it, closing it again', async () => {
    const api = new LogApi();
    const { wrapper } = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/src/main.ts' } }), { api });
    expect(api.logs).toEqual([{ path: 'app/src/main.ts', skip: 0, limit: 30 }]);
    const commits = wrapper.findAll('.commit');
    expect(commits.map((c) => c.find('.subject').text())).toEqual(['Checkout: pay later', 'Cart keeps its currency', 'First version of the shop']);
    expect(commits.map((c) => c.find('.state.local').exists())).toEqual([true, false, false]);
    expect(commits[0]?.find('.meta').text()).toMatch(/^Ada · \d+m ago$/);
    expect(wrapper.find('[data-ui="Button"]').exists()).toBe(false);
    await commits[0]?.trigger('click');
    await flushPromises();
    expect(api.diffs).toEqual([{ path: 'app/src/main.ts', rev: 'c3f2a9c1e0d4b5a6978812ab34cd56ef78901234' }]);
    expect(commits[0]?.attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.shown .patch .stats').text()).toBe('+2 −1');
    await commits[0]?.trigger('click');
    await flushPromises();
    expect(wrapper.find('.shown').exists()).toBe(false);
    expect(api.diffs).toHaveLength(1);
  });

  it('keeps waiting quietly when a commit\'s diff can\'t be read', async () => {
    const api = new LogApi();
    api.answerDiff = () => Promise.reject(new Error('gone'));
    const { wrapper } = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/src/main.ts' } }), { api });
    await wrapper.findAll('.commit').at(1)?.trigger('click');
    await flushPromises();
    expect(wrapper.find('.shown [data-ui="Skeleton"]').exists()).toBe(true);
    expect(wrapper.find('.bad').exists()).toBe(false);
  });

  it('pages with "Show more" until there are no more commits', async () => {
    const api = new LogApi();
    api.answerLog = (_path, skip) => Promise.resolve({ commits: commitsOf(skip === 0 ? 30 : 5, skip), more: skip === 0 });
    const { wrapper } = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/src/main.ts' } }), { api });
    expect(wrapper.findAll('.commit')).toHaveLength(30);
    await press(wrapper, 'Show more');
    await flushPromises();
    expect(api.logs.map((l) => l.skip)).toEqual([0, 30]);
    expect(wrapper.findAll('.commit')).toHaveLength(35);
    expect(wrapper.findAll('.commit').at(34)?.find('.subject').text()).toBe('Change 34');
    expect(button(wrapper, 'Show more')).toBeUndefined();
  });

  it('says when nothing has changed it yet, and shows the hub\'s problem instead when the log fails', async () => {
    const api = new LogApi();
    api.answerLog = () => Promise.resolve({ commits: [], more: false });
    const { wrapper } = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/new.ts' } }), { api });
    expect(wrapper.find('.note').text()).toBe('No commits have changed this yet.');
    api.answerLog = () => Promise.reject(new Error('app/new.ts isn\'t in git.'));
    await wrapper.setProps({ path: 'app/other.ts' });
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('app/new.ts isn\'t in git.');
    expect(wrapper.find('.note').exists()).toBe(false);
    api.answerLog = () => notAnError('offline');
    await wrapper.setProps({ path: 'app/third.ts' });
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('offline');
  });

  it('loads afresh for another path, closing the commit that was open', async () => {
    const api = new LogApi();
    const { wrapper } = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/src/main.ts' } }), { api });
    await wrapper.find('.commit').trigger('click');
    await flushPromises();
    await wrapper.setProps({ path: 'app/src/cart.ts' });
    await flushPromises();
    expect(api.logs.map((l) => l.path)).toEqual(['app/src/main.ts', 'app/src/cart.ts']);
    expect(wrapper.find('.shown').exists()).toBe(false);
  });

  it('shows a picture\'s before and after in a commit, and a folder\'s commit as its files, without reading a diff', async () => {
    const api = new LogApi();
    const picture = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/assets/logo.png', picture: true } }), { api });
    await picture.wrapper.find('.commit').trigger('click');
    await flushPromises();
    expect(picture.wrapper.findAll('.shown .compare img').map((i) => i.attributes('alt'))).toEqual(['Before', 'After']);
    expect(api.blobs).toEqual(['app/assets/logo.png@c3f2a9c1e0d4b5a6978812ab34cd56ef78901234~1', 'app/assets/logo.png@c3f2a9c1e0d4b5a6978812ab34cd56ef78901234']);
    const folder = await part((o) => mount(FileHistory, { ...o, props: { path: 'app/src', folder: true } }), { api });
    await folder.wrapper.find('.commit').trigger('click');
    await flushPromises();
    expect(folder.wrapper.find('.shown .commit-view .subject').text()).toBe('Checkout: pay later');
    expect(folder.wrapper.find('.shown .commit-view .path').text()).toBe('app/src/main.ts');
    expect(api.diffs).toEqual([]);
  });
});

describe('comparing a picture\'s versions', () => {
  class BlobApi extends Machine {
    asked: string[] = [];
    failing = new Set<string>();
    override blob(path: string, rev: string) {
      this.asked.push(rev);
      if (this.failing.has(rev)) { return Promise.reject(new Error(`${path} wasn't in ${rev}.`)); }
      return Promise.resolve({ mime: 'image/png', data: btoa(rev), size: 4 });
    }
  }

  it('shows the last commit\'s picture beside how it is now, and lays one over the other with a slider', async () => {
    const api = new BlobApi();
    const { wrapper } = await part((o) => mount(ComparePane, { ...o, props: { path: 'app/assets/logo.png', current: LOGO_URL } }), { api });
    expect(api.asked).toEqual(['HEAD']);
    const imgs = wrapper.findAll('.side img');
    expect(imgs.map((i) => i.attributes('src'))).toEqual([`data:image/png;base64,${btoa('HEAD')}`, LOGO_URL]);
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(false);
    await press(wrapper, 'Swipe');
    expect(wrapper.findAll('.seg').map((s) => s.attributes('aria-pressed'))).toEqual(['false', 'true']);
    expect(wrapper.find('.side').exists()).toBe(false);
    expect(wrapper.find('.swipe .under').attributes('src')).toBe(LOGO_URL);
    expect(wrapper.find('.swipe .over').attributes('style')).toContain('inset(0 50% 0 0)');
    await wrapper.find('.slider').setValue('30');
    expect(wrapper.find('.swipe .over').attributes('style')).toContain('inset(0 70% 0 0)');
    expect(wrapper.find('.swipe .line').attributes('style')).toContain('left: 30%');
    await wrapper.findAll('.seg').at(0)?.trigger('click');
    expect(wrapper.find('.side').exists()).toBe(true);
  });

  it('says the picture is gone now when there is no current one', async () => {
    const { wrapper } = await part((o) => mount(ComparePane, { ...o, props: { path: 'app/assets/logo.png' } }), { api: new BlobApi() });
    expect(wrapper.findAll('.side img')).toHaveLength(1);
    expect(wrapper.find('.side .none').text()).toBe('Gone now.');
  });

  it('shows a commit\'s own change: the picture before it and in it, and "not there before" for a new picture', async () => {
    const api = new BlobApi();
    const { wrapper } = await part((o) => mount(ComparePane, { ...o, props: { path: 'app/assets/logo.png', rev: 'abc' } }), { api });
    expect(api.asked).toEqual(['abc~1', 'abc']);
    expect(wrapper.findAll('.side img').map((i) => i.attributes('src'))).toEqual([`data:image/png;base64,${btoa('abc~1')}`, `data:image/png;base64,${btoa('abc')}`]);
    api.failing.add('first~1');
    await wrapper.setProps({ rev: 'first' });
    await flushPromises();
    expect(wrapper.find('.side .none').text()).toBe('Not there before.');
    expect(wrapper.findAll('.side img').map((i) => i.attributes('alt'))).toEqual(['After']);
    await wrapper.findAll('.seg').at(1)?.trigger('click');
    expect(wrapper.find('.swipe .over').exists()).toBe(false);
    expect(wrapper.find('.swipe .under').exists()).toBe(true);
  });

  it('shows the problem when the last commit\'s picture can\'t be read', async () => {
    const api = new BlobApi();
    api.failing.add('HEAD');
    const { wrapper } = await part((o) => mount(ComparePane, { ...o, props: { path: 'app/assets/new.png', current: LOGO_URL } }), { api });
    expect(wrapper.find('.bad').text()).toBe('app/assets/new.png wasn\'t in HEAD.');
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(false);
    api.failing.delete('HEAD');
    await wrapper.setProps({ path: 'app/assets/logo.png' });
    await flushPromises();
    expect(wrapper.find('.bad').exists()).toBe(false);
    expect(wrapper.findAll('.side img')).toHaveLength(2);
  });

  it('waits with a skeleton while neither picture is in', async () => {
    const api = new BlobApi();
    const wait = later<{ mime: string; data: string; size: number }>();
    api.blob = () => wait.promise;
    const { wrapper } = await part((o) => mount(ComparePane, { ...o, props: { path: 'app/assets/logo.png' } }), { api });
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(true);
    wait.fail(new Error('timed out'));
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('timed out');
  });
});

describe('writing a comment', () => {
  const photo = (name: string): PhotoData & { url: string } => ({ mime: 'image/jpeg', data: btoa(name), url: `data:image/jpeg;base64,${btoa(name)}` });
  const files = (n: number) => Array.from({ length: n }, (_, i) => new File(['x'], `p${i}.jpg`, { type: 'image/jpeg' }));
  async function pickPhotos(wrapper: { find: (selector: string) => DOMWrapper<Element> }, picked: File[]): Promise<void> {
    const input = wrapper.find('input[type="file"]');
    Object.defineProperty(input.element, 'files', { value: picked, configurable: true });
    await input.trigger('change');
    await flushPromises();
  }

  beforeEach(() => { shrink.mockReset(); shrink.mockImplementation((file) => Promise.resolve(photo(file.name))); });

  async function composer(given: { quote?: string; placeholder?: string; photos?: boolean } = {}) {
    const mounted = await part((o) => mount(CommentComposer, { ...o, props: { title: 'Comment on line 2', ...given } }));
    return { ...mounted, sent: () => mounted.wrapper.emitted('submit')?.map(([sent]) => sent) ?? [], cancelled: () => mounted.wrapper.emitted('cancel')?.length ?? 0 };
  }

  it('shows what it is about and the quoted lines, and sends the trimmed words with Ctrl+Enter', async () => {
    const { wrapper, sent } = await composer({ quote: 'const a = 1;' });
    expect(wrapper.find('.title').text()).toBe('Comment on line 2');
    expect(wrapper.find('.quote').text()).toBe('const a = 1;');
    expect(wrapper.find('textarea').attributes('placeholder')).toBe('What should change, or what do you want to know?');
    expect(button(wrapper, 'Comment')?.text()).toBe('Comment');
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined();
    await wrapper.find('textarea').setValue('  Use a constant.  ');
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined();
    await wrapper.find('form').trigger('keydown', { key: 'Enter' });
    expect(sent()).toEqual([]);
    await wrapper.find('form').trigger('keydown', { key: 'Enter', ctrlKey: true });
    await wrapper.find('form').trigger('keydown', { key: 'Enter', metaKey: true });
    expect(sent()).toEqual([{ body: 'Use a constant.', photos: [] }, { body: 'Use a constant.', photos: [] }]);
  });

  it('sends nothing for blank words or while the last one is still sending', async () => {
    const { wrapper, sent } = await composer({ placeholder: 'Reply to the agent' });
    expect(wrapper.find('.quote').exists()).toBe(false);
    expect(wrapper.find('textarea').attributes('placeholder')).toBe('Reply to the agent');
    await wrapper.find('textarea').setValue('   ');
    await wrapper.find('form').trigger('submit');
    await wrapper.setProps({ busy: true });
    await flushPromises();
    await wrapper.find('textarea').setValue('Fine.');
    await wrapper.find('form').trigger('submit');
    expect(sent()).toEqual([]);
    await wrapper.setProps({ busy: false });
    await flushPromises();
    await wrapper.find('form').trigger('submit');
    expect(sent()).toEqual([{ body: 'Fine.', photos: [] }]);
  });

  it('cancels with Escape or the Cancel button', async () => {
    const { wrapper, cancelled } = await composer();
    await wrapper.find('form').trigger('keydown', { key: 'Escape' });
    await press(wrapper, 'Cancel');
    expect(cancelled()).toBe(2);
  });

  it('adds photos as thumbnails to remove, and sends them without their preview URLs', async () => {
    const { wrapper, sent } = await composer();
    expect(wrapper.find('.photo span:not([data-ui])').text()).toBe('Photo');
    await pickPhotos(wrapper, files(2));
    expect(shrink).toHaveBeenCalledTimes(2);
    expect(wrapper.findAll('.thumb img').map((i) => i.attributes('src'))).toEqual([photo('p0.jpg').url, photo('p1.jpg').url]);
    await wrapper.find('[aria-label="Remove photo 1"]').trigger('click');
    expect(wrapper.findAll('.thumb img').map((i) => i.attributes('src'))).toEqual([photo('p1.jpg').url]);
    await wrapper.find('textarea').setValue('See the photo.');
    await wrapper.find('form').trigger('submit');
    expect(sent()).toEqual([{ body: 'See the photo.', photos: [{ mime: 'image/jpeg', data: btoa('p1.jpg') }] }]);
  });

  it('takes at most eight photos, says so, and hides Photo once full', async () => {
    const { wrapper, host } = await composer();
    await pickPhotos(wrapper, files(10));
    expect(host.toasts).toEqual(['A comment takes at most 8 photos']);
    expect(wrapper.findAll('.thumb')).toHaveLength(8);
    expect(wrapper.find('.photo').exists()).toBe(false);
    await wrapper.find('[aria-label="Remove photo 8"]').trigger('click');
    expect(wrapper.find('.photo').exists()).toBe(true);
  });

  it('says "Adding…" while photos shrink, can\'t send meanwhile, and says which photo couldn\'t be added', async () => {
    const wait = later<PhotoData & { url: string }>();
    shrink.mockImplementationOnce(() => wait.promise).mockImplementationOnce(() => Promise.reject(new Error('That picture couldn\'t be read.')))
      .mockImplementationOnce(() => notAnError('not a picture'));
    const { wrapper, host } = await composer();
    await wrapper.find('textarea').setValue('Look.');
    const input = wrapper.find('input[type="file"]');
    Object.defineProperty(input.element, 'files', { value: files(3), configurable: true });
    await input.trigger('change');
    expect(wrapper.find('.photo span:not([data-ui])').text()).toBe('Adding…');
    expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeDefined();
    wait.give(photo('first'));
    await flushPromises();
    expect(wrapper.find('.photo span:not([data-ui])').text()).toBe('Photo');
    expect(wrapper.findAll('.thumb')).toHaveLength(1);
    expect(host.toasts).toEqual(['Couldn\'t add that photo: That picture couldn\'t be read.', 'Couldn\'t add that photo: not a picture']);
    expect(fieldOf(input).value).toBe('');
  });

  it('has no Photo button where photos aren\'t taken, and ignores a change with no files', async () => {
    const { wrapper } = await composer({ photos: false });
    expect(wrapper.find('.photo').exists()).toBe(false);
    const other = await composer();
    const input = other.wrapper.find('input[type="file"]');
    Object.defineProperty(input.element, 'files', { value: null, configurable: true });
    await input.trigger('change');
    expect(shrink).not.toHaveBeenCalled();
    expect(other.wrapper.find('.photo span:not([data-ui])').text()).toBe('Photo');
  });
});

describe('a folder', () => {
  class FolderApi extends Machine {
    zips: string[] = [];
    downloads: string[] = [];
    answerFolder: ((path: string) => Promise<FolderView>) | undefined;
    answerZip: ((path: string) => Promise<{ name: string; data: string; size: number }>) | undefined;
    answerDownload: ((uri: string) => Promise<{ url: string; mime: string; size: number }>) | undefined;
    override folder(path: string): Promise<FolderView> { return this.answerFolder?.(path) ?? super.folder(path); }
    override zip(path: string) { this.zips.push(path); return this.answerZip?.(path) ?? super.zip(path); }
    override download(uri: string) { this.downloads.push(uri); return this.answerDownload?.(uri) ?? super.download(uri); }
  }
  async function folder(dir: string, api = new FolderApi()) {
    const mounted = await part((o) => mount(FolderPane, o), { api, query: { [QUERY.dir]: dir } });
    await mounted.state.loadFolder();
    await flushPromises();
    return { ...mounted, api };
  }
  const entry = (name: string, more: Partial<FolderView['entries'][number]> = {}): FolderView['entries'][number] =>
    ({ name, path: `x/${name}`, uri: `file:///work/x/${name}`, type: 'file', size: 10, modifiedAt: 0, comments: 0, ...more });

  it('goes up by its crumbs, with the folder it is in marked', async () => {
    const { wrapper, host } = await folder('app/src');
    const crumbs = wrapper.findAll('.crumb');
    expect(crumbs.map((c) => c.text())).toEqual(['Roots', 'app', 'src']);
    expect(crumbs.map((c) => c.attributes('aria-current'))).toEqual([undefined, undefined, 'page']);
    await crumbs[1]?.trigger('click');
    expect(host.query.get(QUERY.dir)).toBe('app');
    await crumbs[0]?.trigger('click');
    expect(host.query.get(QUERY.dir)).toBeUndefined();
  });

  it('lists entries with their icons, sizes and ages, filters them by name, and opens a file', async () => {
    const { wrapper, host } = await folder('app');
    const rows = () => wrapper.findAll('.entry');
    expect(rows().map((r) => r.find('[data-icon]').attributes('data-icon'))).toEqual(['folder', 'folder', 'folder', 'folder', 'file', 'file']);
    expect(rows()[0]?.find('.meta').text()).toBe('');
    expect(rows()[4]?.find('.meta').text()).toBe('180 B');
    expect(rows()[4]?.find('.when').text()).toMatch(/m ago$/);
    expect(rows()[4]?.find('.count').exists()).toBe(false);
    await wrapper.find('input[aria-label="Filter"]').setValue('  READ ');
    expect(rows().map((r) => r.find('.name').text())).toEqual(['README.md']);
    await rows()[0]?.trigger('click');
    expect(host.query.get(QUERY.open)).toBe('app/README.md');
    await wrapper.find('input[aria-label="Filter"]').setValue('');
    expect(rows()).toHaveLength(6);
  });

  it('shows pictures small as thumbnails, fetching each once, and folders and other files by their icon', async () => {
    const api = new FolderApi();
    api.answerFolder = () => Promise.resolve({
      path: 'x', root: 'x', hidden: 1, truncated: true, repo: false,
      entries: [entry('pics', { type: 'folder' }), entry('a.png', { comments: 2, modifiedAt: Date.now() }), entry('b.JPG'), entry('broken.gif'), entry('notes.txt', { git: 'new' })],
    });
    api.answerDownload = (uri) => (uri.endsWith('broken.gif') ? Promise.reject(new Error('gone')) : Promise.resolve({ url: `blob:${uri}`, mime: 'image/png', size: 1 }));
    const { wrapper, host } = await folder('x', api);
    expect(wrapper.findAll('.entry')[1]?.find('[data-icon]').attributes('data-icon')).toBe('image');
    expect(wrapper.findAll('.entry')[4]?.find('.mark').text()).toBe('U');
    expect(wrapper.findAll('.hidden').map((p) => p.text())).toEqual(['1 sensitive entry is not shown (gitignored, env files, keys or credentials).', 'This folder has more entries than are shown.']);
    expect(api.downloads).toEqual([]);
    await wrapper.find('.seg[title="Thumbnails"]').trigger('click');
    await flushPromises();
    expect(api.downloads).toEqual(['file:///work/x/a.png', 'file:///work/x/b.JPG', 'file:///work/x/broken.gif']);
    const tiles = wrapper.findAll('.tile');
    expect(tiles.map((t) => t.find('img').exists())).toEqual([false, true, true, false, false]);
    expect(tiles[1]?.find('img').attributes('src')).toBe('blob:file:///work/x/a.png');
    // a picture's thumbnail is the app's picture, with the file's uri; its name opens the file
    expect([tiles[1]?.find('img').attributes('data-ui'), tiles[1]?.find('img').attributes('data-uri')]).toEqual(['Image', 'file:///work/x/a.png']);
    expect(tiles.map((t) => (t.find('[data-icon]').exists() ? t.find('[data-icon]').attributes('data-icon') : ''))).toEqual(['folder', '', '', 'file', 'file']);
    expect(tiles[1]?.find('.tile-count').text()).toBe('2');
    await wrapper.find('.seg[title="List"]').trigger('click');
    await wrapper.find('.seg[title="Thumbnails"]').trigger('click');
    await flushPromises();
    expect(api.downloads).toHaveLength(4);
    await wrapper.findAll('.tile')[0]?.find('.tile-name').trigger('click');
    expect(host.query.get(QUERY.dir)).toBe('x/pics');
  });

  it('zips the folder and downloads it under the machine\'s name for it', async () => {
    const made: Blob[] = [];
    const clicked: Array<{ href: string; download: string }> = [];
    const revoked: string[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { if (blob instanceof Blob) { made.push(blob); } return 'blob:zip'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => { revoked.push(url); });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push({ href: this.href, download: this.download }); });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { wrapper, api } = await folder('app/src');
      await press(wrapper, 'Zip');
      await flushPromises();
      expect(api.zips).toEqual(['app/src']);
      expect(made.map((b) => b.type)).toEqual(['application/zip']);
      expect(clicked).toEqual([{ href: 'blob:zip', download: 'src.zip' }]);
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(10_000);
      expect(revoked).toEqual(['blob:zip']);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('says why a zip failed, and has no zip at the roots', async () => {
    const api = new FolderApi();
    api.answerZip = () => Promise.reject(new Error('The folder is too big to zip.'));
    const { wrapper, host } = await folder('app', api);
    await press(wrapper, 'Zip');
    await flushPromises();
    expect(host.toasts).toEqual(['Couldn\'t zip this folder: The folder is too big to zip.']);
    api.answerZip = () => notAnError('offline');
    await press(wrapper, 'Zip');
    await flushPromises();
    expect(host.toasts.at(-1)).toBe('Couldn\'t zip this folder: offline');
    const roots = await folder('');
    expect(button(roots.wrapper, 'Zip')).toBeUndefined();
    expect(roots.wrapper.findAll('.crumb').map((c) => c.text())).toEqual(['Roots']);
  });

  it('says when a folder is empty, and shows the hub\'s problem with a Retry that loads it again', async () => {
    const api = new FolderApi();
    api.answerFolder = () => Promise.resolve({ path: 'x', root: 'x', entries: [], hidden: 3, truncated: false, repo: false });
    const empty = await folder('x', api);
    expect(empty.wrapper.find('.empty').text()).toBe('Nothing here');
    api.answerFolder = () => Promise.reject(new Error('The machine desk is offline.'));
    const failed = await folder('x', api);
    expect(failed.wrapper.find('.problem p').text()).toBe('The machine desk is offline.');
    api.answerFolder = undefined;
    failed.host.query.set({ [QUERY.dir]: 'app/docs' });
    await failed.wrapper.find('.retry').trigger('click');
    await flushPromises();
    expect(failed.wrapper.findAll('.entry .name').map((n) => n.text())).toEqual(['plan.md']);
    expect(failed.wrapper.find('.readme').exists()).toBe(false);
  });

  it('shows the folder\'s README below its entries', async () => {
    const { wrapper } = await folder('app');
    expect(wrapper.find('.readme-head').text()).toBe('README.md');
    expect(wrapper.find('.hidden').text()).toBe('2 sensitive entries are not shown (gitignored, env files, keys or credentials).');
  });
});

describe('one commit', () => {
  const HASH = 'c3f2a9c1e0d4b5a6978812ab34cd56ef78901234';
  class CommitApi extends Machine {
    diffs: Array<{ path: string; rev: string | undefined; from: string | undefined }> = [];
    answerCommit: ((root: string, rev: string) => Promise<CommitView>) | undefined;
    failDiff = false;
    override commit(root: string, rev: string) { return this.answerCommit?.(root, rev) ?? super.commit(root, rev); }
    override diff(path: string, rev?: string, from?: string): Promise<FileDiff> {
      this.diffs.push({ path, rev, from });
      return this.failDiff ? Promise.reject(new Error('gone')) : super.diff(path);
    }
  }
  const view = (more: Partial<CommitView['commit']>, files: CommitView['files'], hidden = 0): CommitView => ({
    commit: { hash: HASH, short: 'c3f2a9c', author: 'Ada', time: 0, subject: 'Rename the cart', parents: [], state: 'pushed', email: 'ada@example.com', body: '', ...more }, files, hidden,
  });

  it('shows its message, who and when, and that it is only on this machine', async () => {
    const { wrapper } = await part((o) => mount(CommitPane, { ...o, props: { root: 'app', rev: HASH } }), { api: new CommitApi() });
    expect(wrapper.find('.subject').text()).toBe('Checkout: pay later');
    expect(wrapper.find('.meta').text()).toMatch(/^c3f2a9c · Ada · 2026-11-27T08:30:00\.000Z · only on this machine$/);
    expect(wrapper.find('.body').exists()).toBe(false);
    expect(wrapper.find('.file .mark').text()).toBe('M');
    expect(wrapper.find('.file .n').text()).toBe('+2 −1');
    expect(wrapper.find('.note').exists()).toBe(false);
  });

  it('opens a file\'s diff in the commit, opens the file, and closes the diff again', async () => {
    const api = new CommitApi();
    api.answerCommit = () => Promise.resolve(view({}, [{ path: 'app/src/main.ts', state: 'renamed', from: 'app/src/start.ts', added: 2, removed: 1 }, { path: 'app/old.ts', state: 'deleted' }]));
    const { wrapper, host } = await part((o) => mount(CommitPane, { ...o, props: { root: 'app', rev: HASH } }), { api });
    const files = wrapper.findAll('.file');
    expect(files[1]?.find('.n').text()).toBe('+0 −0');
    await files[0]?.trigger('click');
    await flushPromises();
    expect(api.diffs).toEqual([{ path: 'app/src/main.ts', rev: HASH, from: 'app/src/start.ts' }]);
    expect(files[0]?.attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.diff .patch .stats').text()).toBe('+2 −1');
    await press(wrapper, 'Open the file');
    expect(host.query.get(QUERY.open)).toBe('app/src/main.ts');
    await files[0]?.trigger('click');
    await flushPromises();
    expect(wrapper.find('.diff').exists()).toBe(false);
    expect(api.diffs).toHaveLength(1);
    api.failDiff = true;
    await files[1]?.trigger('click');
    await flushPromises();
    expect(wrapper.find('.diff [data-ui="Skeleton"]').exists()).toBe(true);
    expect(button(wrapper, 'Open the file')).toBeUndefined();
  });

  it('shows a pushed commit\'s body and how many sensitive files are left out', async () => {
    const api = new CommitApi();
    api.answerCommit = () => Promise.resolve(view({ body: 'Longer words.' }, [], 1));
    const { wrapper } = await part((o) => mount(CommitPane, { ...o, props: { root: 'app', rev: HASH } }), { api });
    expect(wrapper.find('.meta').text()).not.toContain('only on this machine');
    expect(wrapper.find('.body').text()).toBe('Longer words.');
    expect(wrapper.find('.note').text()).toBe('1 sensitive file is not shown.');
    api.answerCommit = () => Promise.resolve(view({}, [], 3));
    await wrapper.setProps({ rev: 'b2e1d8f' });
    await flushPromises();
    expect(wrapper.find('.note').text()).toBe('3 sensitive files are not shown.');
  });

  it('shows a skeleton while it loads and the hub\'s problem when it can\'t', async () => {
    const api = new CommitApi();
    const wait = later<CommitView>();
    api.answerCommit = () => wait.promise;
    const { wrapper } = await part((o) => mount(CommitPane, { ...o, props: { root: 'app', rev: 'nope' } }), { api });
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(true);
    wait.fail(new Error('There is no commit nope.'));
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('There is no commit nope.');
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(false);
    api.answerCommit = () => notAnError('offline');
    await wrapper.setProps({ root: 'other' });
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('offline');
  });
});

describe('the repository history', () => {
  class HistoryApi extends Machine {
    asked: Array<{ root: string; skip: number; limit: number; query: string | undefined }> = [];
    answerStatus: (() => Promise<GitStatusView>) | undefined;
    answerHistory: ((root: string, skip: number) => Promise<RepoHistory>) | undefined;
    override status() { return this.answerStatus?.() ?? super.status(); }
    override history(root: string, skip: number, limit: number, query?: string): Promise<RepoHistory> {
      this.asked.push({ root, skip, limit, query });
      return this.answerHistory?.(root, skip) ?? super.history(root, skip, limit, query);
    }
  }
  const repos = (...roots: string[]): Promise<GitStatusView> => Promise.resolve({ repos: roots.map((root) => ({ root, branch: 'main', ahead: 0, behind: 0, hidden: 0, changes: [] })) });
  const history = (more: Partial<RepoHistory>): RepoHistory => ({ commits: commitsOf(2), incoming: [], incomingTotal: 0, localTotal: '0', more: false, remotes: true, ...more });

  it('opens on the open folder\'s repository, and switches repository with the select', async () => {
    const api = new HistoryApi();
    api.answerStatus = () => repos('web', 'app');
    api.answerHistory = (root) => Promise.resolve(history({ commits: commitsOf(1, root === 'app' ? 0 : 10) }));
    const { wrapper } = await part((o) => mount(HistoryPane, o), { api, query: { [QUERY.dir]: 'app/src' } });
    expect(api.asked).toEqual([{ root: 'app', skip: 0, limit: 50, query: '' }]);
    expect(wrapper.findAll('select option').map((o) => o.text())).toEqual(['web', 'app']);
    await wrapper.find('select').setValue('web');
    await flushPromises();
    expect(api.asked.at(-1)?.root).toBe('web');
    expect(wrapper.find('.subject').text()).toBe('Change 10');
  });

  it('opens on the first repository when the open folder isn\'t in one, with no select for a single repository', async () => {
    const api = new HistoryApi();
    api.answerStatus = () => repos('app');
    const { wrapper } = await part((o) => mount(HistoryPane, o), { api, query: { [QUERY.dir]: 'notes' } });
    expect(api.asked.map((a) => a.root)).toEqual(['app']);
    expect(wrapper.find('select').exists()).toBe(false);
    expect(wrapper.findAll('.commit .state').map((s) => s.text())).toEqual(['to pull', 'local', 'pushed', 'pushed']);
    expect(wrapper.find('.note').text()).toBe('1 commit is only on this machine (not pushed).');
  });

  it('says so when no root is in git, or the machine can\'t say', async () => {
    const api = new HistoryApi();
    api.answerStatus = () => repos();
    const none = await part((o) => mount(HistoryPane, o), { api });
    expect(none.wrapper.find('.note').text()).toBe('None of this machine\'s roots is in a git repository.');
    expect(api.asked).toEqual([]);
    api.answerStatus = () => Promise.reject(new Error('The machine desk is offline.'));
    const offline = await part((o) => mount(HistoryPane, o), { api });
    expect(offline.wrapper.find('.note').text()).toBe('None of this machine\'s roots is in a git repository.');
    await offline.wrapper.find('input[aria-label="Search commits"]').setValue('x');
    await new Promise((resolve) => { setTimeout(resolve, 350); });
    expect(api.asked).toEqual([]);
  });

  it('searches the commits a moment after typing stops, and pages with "Show more"', async () => {
    const api = new HistoryApi();
    api.answerStatus = () => repos('app');
    api.answerHistory = (_root, skip) => Promise.resolve(history({ commits: commitsOf(skip === 0 ? 50 : 3, skip), more: skip === 0, localTotal: '4', incomingTotal: 5, incoming: commitsOf(2, 100).map((c) => ({ ...c, state: 'incoming' as const })), remotes: false }));
    const { wrapper } = await part((o) => mount(HistoryPane, o), { api });
    expect(wrapper.findAll('.note').map((n) => n.text())).toEqual(['4 commits are only on this machine (not pushed).', 'This repository has no remotes, so nothing is pushed or pulled.', 'And 3 more to pull.']);
    expect(wrapper.findAll('.commit')).toHaveLength(52);
    await press(wrapper, 'Show more');
    await flushPromises();
    expect(api.asked.at(-1)).toEqual({ root: 'app', skip: 50, limit: 50, query: '' });
    expect(wrapper.findAll('.commit')).toHaveLength(55);
    expect(button(wrapper, 'Show more')).toBeUndefined();
    await wrapper.find('input[aria-label="Search commits"]').setValue('pay');
    await wrapper.find('input[aria-label="Search commits"]').setValue(' pay later ');
    expect(api.asked).toHaveLength(2);
    await new Promise((resolve) => { setTimeout(resolve, 350); });
    await flushPromises();
    expect(api.asked.slice(2)).toEqual([{ root: 'app', skip: 0, limit: 50, query: 'pay later' }]);
    expect(wrapper.findAll('.commit')).toHaveLength(52);
  });

  it('opens and closes a commit through the URL, and draws a commit of unknown state without a badge', async () => {
    const api = new HistoryApi();
    api.answerStatus = () => repos('app');
    api.answerHistory = () => Promise.resolve(history({ commits: commitsOf(1).map((c) => ({ ...c, state: 'unknown' as const })) }));
    const { wrapper, host } = await part((o) => mount(HistoryPane, o), { api });
    expect(wrapper.find('.commit .state').exists()).toBe(false);
    await wrapper.find('.commit').trigger('click');
    expect(host.query.get(QUERY.commit)).toBe(commitsOf(1)[0]?.hash);
    await flushPromises();
    expect(wrapper.find('.shown .commit-view').exists()).toBe(true);
    await wrapper.find('.commit').trigger('click');
    expect(host.query.get(QUERY.commit)).toBeUndefined();
  });

  it('shows the hub\'s problem when the history can\'t be read', async () => {
    const api = new HistoryApi();
    api.answerStatus = () => repos('app');
    const wait = later<RepoHistory>();
    api.answerHistory = () => wait.promise;
    const { wrapper } = await part((o) => mount(HistoryPane, o), { api });
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(true);
    wait.fail(new Error('git isn\'t installed on desk.'));
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('git isn\'t installed on desk.');
    expect(wrapper.find('[data-ui="Skeleton"]').exists()).toBe(false);
    api.answerHistory = () => notAnError('offline');
    await wrapper.find('input[aria-label="Search commits"]').setValue('x');
    await new Promise((resolve) => { setTimeout(resolve, 350); });
    await flushPromises();
    expect(wrapper.find('.bad').text()).toBe('offline');
  });
});

describe('the work tree\'s changes', () => {
  class ChangesApi extends Machine {
    read: string[] = [];
    answerStatus: (() => Promise<GitStatusView>) | undefined;
    failDownload = false;
    override status() { return this.answerStatus?.() ?? super.status(); }
    override file(path: string) { this.read.push(path); return super.file(path); }
    override download(uri: string) { return this.failDownload ? Promise.reject(new Error('gone')) : super.download(uri); }
    override diff(path: string): Promise<FileDiff> { return path === 'app/gone.ts' ? Promise.reject(new Error('gone')) : super.diff(path); }
  }
  type Repo = GitStatusView['repos'][number];
  const repo = (more: Partial<Repo>): Repo => ({ root: 'app', branch: 'main', ahead: 0, behind: 0, hidden: 0, changes: [], ...more });

  it('shows a changed picture\'s last commit beside how it is now, and a diff for code, one at a time', async () => {
    const api = new ChangesApi();
    const { wrapper, host } = await part((o) => mount(ChangesPane, o), { api });
    expect(wrapper.find('.count').text()).toBe('3 changed');
    expect(wrapper.find('.note').text()).toBe('1 sensitive changed file is not shown.');
    const files = wrapper.findAll('.file');
    await files[2]?.trigger('click');
    await flushPromises();
    expect(api.read).toEqual(['app/assets/logo.png']);
    expect(wrapper.findAll('.diff .compare img').map((i) => i.attributes('alt'))).toEqual(['Before', 'After']);
    expect(wrapper.find('.diff .compare img[alt="After"]').attributes('src')).toBe(LOGO_URL);
    await files[1]?.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.diff')).toHaveLength(1);
    expect(wrapper.find('.diff .patch .stats').text()).toBe('+3 −0');
    await press(wrapper, 'Open the file');
    expect(host.query.get(QUERY.open)).toBe('app/src/cart.ts');
    await files[1]?.trigger('click');
    expect(wrapper.find('.diff').exists()).toBe(false);
  });

  it('shows a deleted picture as gone without reading it, a rename\'s old name, and how far it is behind', async () => {
    const api = new ChangesApi();
    api.answerStatus = () => Promise.resolve({ repos: [repo({
      upstream: 'origin/main', behind: 2, hidden: 2,
      changes: [{ path: 'app/old.png', state: 'deleted', staged: true, unstaged: false }, { path: 'app/src/b.ts', from: 'app/src/a.ts', state: 'renamed', staged: true, unstaged: false, added: 1, removed: 1 }, { path: 'app/gone.ts', state: 'modified', staged: false, unstaged: true }],
    })] });
    const { wrapper } = await part((o) => mount(ChangesPane, o), { api });
    expect(wrapper.find('.track').text()).toBe('origin/main · 2 to pull');
    expect(wrapper.find('.note').text()).toBe('2 sensitive changed files are not shown.');
    const files = wrapper.findAll('.file');
    expect(files.map((f) => f.find('.path').text())).toEqual(['old.png', 'src/b.ts ← src/a.ts', 'gone.ts']);
    expect(files[0]?.find('.mark').attributes('title')).toBe('Deleted');
    await files[0]?.trigger('click');
    await flushPromises();
    expect(api.read).toEqual([]);
    expect(wrapper.find('.diff .compare .side .none').text()).toBe('Gone now.');
    expect(button(wrapper, 'Open the file')).toBeUndefined();
    await files[2]?.trigger('click');
    await flushPromises();
    expect(wrapper.find('.diff [data-ui="Skeleton"]').exists()).toBe(true);
  });

  it('shows a changed picture with nothing after it when the machine can\'t give it now', async () => {
    const api = new ChangesApi();
    api.failDownload = true;
    const { wrapper } = await part((o) => mount(ChangesPane, o), { api });
    await wrapper.findAll('.file')[2]?.trigger('click');
    await flushPromises();
    expect(wrapper.find('.diff .compare .side .none').text()).toBe('Gone now.');
  });

  it('says when a repository has no changes or tracks nothing, and when no root is in git', async () => {
    const api = new ChangesApi();
    api.answerStatus = () => Promise.resolve({ repos: [repo({})] });
    const clean = await part((o) => mount(ChangesPane, o), { api });
    expect(clean.wrapper.find('.count').text()).toBe('No changes');
    expect(clean.wrapper.find('.track').exists()).toBe(false);
    expect(clean.wrapper.find('.note').exists()).toBe(false);
    api.answerStatus = () => Promise.resolve({ repos: [] });
    const none = await part((o) => mount(ChangesPane, o), { api });
    expect(none.wrapper.find('.empty').text()).toBe('No git repositories');
  });

  it('shows the hub\'s problem with a Retry that asks again', async () => {
    const api = new ChangesApi();
    api.answerStatus = () => Promise.reject(new Error('The machine desk is offline.'));
    const { wrapper } = await part((o) => mount(ChangesPane, o), { api });
    expect(wrapper.find('.problem p').text()).toBe('The machine desk is offline.');
    api.answerStatus = undefined;
    await wrapper.find('.retry').trigger('click');
    await flushPromises();
    expect(wrapper.find('.count').text()).toBe('3 changed');
  });
});

describe('a comment thread', () => {
  class ThreadApi extends Machine {
    failing = new Map<string, () => Promise<never>>();
    removed = true;
    photos: string[] = [];
    override photo(id: string) { this.photos.push(id); return id === 'p_bad' ? Promise.reject(new Error('gone')) : super.photo(id); }
    override reply(id: string, body: string) { return this.failing.get('reply')?.() ?? super.reply(id, body); }
    override resolve(id: string, resolved: boolean) { return this.failing.get('resolve')?.() ?? super.resolve(id, resolved); }
    override remove(id: string) { return this.failing.get('remove')?.() ?? (this.removed ? super.remove(id) : Promise.resolve(false)); }
    override sendToChat(comment: Comment, uri: string | undefined) { return this.failing.get('chat')?.() ?? super.sendToChat(comment, uri); }
  }
  const lines = (): Comment => { const c = startingComments()[0]; if (c === undefined) { throw new Error('fixtures'); } return c; };

  async function thread(comment: Comment, options: { api?: ThreadApi; user?: PageHost['user']; number?: number } = {}) {
    const api = options.api ?? new ThreadApi();
    const mounted = await part((o) => mount(CommentThread, { ...o, props: { comment, uri: 'file:///work/x', number: options.number } }), { api, ...(options.user === undefined ? {} : { user: options.user }) });
    return { ...mounted, api, changed: () => mounted.wrapper.emitted('changed') ?? [], removed: () => mounted.wrapper.emitted('removed') ?? [] };
  }

  it('loads the marked-up picture and photos, zooms one, and closes it', async () => {
    const comment: Comment = { ...lines(), markup: { id: 'p_markup', mime: 'image/png', size: 1 }, photos: [{ id: 'p_1', mime: 'image/jpeg', size: 1 }, { id: 'p_bad', mime: 'image/jpeg', size: 1 }] };
    const { wrapper, api } = await thread(comment, { number: 3 });
    expect(wrapper.find('.pin').text()).toBe('3');
    expect(api.photos).toEqual(['p_markup', 'p_1', 'p_bad']);
    const pics = wrapper.findAll('.pic');
    // each loaded picture is the app's (opened large with its actions); one still loading waits
    expect(pics.map((p) => p.attributes('alt') ?? p.attributes('aria-label'))).toEqual(['The marked-up picture', 'A photo', 'A photo']);
    expect(pics.map((p) => p.attributes('data-ui'))).toEqual(['Image', 'Image', undefined]);
    expect(pics[1]?.attributes('src')).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(pics[1]?.attributes('data-where')).toBe('page');
    expect(pics[2]?.classes()).toContain('pic-wait');
  });

  it('draws a comment with no quote, photos or replies plainly, and a resolved one with Reopen', async () => {
    const comment: Comment = { ...lines(), quote: undefined, replies: [], status: 'resolved', from: 'agent', line: 3, endLine: undefined, selected: true };
    const { wrapper, api, changed } = await thread(comment);
    expect(wrapper.find('.pin').exists()).toBe(false);
    expect(wrapper.find('.quote').exists()).toBe(false);
    expect(wrapper.find('.pics').exists()).toBe(false);
    expect(wrapper.find('.replies').exists()).toBe(false);
    expect(wrapper.find('.head .agent').text()).toBe('agent');
    expect(wrapper.find('.where').text()).toBe('Selected text on line 3');
    expect(wrapper.find('[data-ui="Badge"]').text()).toBe('Resolved');
    expect(api.photos).toEqual([]);
    await press(wrapper, 'Reopen');
    await flushPromises();
    expect(api.calls.at(-1)).toEqual({ fn: 'resolve', args: { id: 'c_lines', resolved: false } });
    expect(changed()).toEqual([[expect.objectContaining({ id: 'c_lines', status: 'open' })]]);
  });

  it('cancels a reply, and sends nothing for a blank one', async () => {
    const { wrapper, api } = await thread(lines());
    await press(wrapper, 'Reply');
    expect(wrapper.find('.reply-box').exists()).toBe(true);
    await wrapper.find('.reply-box textarea').setValue('   ');
    expect(wrapper.find('.reply-box button[type="submit"]').attributes('disabled')).toBeDefined();
    await wrapper.find('.reply-box').trigger('submit');
    await flushPromises();
    expect(api.calls.filter((c) => c.fn === 'reply')).toEqual([]);
    expect(wrapper.find('.reply-box').exists()).toBe(true);
    await press(wrapper, 'Cancel');
    expect(wrapper.find('.reply-box').exists()).toBe(false);
  });

  it('deletes a comment for its author, and keeps it when the machine had none to delete', async () => {
    const api = new ThreadApi();
    const done = await thread(lines(), { api });
    await press(done.wrapper, 'Delete');
    await flushPromises();
    expect(done.removed()).toEqual([['c_lines']]);
    api.removed = false;
    const again = await thread(lines(), { api });
    await press(again.wrapper, 'Delete');
    await flushPromises();
    expect(again.removed()).toEqual([]);
  });

  it('offers Delete only to the comment\'s author or an admin', async () => {
    const bob = { kind: 'user' as const, id: 'act_bob', name: 'Bob', email: 'bob@example.com', role: 'member' as const };
    const other = await thread(lines(), { user: bob });
    expect(button(other.wrapper, 'Delete')).toBeUndefined();
    const own = await thread({ ...lines(), author: { id: 'act_bob', name: 'Bob' } }, { user: bob });
    expect(button(own.wrapper, 'Delete')?.text()).toBe('Delete');
  });

  it('says what failed when the machine refuses a reply, a resolve, a delete or a chat', async () => {
    const api = new ThreadApi();
    const { wrapper, host, changed, removed } = await thread(lines(), { api });
    api.failing.set('reply', () => Promise.reject(new Error('The machine desk is offline.')));
    await press(wrapper, 'Reply');
    await wrapper.find('.reply-box textarea').setValue('Do it.');
    await wrapper.find('.reply-box').trigger('submit');
    await flushPromises();
    expect(wrapper.find('.reply-box').exists()).toBe(true);
    expect(fieldOf(wrapper.find('.reply-box textarea')).value).toBe('Do it.');
    await press(wrapper, 'Cancel');
    api.failing.set('resolve', () => Promise.reject(new Error('locked')));
    await press(wrapper, 'Resolve');
    api.failing.set('remove', () => notAnError('not yours'));
    await press(wrapper, 'Delete');
    api.failing.set('chat', () => Promise.reject(new Error('no chats')));
    await press(wrapper, 'Send to chat');
    expect(host.toasts).toEqual([
      'Couldn\'t send the reply: The machine desk is offline.', 'Couldn\'t change the comment: locked', 'Couldn\'t delete the comment: not yours', 'Couldn\'t start a chat: no chats',
    ]);
    expect(changed()).toEqual([]);
    expect(removed()).toEqual([]);
  });
});
