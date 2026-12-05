/**
 * The admin forms' drafts and how each becomes the body its endpoint takes. A draft is what the inputs hold (text as
 * typed; writable, since the inputs edit it); `…Body` builds the candidate and checks it with the endpoint's own body
 * schema from the spec, so the form and the hub agree and a schema change reaches the form. Problems come back one
 * per top-level field.
 */
import {
  InstallSource, ProviderEdit, ProviderInput, ProviderKind, type ProviderSettings, type ActorKind, type ActorMatch, type Approver, type BudgetPeriod, type BudgetRule, type LimitLevel, type ModelCategory, type Policy, type Priority, type PriorityLevel,
  type PriorityRule, type AutoPairChoice, type ModelProvider,
} from '@fnloom/core';
import type { z } from 'zod';
import { checkForm, type FieldProblems } from '../../state/problems.ts';
import { hubWebSpec } from '@fnloom/core';
import { WINDOWS } from './limits.ts';

/** Every key of any member of a union of objects. */
type KeysOfUnion<U> = U extends unknown ? keyof U : never;

/** A checked body, or a problem per field. */
export type Checked<T, K extends string> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problems: FieldProblems<K> };

/** The bodies the forms send, straight from the spec. */
export const BODIES = {
  setBudget: hubWebSpec.endpoints.setBudget.cfg.body,
  setPriority: hubWebSpec.endpoints.setPriority.cfg.body,
  setPolicy: hubWebSpec.endpoints.setPolicy.cfg.body,
  setModelCategory: hubWebSpec.endpoints.setModelCategory.cfg.body,
  createPairingToken: hubWebSpec.endpoints.createPairingToken.cfg.body,
  upgradeSystem: hubWebSpec.endpoints.upgradeSystem.cfg.body,
} as const;

export type BudgetBody = z.output<typeof BODIES.setBudget>;
export type PriorityBody = z.output<typeof BODIES.setPriority>;
export type PolicyBody = z.output<typeof BODIES.setPolicy>;
export type CategoryBody = z.output<typeof BODIES.setModelCategory>;

/** Text to an optional number: '' is absent; anything else must read as a number (or the schema says so). */
const numberOf = (text: string): number | undefined => (text.trim() === '' ? undefined : Number(text));
/** Drop absent fields, so optional ones are left out rather than sent as undefined. */
const present = (entries: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== undefined && v !== ''));
const toText = (value: number | undefined): string => (value === undefined ? '' : String(value));

// ─── Where a rule lives ───────────────────────────────────────────────────────

/** A scope as the inputs hold it: the level, and the id or name it points at (none for the hub). */
export interface ScopeDraft<L extends string> {
  level: L;
  target: string;
}

/** The levels whose target is an actor picked from a list; the rest are typed. */
export const ACTOR_LEVELS = { group: 'group', user: 'user' } as const satisfies Partial<Record<LimitLevel, ActorKind>>;

/** The candidate scope object for a level and target. The scope's key is its level's name. */
function scopeOf(draft: ScopeDraft<string>): Record<string, unknown> {
  return draft.level === 'hub' || draft.level === 'work' ? { scope: draft.level } : { scope: draft.level, [targetKey(draft.level)]: draft.target.trim() };
}

/** The field a level's target is kept in: its own name, but a context group's is `group`. */
function targetKey(level: string): string {
  return level === 'contextGroup' ? 'group' : level;
}

/** A scope back to its draft. */
function scopeDraftOf<L extends string>(scope: { readonly scope: L } & Readonly<Record<string, unknown>>): ScopeDraft<L> {
  const target = scope[targetKey(scope.scope)];
  return { level: scope.scope, target: typeof target === 'string' ? target : '' };
}

// ─── Budgets ──────────────────────────────────────────────────────────────────

/** How a budget's period is chosen: one of `BudgetPeriod`'s literals, or the key of its object form (`window`). */
export type PeriodKind = Exclude<BudgetPeriod, object> | KeysOfUnion<Extract<BudgetPeriod, object>>;

export interface BudgetDraft {
  scope: ScopeDraft<LimitLevel>;
  period: PeriodKind;
  /** The window's length, ms. */
  window: number;
  maxCost: string;
  maxTokens: string;
  maxCalls: string;
  /** Seconds, for per-message budgets. */
  maxTime: string;
  share: NonNullable<BudgetRule['share']>;
  onLimit: BudgetRule['onLimit'];
}

