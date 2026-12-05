<script setup lang="ts">
/**
 * Who is in a chat: each person and agent with their avatar, name and part. Its owner, while the hub shares with named
 * people (`sharing.people`), shares it here: pick a person, choose whether they may send or only read, Add; then
 * change what each may do, or Remove them. Someone it is shared with sees who else is in it, and what they may do.
 * The owner's switch "Only answer when someone addresses it" (off unless set) is here too; others see how it is set.
 * While the hub can't share chats with people (fnloom Pro), a note under them says so (`pro/`).
 */
import { ActorId, type ChatAccess, type Session, type SessionPerson } from '@fnloom/core';
import { computed, ref } from 'vue';
import { UiAvatar, UiButton, UiPicker, UiSelect, UiSwitch, type SelectOption } from '../../ui/index.ts';
import { usePickerSources } from '../../components/pickers/sources.ts';
import { useCapabilities } from '../../extensions/inject.ts';
import ProNote from '../../pro/ProNote.vue';

const props = withDefaults(defineProps<{
  participants: Session['participants'];
  /** A person's or agent's name. */
  nameOf: (actor: Session['participants'][number]) => string;
  /** Who is in the chat by name, once read (an email shown under a person's name). */
  people?: readonly SessionPerson[];
  /** The signed-in person is the chat's owner, so they may share it. */
  owner?: boolean;
  /** Share the chat with a person, change what they may do, or take them out; resolves once the hub answered. */
  share?: ((user: ActorId, access: ChatAccess | 'none') => Promise<boolean>) | undefined;
  /** The chat's "Only answer when someone addresses it" (`Session.addressedOnly`). */
  addressedOnly?: boolean;
  /** Change it (its owner); resolves once the hub answered. */
  setAddressedOnly?: ((on: boolean) => Promise<boolean>) | undefined;
  /** Show the note about sharing chats (the People panel; not where the chat's settings list its people). */
  proNote?: boolean;
}>(), { people: () => [], owner: false, share: undefined, addressedOnly: false, setAddressedOnly: undefined, proNote: true });

const PART: Record<Session['participants'][number]['role'], string> = { owner: 'Owner', member: 'Can send', viewer: 'Can read', agent: 'Agent' };
const ACCESS_OPTIONS: readonly SelectOption<ChatAccess>[] = [{ value: 'send', label: 'Can send' }, { value: 'view', label: 'Can read' }];

const sharing = useCapabilities().can('sharing.people');
const sources = usePickerSources();
const personSource = sources.source('person');
/** Sharing is offered to the owner while the hub shares with people. */
const editable = computed(() => props.owner && sharing.value && props.share !== undefined);

const picked = ref<readonly string[]>([]);
const access = ref<ChatAccess>('send');
const busy = ref(false);

/** What 'addresses it' means, said where the switch is. */
const ADDRESSED_HINT = 'When on, the agent answers only a message that replies to one of its messages, is sent with Reply all, or names it with @ (@agent, or its name such as @chat). Off: it answers everyone.';
const quiet = computed({
  get: () => props.addressedOnly,
  set: (on: boolean) => { if (props.setAddressedOnly !== undefined && props.owner) { void props.setAddressedOnly(on); } },
});

const emailOf = (actor: string): string | undefined => props.people.find((p) => p.actor === actor)?.email;
const accessOf = (role: string): ChatAccess => (role === 'viewer' ? 'view' : 'send');

async function run(user: ActorId, next: ChatAccess | 'none'): Promise<void> {
  if (props.share === undefined || busy.value) { return; }
  busy.value = true;
  try { await props.share(user, next); } finally { busy.value = false; }
}

async function add(): Promise<void> {
  const read = ActorId.safeParse(picked.value[0]);
  if (!read.success) { return; }
  await run(read.data, access.value);
  picked.value = [];
}

function change(user: string, next: ChatAccess): void {
  const read = ActorId.safeParse(user);
  if (read.success) { void run(read.data, next); }
}

function remove(user: string): void {
  const read = ActorId.safeParse(user);
  if (read.success) { void run(read.data, 'none'); }
}
</script>

<template>
  <div class="session-people">
    <ul class="people" data-testid="people">
      <li v-for="p in participants" :key="p.actor" class="member" :data-testid="`person-${p.actor}`">
        <UiAvatar :name="nameOf(p)" :kind="p.role === 'agent' ? 'agent' : 'person'" :size="28" />
        <span class="who">
          <span class="name">{{ nameOf(p) }}</span>
          <span v-if="p.role !== 'agent' && emailOf(p.actor)" class="email">{{ emailOf(p.actor) }}</span>
        </span>
        <template v-if="editable && (p.role === 'member' || p.role === 'viewer')">
          <UiSelect
            :model-value="accessOf(p.role)" :options="ACCESS_OPTIONS" label="What they may do" hide-label size="sm" :disabled="busy" data-testid="share-access"
            @update:model-value="(next: ChatAccess) => change(p.actor, next)"
          />
          <UiButton size="sm" variant="ghost" :disabled="busy" data-testid="share-remove" @click="remove(p.actor)">Remove</UiButton>
        </template>
        <span v-else class="role">{{ PART[p.role] }}</span>
      </li>
    </ul>
    <UiSwitch
      v-model="quiet" label="Only answer when someone addresses it" :description="ADDRESSED_HINT" :disabled="!owner || setAddressedOnly === undefined"
      data-testid="addressed-only"
    />
    <form v-if="editable" class="share" data-testid="share-form" @submit.prevent="add">
      <p class="lead">Share this chat with someone: they see it, live, and may send in it or only read it.</p>
      <UiPicker v-model="picked" :source="personSource" :max="1" label="Person" placeholder="Find a person" :code="false" testid="share-person" />
      <div class="row">
        <UiSelect v-model="access" :options="ACCESS_OPTIONS" label="They may" size="sm" data-testid="share-new-access" />
        <UiButton type="submit" size="sm" :disabled="busy || picked.length === 0" data-testid="share-add">Share</UiButton>
      </div>
    </form>
    <ProNote v-if="proNote" page="chat-people" />
  </div>
</template>

<style scoped>
.session-people { display: grid; gap: var(--space-4); }
.people { display: grid; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.member { display: flex; align-items: center; gap: var(--space-3); min-height: 36px; }
.who { display: grid; flex: 1; min-width: 0; }
.name, .email { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.email { color: var(--text-faint); font-size: var(--text-xs); }
.role { color: var(--text-faint); font-size: var(--text-xs); }
.share { display: grid; gap: var(--space-2); padding-top: var(--space-3); border-top: 1px solid var(--border); }
.lead { margin: 0; color: var(--text-muted); font-size: var(--text-sm); }
.row { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--space-2); }
</style>
