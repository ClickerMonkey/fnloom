import { isGinTypeDef, type GinTypeDef } from '@fnloom/core';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import GinTypeEditor from './GinTypeEditor.vue';

afterEach(() => { document.body.innerHTML = ''; });

/** The last definition the editor emitted. */
function last(emitted: unknown[][] | undefined): GinTypeDef {
  const def: unknown = emitted?.at(-1)?.[0];
  if (!isGinTypeDef(def)) { throw new Error('nothing emitted'); }
  return def;
}

/** The editor, with each emitted definition fed back as its v-model (as a parent binding it would). */
function editor(modelValue: GinTypeDef | undefined, extra: Record<string, unknown> = {}) {
  const wrapper = mount(GinTypeEditor, {
    props: { modelValue, ...extra, 'onUpdate:modelValue': (def: GinTypeDef) => { void wrapper.setProps({ modelValue: def }); } },
  });
  return wrapper;
}

describe('GinTypeEditor', () => {
  it('adds a field to an empty object root and renames it', async () => {
    const wrapper = editor(undefined, { objectRoot: true, label: 'Args' });
    await flushPromises();
    // the root is locked to an object: no kind picker on it
    expect(wrapper.find('[data-testid="gin-type-node"] > .head [data-testid="gin-type-kind"]').exists()).toBe(false);
    await wrapper.find('[data-testid="gin-type-add-field"]').trigger('click');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({ name: 'obj', props: { field: { type: { name: 'text' } } } });
    await wrapper.find('[data-testid="gin-field-name"] input').setValue('ticket');
    await wrapper.find('[data-testid="gin-field-docs"] input').setValue('The ticket text');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({ name: 'obj', props: { ticket: { type: { name: 'text' }, docs: 'The ticket text' } } });
  });

  it('makes a field optional and changes its kind', async () => {
    const wrapper = editor({ name: 'obj', props: { count: { type: { name: 'text' } } } }, { objectRoot: true });
    await flushPromises();
    await wrapper.find('[data-testid="gin-field-optional"] button').trigger('click');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({ name: 'obj', props: { count: { type: { name: 'optional', generic: { T: { name: 'text' } } } } } });
    await wrapper.find('[data-testid="gin-type-kind"] select').setValue('num');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({ name: 'obj', props: { count: { type: { name: 'optional', generic: { T: { name: 'num' } } } } } });
  });

  it('offers only the everyday kinds', async () => {
    const wrapper = editor({ name: 'obj', props: { a: { type: { name: 'text' } } } }, { objectRoot: true });
    await flushPromises();
    const options = wrapper.findAll('[data-testid="gin-type-kind"] option').map((o) => o.attributes('value'));
    expect(options).toEqual(['text', 'num', 'bool', 'enum', 'date', 'timestamp', 'list', 'obj']);
  });

  it('edits an enum\'s values', async () => {
    const wrapper = editor({ name: 'obj', props: { queue: { type: { name: 'text' } } } }, { objectRoot: true });
    await flushPromises();
    await wrapper.find('[data-testid="gin-type-kind"] select').setValue('enum');
    const values = wrapper.findAll('[data-testid="gin-enum-value"] input');
    await values[0]?.setValue('billing');
    await wrapper.findAll('[data-testid="gin-enum-value"] input')[1]?.setValue('bug');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({
      name: 'obj', props: { queue: { type: { name: 'enum', generic: { V: { name: 'text' } }, options: { values: { billing: 'billing', bug: 'bug' } } } } },
    });
    await wrapper.find('[data-testid="gin-enum-add"]').trigger('click');
    expect(last(wrapper.emitted('update:modelValue'))).toMatchObject({ props: { queue: { type: { options: { values: { billing: 'billing', bug: 'bug', value: 'value' } } } } } });
  });

  it('nests a list of objects', async () => {
    const wrapper = editor({ name: 'obj', props: { items: { type: { name: 'text' } } } }, { objectRoot: true });
    await flushPromises();
    await wrapper.find('[data-testid="gin-type-kind"] select').setValue('list');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({ name: 'obj', props: { items: { type: { name: 'list', generic: { V: { name: 'text' } } } } } });
    const kinds = wrapper.findAll('[data-testid="gin-type-kind"] select');
    await kinds[1]?.setValue('obj');
    expect(last(wrapper.emitted('update:modelValue'))).toEqual({ name: 'obj', props: { items: { type: { name: 'list', generic: { V: { name: 'obj', props: { name: { type: { name: 'text' } } } } } } } } });
  });

  it('says what stops a change and emits nothing for it', async () => {
    const wrapper = editor({ name: 'obj', props: { a: { type: { name: 'text' } }, b: { type: { name: 'text' } } } }, { objectRoot: true });
    await flushPromises();
    const before = wrapper.emitted('update:modelValue')?.length ?? 0;
    await wrapper.findAll('[data-testid="gin-field-name"] input')[1]?.setValue('a');
    expect(wrapper.emitted('update:modelValue')?.length ?? 0).toBe(before);
    expect(wrapper.emitted('problems')?.at(-1)?.[0]).toEqual(['a: There are two fields named a.']);
  });
});