/** A new budget's draft, or an existing one's. */
export function budgetDraft(rule?: BudgetRule): BudgetDraft {
  const period = rule?.period;
  return {
    scope: rule === undefined ? { level: 'hub', target: '' } : scopeDraftOf(rule.target),
    period: period === undefined || typeof period === 'object' ? 'window' : period,
    window: period !== undefined && typeof period === 'object' ? period.window : WINDOWS[1].ms,
    maxCost: rule === undefined ? '' : String(rule.maxCost),
    maxTokens: toText(rule?.maxTokens),
    maxCalls: toText(rule?.maxCalls),
    maxTime: rule?.maxTime === undefined ? '' : String(rule.maxTime / 1_000),
    share: rule?.share ?? 'pooled',
    onLimit: rule?.onLimit ?? 'refuse',
  };
}

/** A budget draft to the body `setBudget` takes. */
export function budgetBody(draft: BudgetDraft): Checked<BudgetBody, Extract<keyof BudgetBody, string>> {
  const period: BudgetPeriod = draft.period === 'window' ? { window: draft.window } : draft.period;
  const seconds = numberOf(draft.maxTime);
  return checkForm(BODIES.setBudget, present({
    target: scopeOf(draft.scope),
    period,
    maxCost: numberOf(draft.maxCost) ?? Number.NaN,
    maxTokens: numberOf(draft.maxTokens),
    maxCalls: numberOf(draft.maxCalls),
    maxTime: draft.period === 'per-turn' && seconds !== undefined ? Math.round(seconds * 1_000) : undefined,
    share: draft.scope.level === 'group' ? draft.share : undefined,
    onLimit: draft.onLimit,
  }));
}

// ─── Priority rules ───────────────────────────────────────────────────────────

export interface PriorityDraft {
  scope: ScopeDraft<PriorityLevel>;
  default: Priority | '';
  max: Priority | '';
}

export function priorityDraft(rule?: PriorityRule): PriorityDraft {
  return {
    scope: rule === undefined ? { level: 'hub', target: '' } : scopeDraftOf(rule.target),
    default: rule?.default ?? '',
    max: rule?.max ?? '',
  };
}

/** A priority draft to the body `setPriority` takes. At least one of default and max must be set. */
export function priorityBody(draft: PriorityDraft): Checked<PriorityBody, Extract<keyof PriorityBody, string>> {
  if (draft.default === '' && draft.max === '') { return { ok: false, problems: { default: 'Set a default, a ceiling, or both.' } }; }
  return checkForm(BODIES.setPriority, present({ target: scopeOf(draft.scope), default: draft.default, max: draft.max }));
}

// ─── Policies ─────────────────────────────────────────────────────────────────

/** How the subject is chosen: the key of an `ActorMatch` form. */
export type SubjectKind = KeysOfUnion<ActorMatch>;
/** Who answers an "ask". */
export type ApproverKind = Approver['by'];

export interface PolicyDraft {
  description: string;
  subject: SubjectKind;
  /** The actor or group id, or the actor kind. */
  subjectValue: string;
  fn: string;
  system: string;
  kind: string;
  /** Tags that must all match. */
  tags: string[];
  effect: Policy['decision']['effect'];
  reason: string;
  approver: ApproverKind;
  /** The actor or group id, or the judge fn. */
  approverValue: string;
  quorum: string;
  priority: string;
}

export function policyDraft(policy?: Policy): PolicyDraft {
  const subject = policy?.subject;
  const decision = policy?.decision;
  const approver = decision?.effect === 'ask' ? decision.approver : undefined;
  return {
    description: policy?.description ?? '',
    subject: subject === undefined || 'everyone' in subject ? 'everyone' : 'actor' in subject ? 'actor' : 'group' in subject ? 'group' : 'kind',
    subjectValue: subject === undefined || 'everyone' in subject ? '' : 'actor' in subject ? subject.actor : 'group' in subject ? subject.group : subject.kind,
    fn: policy?.target.fn ?? '',
    system: policy?.target.system ?? '',
    kind: policy?.target.kind ?? '',
    tags: [...(policy?.target.tags ?? [])],
    effect: decision?.effect ?? 'ask',
    reason: decision?.effect === 'deny' ? decision.reason : '',
    approver: approver?.by ?? 'turn-user',
    approverValue: approver === undefined ? '' : approver.by === 'actor' ? approver.actor : approver.by === 'group' ? approver.group : approver.by === 'judge' ? approver.fn : '',
    quorum: approver?.by === 'group' ? toText(approver.quorum) : '',
    priority: String(policy?.priority ?? 0),
  };
}

