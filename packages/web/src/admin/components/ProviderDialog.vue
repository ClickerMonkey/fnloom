<script setup lang="ts">
/**
 * Adding a model provider, or editing a saved one (`editing`: its settings, keys as their last four). The fields are
 * the provider's own (from the input schema); keys are typed here, sent once over TLS, and never shown again. Editing,
 * the provider can't change, its other fields start as saved and its key fields blank: left blank, the saved key stays
 * (the hint shows its last four), for Save and for Test alike, which the hub fills in without sending it back. Bedrock
 * switching how it signs in needs the new sign-in's keys. Amazon Bedrock signs in with the hub machine's own AWS login (the
 * default), an access key pair or a Bedrock API key. Test tries the details as typed before saving (`test`), storing
 * nothing, and shows how many models the provider offers or why it can't be reached, under the button; the result
 * goes away as soon as a field changes.
 */
import { ProviderKind, type ProviderEdit, type ProviderSettings, type ProviderTestResult } from '@fnloom/core';
import { computed, ref, watch } from 'vue';
import { UiBanner, UiButton, UiDialog, UiField, UiInput, UiSegmented, UiSelect, UiSwitch, type Outcome, type SelectOption } from '../../ui/index.ts';
import {
  AWS_AUTH, AWS_AUTH_DEFAULT, AWS_ENVIRONMENT_HELP, keepKeyHint, PROVIDER_NAME, providerBody, providerEditForm, providerFields, type AwsAuthKind, type ProviderField, type ProviderKindInput,
} from '../logic/forms.ts';

const props = withDefaults(defineProps<{
  busy?: boolean;
  problem?: string;
  kind?: ProviderKindInput;
  /** A saved provider to edit (its settings, keys as their last four); absent to add one. */
  editing?: ProviderSettings | undefined;
  /** Try the details as typed; the Test button shows only with it. */
  test?: ((input: ProviderEdit) => Promise<Outcome<ProviderTestResult>>) | undefined;
}>(), { busy: false, problem: '', kind: 'openrouter', editing: undefined, test: undefined });
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ save: [input: ProviderEdit] }>();

/** The saved provider as the form opens it, when editing. */
const saved = computed(() => (props.editing === undefined ? undefined : providerEditForm(props.editing)));
const kind = ref<ProviderKindInput>(props.kind);
const fields = ref<Partial<Record<ProviderField, string>>>({});
const auth = ref<AwsAuthKind>(AWS_AUTH_DEFAULT);
const tried = ref(false);
const kinds = ProviderKind.options.map((k): SelectOption<ProviderKindInput> => ({ value: k, label: PROVIDER_NAME[k] }));
/** Keys may be left blank to keep the saved ones: editing, unless Bedrock now signs in another way. */
const keep = computed(() => saved.value !== undefined && (kind.value !== 'aws' || auth.value === saved.value.auth));
const shown = computed(() => providerFields(kind.value, auth.value, keep.value));
const checked = computed(() => providerBody(kind.value, fields.value, auth.value, keep.value));
const title = computed(() => (saved.value === undefined ? 'Add a provider' : `Edit ${PROVIDER_NAME[saved.value.kind]}`));
/** The hint under a field: a kept key's, else its own. */
function hintOf(field: { readonly name: ProviderField; readonly secret: boolean; readonly hint?: string }): string {
  return field.secret && keep.value ? keepKeyHint(saved.value?.last4[field.name]) : field.hint ?? '';
}
const errorOf = (field: ProviderField): string => (tried.value && !checked.value.ok ? checked.value.problems[field] ?? '' : '');

