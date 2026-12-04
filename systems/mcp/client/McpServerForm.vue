<script setup lang="ts">
/**
 * An MCP server's settings (`McpServerConfig`): its label and description; how the hub reaches it (a URL over
 * streamable HTTP or SSE, or a command it starts, with arguments, environment values and a folder); how it signs in;
 * which calls wait for approval and whether the server's own read-only marks are trusted; whether its prompts and
 * resources are mirrored; and its limits. The parent checks and saves the draft; problems come by config path.
 */
import type { SegmentChoice } from '@fnloom/sdk';
import { draftFields, PairRowsEditor, RemoteAuthFields, useParts, type PathProblems } from '@fnloom/sdk/client-ui';
import { computed } from 'vue';
import type { McpApproval } from '../shared/servers.ts';
import { APPROVAL_WORDS, TRANSPORT_WORDS, type McpServerDraft, type McpTransportType } from './logic.ts';

withDefaults(defineProps<{ problems?: PathProblems }>(), { problems: () => ({}) });
const draft = defineModel<McpServerDraft>({ required: true });
const { Input, Textarea, Segmented, ChipInput, Switch } = useParts();

const TRANSPORTS: readonly SegmentChoice[] = (['http', 'sse', 'stdio'] as const).map((type) => ({ value: type, label: TRANSPORT_WORDS[type].label }));
const APPROVALS: readonly SegmentChoice[] = (['writes', 'always', 'never'] as const).map((value) => ({ value, label: APPROVAL_WORDS[value].label }));
const isTransport = (value: string): value is McpTransportType => value in TRANSPORT_WORDS;
const isApproval = (value: string): value is McpApproval => value in APPROVAL_WORDS;

const field = draftFields(draft);
const label = field('label');
const description = field('description');
const transportField = field('transport');
const transport = computed({ get: (): string => transportField.value, set: (next: string) => { if (isTransport(next)) { transportField.value = next; } } });
const command = field('command');
const args = field('args');
const env = field('env');
const cwd = field('cwd');
const url = field('url');
const auth = field('auth');
const trusted = field('trusted');
const approvalField = field('approval');
const approval = computed({ get: (): string => approvalField.value, set: (next: string) => { if (isApproval(next)) { approvalField.value = next; } } });
const prompts = field('prompts');
const resources = field('resources');
const maxTools = field('maxTools');
const timeout = field('timeout');

const approvalAbout = computed(() => APPROVAL_WORDS[draft.value.approval].about);
const readArg = (text: string): string | undefined => (text === '' ? undefined : text);
</script>

<template>
  <div class="form" data-testid="mcp-server-form">
    <component :is="Input" v-model="label" label="Name" placeholder="Linear" required :error="problems['label'] ?? ''" data-testid="server-label" />
    <component :is="Textarea" v-model="description" label="Description" :rows="2" placeholder="What it is for" />

    <div class="group">
      <span class="group-label">Transport</span>
      <component :is="Segmented" v-model="transport" :options="TRANSPORTS" label="Transport" data-testid="server-transport" />
      <p class="hint">{{ TRANSPORT_WORDS[draft.transport].about }}</p>
    </div>
    <component
      :is="Input" v-if="draft.transport !== 'stdio'" v-model="url" label="URL" type="url" placeholder="https://mcp.example.com/mcp" required
      :error="problems['transport.url'] ?? problems['transport'] ?? ''" data-testid="server-url"
    />
    <template v-else>
      <div class="pair">
        <component :is="Input" v-model="command" label="Command" placeholder="npx" required :error="problems['transport.command'] ?? problems['transport'] ?? ''" data-testid="server-command" />
        <component :is="Input" v-model="cwd" label="Folder" placeholder="Where it runs (optional)" />
      </div>
      <component :is="ChipInput" v-model="args" label="Arguments" placeholder="-y @modelcontextprotocol/server-github" hint="Enter adds one, in order." :read="readArg" refusal="Type an argument." />
      <PairRowsEditor
        v-model:rows="env" label="Environment" name-placeholder="GITHUB_TOKEN" secret :kept="draft.envKept"
        hint="Credentials for a command go here; the hub seals them." :error="problems['transport.env'] ?? ''" testid="server-env"
        @replace="draft = { ...draft, envKept: false, env: [] }"
      />
    </template>

    <RemoteAuthFields v-if="draft.transport !== 'stdio'" v-model="auth" :problems="problems" />

    <div class="group">
      <span class="group-label">Approval</span>
      <component :is="Segmented" v-model="approval" :options="APPROVALS" label="Approval" data-testid="server-approval" />
      <p class="hint">{{ approvalAbout }}</p>
    </div>
    <div class="switches">
      <component :is="Switch" v-model="trusted" label="Trust its read-only marks" description="Its own annotations may let reads run without approval." />
      <component :is="Switch" v-model="prompts" label="Prompts as /commands" description="Each prompt becomes a context item with a command." />
      <component :is="Switch" v-model="resources" label="Resources" description="Its resources show under its own root." />
    </div>
    <div class="pair">
      <component :is="Input" v-model="maxTools" label="Most tools" type="number" hint="Tools past this are left out." :error="problems['maxTools'] ?? ''" />
      <component :is="Input" v-model="timeout" label="Call timeout (seconds)" type="number" :error="problems['timeout'] ?? ''" />
    </div>
  </div>
</template>

<style scoped>
.form { display: grid; gap: var(--space-4); min-width: 0; }
.group { display: grid; gap: var(--space-2); }
.group-label { font-size: var(--text-sm); font-weight: var(--weight-medium); }
.hint { margin: 0; color: var(--text-faint); font-size: var(--text-xs); }
.pair { display: grid; gap: var(--space-3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); }
.switches { display: grid; gap: var(--space-3); }
</style>