/** A policy draft to the body `setPolicy` takes. */
export function policyBody(draft: PolicyDraft): Checked<PolicyBody, Extract<keyof PolicyBody, string>> {
  const value = draft.subjectValue.trim();
  const subject = draft.subject === 'everyone' ? { everyone: true } : { [draft.subject]: value };
  const tags = draft.tags.map((t) => t.trim()).filter((t) => t !== '');
  const target = present({ fn: draft.fn.trim(), system: draft.system.trim(), kind: draft.kind.trim(), tags: tags.length === 0 ? undefined : tags });
  const approverValue = draft.approverValue.trim();
  const approver = draft.approver === 'actor' ? { by: 'actor', actor: approverValue }
    : draft.approver === 'group' ? present({ by: 'group', group: approverValue, quorum: numberOf(draft.quorum) })
      : draft.approver === 'judge' ? { by: 'judge', fn: approverValue }
        : { by: draft.approver };
  const decision = draft.effect === 'allow' ? { effect: 'allow' } : draft.effect === 'deny' ? { effect: 'deny', reason: draft.reason.trim() } : { effect: 'ask', approver };
  if (draft.effect === 'deny' && draft.reason.trim() === '') { return { ok: false, problems: { decision: 'Say why, for the people it stops.' } }; }
  if (draft.description.trim() === '') { return { ok: false, problems: { description: 'Required.' } }; }
  return checkForm(BODIES.setPolicy, { description: draft.description.trim(), subject, target, decision, priority: numberOf(draft.priority) ?? 0 });
}

// ─── Model categories ─────────────────────────────────────────────────────────

export interface CategoryDraft {
  name: string;
  description: string;
  models: readonly string[];
}

export function categoryDraft(category?: ModelCategory): CategoryDraft {
  return { name: category?.name ?? '', description: category?.description ?? '', models: category?.models ?? [] };
}

export function categoryBody(draft: CategoryDraft): Checked<CategoryBody, Extract<keyof CategoryBody, string>> {
  if (draft.name.trim() === '') { return { ok: false, problems: { name: 'Required.' } }; }
  if (draft.models.length === 0) { return { ok: false, problems: { models: 'Add at least one model.' } }; }
  return checkForm(BODIES.setModelCategory, { name: draft.name.trim(), description: draft.description.trim(), models: [...draft.models] });
}

// ─── Providers ────────────────────────────────────────────────────────────────

/** The provider kinds, from the input schema. */
export type ProviderKindInput = ProviderInput['provider'];
/** The AWS provider's ways to sign in: the hub machine's own AWS login, an access key pair, or a Bedrock API key. */
export type AwsAuthKind = Extract<ProviderInput, { provider: 'aws' }>['auth']['kind'];
/** The AWS sign-in choices, in the order the form offers them. */
export const AWS_AUTH = [
  { value: 'environment', label: 'This machine’s AWS login' }, { value: 'keys', label: 'Access keys' }, { value: 'apiKey', label: 'API key' },
] as const satisfies readonly { readonly value: AwsAuthKind; readonly label: string }[];
/** The AWS sign-in the form starts on: the machine's own login, which needs no keys. */
export const AWS_AUTH_DEFAULT: AwsAuthKind = 'environment';
/** What signing in with the machine's own AWS login means, under the choice. */
export const AWS_ENVIRONMENT_HELP = 'The hub uses whatever AWS login the machine it runs on already has: the AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY env vars, an aws sso login or aws configure sign-in (AWS_PROFILE picks a named one), or the machine’s own role on AWS. No keys are stored here. Test checks it can reach Bedrock.';
/** Every field any provider takes, besides its kind: AWS's sign-in fields are flattened into the form. */
export type ProviderField = Exclude<KeysOfUnion<ProviderInput>, 'provider' | 'auth'> | Exclude<KeysOfUnion<Extract<ProviderInput, { provider: 'aws' }>['auth']>, 'kind'>;