/** The test going on, and its result: for the details it tried, so changing any of them hides it. */
const testing = ref(false);
const tested = ref<{ readonly for: string; readonly result: Outcome<ProviderTestResult> } | undefined>(undefined);
const typed = computed(() => JSON.stringify(checked.value.ok ? checked.value.value : { kind: kind.value, auth: auth.value, fields: fields.value }));
const result = computed(() => (tested.value?.for === typed.value ? tested.value.result : undefined));
const resultTone = computed(() => (result.value?.ok === true && result.value.value.ok ? 'ok' : 'danger'));
const resultText = computed(() => (result.value === undefined ? '' : result.value.ok ? result.value.value.message : result.value.problem));

watch(open, (isOpen) => {
  if (!isOpen) { return; }
  const start = saved.value;
  kind.value = start?.kind ?? props.kind;
  auth.value = start?.auth ?? AWS_AUTH_DEFAULT;
  fields.value = { ...start?.fields };
  tried.value = false;
  tested.value = undefined;
}, { immediate: true });

function set(field: ProviderField, value: string): void {
  fields.value = { ...fields.value, [field]: value };
}

function save(): void {
  tried.value = true;
  if (checked.value.ok) { emit('save', checked.value.value); }
}

async function runTest(): Promise<void> {
  tried.value = true;
  if (props.test === undefined || !checked.value.ok || testing.value) { return; }
  const input = checked.value.value;
  const tries = typed.value;
  testing.value = true;
  try {
    tested.value = { for: tries, result: await props.test(input) };
  } finally {
    testing.value = false;
  }
}
</script>

<template>
  <UiDialog v-model:open="open" :title="title" :description="saved === undefined ? 'Its models become available to every agent.' : 'Change its settings. Key fields left blank keep the saved keys.'" width="480px">
    <form class="form" novalidate data-testid="provider-form" @submit.prevent="save">
      <UiSelect v-if="saved === undefined" v-model="kind" :options="kinds" label="Provider" />
      <UiField v-if="kind === 'aws'" label="Sign in with" :hint="auth === 'environment' ? AWS_ENVIRONMENT_HELP : ''">
        <UiSegmented v-model="auth" :options="AWS_AUTH" label="Sign in with" data-testid="provider-aws-auth" />
      </UiField>
      <template v-for="field in shown" :key="`${kind}-${auth}-${field.name}`">
        <UiSwitch
          v-if="field.kind === 'flag'" :model-value="fields[field.name] === 'true'" :label="field.label" :description="field.hint ?? ''"
          :data-testid="`provider-${field.name}`" @update:model-value="set(field.name, $event ? 'true' : '')"
        />
        <UiInput
          v-else :model-value="fields[field.name] ?? ''" :label="field.label" :required="field.required" :data-testid="`provider-field-${field.name}`"
          :hint="hintOf(field)" :placeholder="field.secret && keep ? '••••' + (saved?.last4[field.name] ?? '') : field.placeholder ?? ''"
          :type="field.secret ? 'password' : 'text'" :autocomplete="field.secret ? 'new-password' : 'off'" :error="errorOf(field.name)"
          @update:model-value="set(field.name, $event)"
        />
      </template>
      <div v-if="test !== undefined" class="test" data-testid="provider-test-area">
        <UiButton icon="refresh" :loading="testing" :disabled="busy" data-testid="provider-test" @click="runTest">
          {{ testing ? 'Testing…' : 'Test' }}
        </UiButton>
        <UiBanner v-if="result !== undefined" :tone="resultTone" data-testid="provider-test-result">{{ resultText }}</UiBanner>
      </div>
      <UiBanner v-if="problem !== ''" tone="danger">{{ problem }}</UiBanner>
    </form>
    <template #footer>
      <UiButton variant="ghost" @click="open = false">Cancel</UiButton>
      <UiButton variant="primary" :loading="busy" data-testid="provider-save" @click="save">Save provider</UiButton>
    </template>
  </UiDialog>
</template>

<style scoped>
.form { display: grid; gap: var(--space-4); }
.test { display: grid; gap: var(--space-2); justify-items: start; }
.test :deep(.ui-banner) { justify-self: stretch; }
</style>