/**
 * One provider field: its label, whether it is a secret, an optional hint, and what its text is read as: a number, a
 * list (comma or line separated), a switch (`flag`: on is `true`, off leaves it out), or text as typed.
 */
interface ProviderFieldInfo {
  readonly label: string;
  readonly secret: boolean;
  readonly hint?: string;
  readonly placeholder?: string;
  readonly kind?: 'number' | 'list' | 'flag';
}

/** Every provider field's label, and whether it is a secret. Adding a field to `ProviderInput` breaks this until it is named. */
export const PROVIDER_FIELDS = {
  apiKey: { label: 'API key', secret: true },
  baseURL: { label: 'Base URL', secret: false },
  contextWindow: { label: 'Context window (tokens)', secret: false, kind: 'number' },
  decisionModels: {
    label: 'Decision models', secret: false, kind: 'list', placeholder: 'qwen3-systemone',
    hint: 'System One models to treat as decision models, comma separated. Only needed when the server’s /api/show lists no capabilities; newer servers say so themselves.',
  },
  region: { label: 'Region', secret: false, placeholder: 'us-east-1' },
  accessKeyId: { label: 'Access key ID', secret: false },
  secretAccessKey: { label: 'Secret access key', secret: true },
  sessionToken: { label: 'Session token', secret: true, hint: 'Only for temporary credentials.' },
  profilePrefix: { label: 'Inference profile prefix', secret: false, placeholder: 'us.', hint: 'Left empty, one is picked for the region.' },
  zdrAccount: {
    label: 'Zero data retention arrangement', secret: false, kind: 'flag',
    hint: 'On when this account has the provider’s zero data retention (OpenAI and Anthropic grant it by agreement; on Bedrock, the account’s data retention mode is none). Without it, calls that require zero data retention are refused.',
  },
} as const satisfies Record<ProviderField, ProviderFieldInfo>;

/** Every provider kind's name. */
export const PROVIDER_NAME = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google Gemini', openrouter: 'OpenRouter', ollama: 'Ollama', aws: 'Amazon Bedrock', replicate: 'Replicate' } as const satisfies Record<ProviderKindInput, string>;

/** Who serves a model, in words: a provider kind's name, or a system's provider as `<system>/<name>`. */
export function modelProviderName(provider: ModelProvider): string {
  const kind = ProviderKind.safeParse(provider);
  return kind.success ? PROVIDER_NAME[kind.data] : provider;
}

const isProviderField = (key: string): key is ProviderField => key in PROVIDER_FIELDS;

/**
 * The input schema of one provider kind: every key required (`ProviderInput`, adding one), or keys that may be left
 * blank to keep the saved ones (`ProviderEdit`, editing one).
 */
function providerSchema(kind: ProviderKindInput, keep = false) {
  const schema = (keep ? ProviderEdit : ProviderInput).options.find((option) => option.shape.provider.value === kind);
  if (schema === undefined) { throw new Error(`No provider input schema for ${kind}`); }
  return schema;
}

/** The schema of one AWS sign-in choice. */
function awsAuthSchema(auth: AwsAuthKind, keep = false) {
  const shape = providerSchema('aws', keep).shape;
  if (!('auth' in shape)) { throw new Error('The AWS provider input has no sign-in'); }
  const schema = shape.auth.options.find((option) => option.shape.kind.value === auth);
  if (schema === undefined) { throw new Error(`No AWS sign-in schema for ${auth}`); }
  return schema;
}

/** One field the form shows. */
export interface ProviderFormField extends ProviderFieldInfo {
  readonly name: ProviderField;
  readonly required: boolean;
}

/** A shape's named fields, in order, with whether each is required. */
function fieldsOf(shape: Readonly<Record<string, z.ZodType>>): ProviderFormField[] {
  return Object.entries(shape).flatMap(([name, field]): ProviderFormField[] => (isProviderField(name)
    ? [{ name, ...PROVIDER_FIELDS[name], required: !field.safeParse(undefined).success }]
    : []));
}

/**
 * The fields a provider kind takes, in schema order, with whether each is required. AWS shows the chosen sign-in's
 * fields after the region. With `keep` (editing a saved provider) its key fields may be left blank.
 */
export function providerFields(kind: ProviderKindInput, auth: AwsAuthKind = 'keys', keep = false): readonly ProviderFormField[] {
  const shape: Readonly<Record<string, z.ZodType>> = providerSchema(kind, keep).shape;
  if (kind !== 'aws') { return fieldsOf(shape); }
  const top = fieldsOf(shape);
  return [...top.filter((f) => f.name === 'region'), ...fieldsOf(awsAuthSchema(auth, keep).shape), ...top.filter((f) => f.name !== 'region')];
}

/**
 * A provider's fields as typed, to the body `configureProvider` and `testProvider` take (AWS's sign-in fields gathered
 * under `auth`). With `keep` (editing a saved provider), a key left blank is left out, so the hub keeps the saved one.
 */
export function providerBody(kind: ProviderKindInput, fields: Readonly<Partial<Record<ProviderField, string>>>, auth: AwsAuthKind = 'keys', keep = false): Checked<ProviderEdit, ProviderField> {
  const values = (from: readonly ProviderFormField[]): Record<string, unknown> => present(Object.fromEntries(from.map((f) => [f.name, fieldValue(f, fields[f.name])])));
  const authFields = kind === 'aws' ? fieldsOf(awsAuthSchema(auth, keep).shape) : [];
  const own = providerFields(kind, auth, keep).filter((f) => !authFields.some((a) => a.name === f.name));
  const candidate = kind === 'aws' ? { provider: kind, ...values(own), auth: { kind: auth, ...values(authFields) } } : { provider: kind, ...values(own) };
  const checked = checkForm(providerSchema(kind, keep), candidate);
  if (checked.ok) { return { ok: true, value: checked.value }; }
  const problems: FieldProblems<ProviderField> = {};
  const found = kind === 'aws' && 'auth' in checked.problems ? { ...checked.problems, ...authProblems(auth, candidate, keep) } : checked.problems;
  for (const [key, message] of Object.entries(found)) { if (isProviderField(key)) { problems[key] = message; } }
  return { ok: false, problems };
}

/** A field's text as its schema takes it: a number, a list (empty when nothing is listed), or the text trimmed. */
function fieldValue(field: ProviderFieldInfo, text: string | undefined): unknown {
  const trimmed = text?.trim();
  if (trimmed === undefined || trimmed === '') { return undefined; }
  if (field.kind === 'flag') { return trimmed === 'true' ? true : undefined; }
  if (field.kind === 'number') { return Number(trimmed); }
  if (field.kind === 'list') {
    const items = trimmed.split(/[,\n]/).map((item) => item.trim()).filter((item) => item !== '');
    return items.length === 0 ? undefined : items;
  }
  return trimmed;
}

/** The AWS sign-in's problems, one per field. */
function authProblems(auth: AwsAuthKind, candidate: Readonly<Record<string, unknown>>, keep = false): Readonly<Record<string, string | undefined>> {
  const checked = checkForm(awsAuthSchema(auth, keep), candidate['auth']);
  return checked.ok ? {} : checked.problems;
}

/** A saved provider opened to edit: its kind, how it signs in, its other fields as the form holds them, and each saved key's last four characters. */
export interface ProviderEditForm {
  readonly kind: ProviderKindInput;
  readonly auth: AwsAuthKind;
  /** The fields that aren't keys, as text (a switch is `true` or blank, a list comma separated). */
  readonly fields: Partial<Record<ProviderField, string>>;
  /** Each saved key's last four characters, by field (empty when it couldn't be read). */
  readonly last4: Partial<Record<ProviderField, string>>;
}

/** A saved provider's settings (`ProviderSettings`, keys as their last four) as the edit form opens them: keys blank. */
export function providerEditForm(settings: ProviderSettings): ProviderEditForm {
  const flat: Record<string, unknown> = { ...settings, ...('auth' in settings ? settings.auth : {}) };
  const fields: Partial<Record<ProviderField, string>> = {};
  const last4: Partial<Record<ProviderField, string>> = {};
  for (const [name, value] of Object.entries(flat)) {
    if (!isProviderField(name) || value === undefined) { continue; }
    const text = (item: unknown): string => (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' ? String(item) : '');
    if (PROVIDER_FIELDS[name].secret) { last4[name] = text(value); continue; }
    fields[name] = Array.isArray(value) ? value.map(text).join(', ') : text(value);
  }
  return { kind: settings.provider, auth: 'auth' in settings ? settings.auth.kind : AWS_AUTH_DEFAULT, fields, last4 };
}

/** The hint under a key field left blank to keep the saved one, with its last four when known. */
export function keepKeyHint(last4: string | undefined): string {
  return last4 === undefined || last4 === '' ? 'Leave blank to keep the saved key.' : `Leave blank to keep the saved key (ending ${last4}).`;
}

// ─── Installing and pairing ───────────────────────────────────────────────────

/** Every install field. */
export type InstallField = KeysOfUnion<InstallSource>;

/** Where an installed system comes from: a package, a folder, or a git repository. Each names the field that tells its `InstallSource` form apart. */
export const INSTALL_KINDS = ['package', 'path', 'git'] as const satisfies readonly InstallField[];
export type InstallKind = (typeof INSTALL_KINDS)[number];

export interface InstallDraft {
  kind: InstallKind;
  fields: Readonly<Partial<Record<InstallField, string>>>;
}

/** The input schema of one install kind: the option of `InstallSource` keyed by it. */
function installSchema(kind: InstallKind) {
  const schema = InstallSource.options.find((option) => kind in option.shape);
  if (schema === undefined) { throw new Error(`No install source schema for ${kind}`); }
  return schema;
}

/** The fields of an install kind, in schema order. */
export function installFields(kind: InstallKind): readonly InstallField[] {
  return Object.keys(installSchema(kind).shape).filter(isInstallField);
}

/** Every install field, so a field added to `InstallSource` breaks this until it is named. */
const INSTALL_FIELD_NAMES = { package: true, version: true, path: true, git: true, ref: true, zip: true, file: true } as const satisfies Record<InstallField, true>;
const isInstallField = (key: string): key is InstallField => Object.hasOwn(INSTALL_FIELD_NAMES, key);

/** An install draft to the `source` `installSystem` takes. Every field of a source is needed, so none may be blank. */
export function installSource(draft: InstallDraft): Checked<InstallSource, InstallField> {
  const fields = installFields(draft.kind);
  const values = Object.fromEntries(fields.map((field) => [field, (draft.fields[field] ?? '').trim()]));
  const checked = checkForm(installSchema(draft.kind), values);
  const found: Readonly<Record<string, string | undefined>> = checked.ok ? {} : checked.problems;
  const problems: FieldProblems<InstallField> = {};
  for (const field of fields) {
    const message = values[field] === '' ? 'Required.' : found[field];
    if (message !== undefined) { problems[field] = message; }
  }
  if (checked.ok && Object.keys(problems).length === 0) { return { ok: true, value: checked.value }; }
  return { ok: false, problems };
}

/** How long a pairing token lasts, to choose from (ms). */
export const TOKEN_LIFETIMES = [
  { label: '15 minutes', ms: 900_000 },
  { label: '1 hour', ms: 3_600_000 },
  { label: '1 day', ms: 86_400_000 },
] as const;

/** How long an auto pair secret lasts, as the pairing forms offer it (90 days first: the hub's default); `null` never ends. */
export const AUTO_PAIR_LIFETIMES = [
  { label: '90 days', ms: 90 * 86_400_000 },
  { label: '30 days', ms: 30 * 86_400_000 },
  { label: '1 year', ms: 365 * 86_400_000 },
  { label: 'Never ends', ms: null },
] as const;

/** The pairing body's auto pair part: `{ autoPair }` when chosen, nothing otherwise. */
export function autoPairPart(choice: AutoPairChoice | undefined): { autoPair?: AutoPairChoice } {
  return choice === undefined ? {} : { autoPair: choice };
}

export type TokenBody = z.output<typeof BODIES.createPairingToken>;

/** A token request: an optional name it may claim, and how long it lasts. */
export function tokenBody(name: string, expiresIn: number): Checked<TokenBody, Extract<keyof TokenBody, string>> {
  const trimmed = name.trim();
  const checked = checkForm(BODIES.createPairingToken, trimmed === '' ? { expiresIn } : { name: trimmed, expiresIn });
  return checked.ok ? checked : { ok: false, problems: { ...checked.problems, ...(checked.problems.name === undefined ? {} : { name: 'Lowercase letters, digits and dashes, starting with a letter.' }) } };
}
