<script setup lang="ts">
/**
 * One comment and its replies (hitl's thread in `review.js`): who wrote it and when, what it is on (lines, selected
 * text, a marked area with the marked-up picture), its photos, the replies (the chat agent's marked), and Reply,
 * Resolve or Reopen, Delete (for its author) and Send to chat, which starts a chat that opens with the comment and its
 * lines. Its pictures are the app's (`components.Image`): opened large with their actions (Add to chat, Mark up, …).
 */
import { computed, onMounted, ref, shallowRef } from 'vue';
import type { Comment } from '../../../shared/files-page.ts';
import { placeOf } from './logic.ts';
import { useFiles } from './state.ts';

const props = defineProps<{ comment: Comment; uri?: string | undefined; number?: number | undefined }>();
const emit = defineEmits<{ changed: [Comment]; removed: [string] }>();
const { api, ui, host } = useFiles();

const replying = ref(false);
const reply = ref('');
const busy = ref(false);
/** The pictures' data URLs, by photo id, once loaded. */
const pictures = shallowRef(new Map<string, string>());
const mine = computed(() => props.comment.author.id === host.user.id || host.user.role === 'admin');
const resolved = computed(() => props.comment.status === 'resolved');

onMounted(async () => {
  const refs = [...(props.comment.markup === undefined ? [] : [props.comment.markup]), ...props.comment.photos];
  for (const photo of refs) {
    const got = await api.photo(photo.id).catch(() => undefined);
    if (got !== undefined) { pictures.value = new Map([...pictures.value, [photo.id, `data:${got.mime};base64,${got.data}`]]); }
  }
});

async function act(work: () => Promise<void>, failed: string): Promise<void> {
  busy.value = true;
  try { await work(); } catch (error) { host.notify.error(failed, error instanceof Error ? error.message : String(error)); } finally { busy.value = false; }
}
const sendReply = () => act(async () => {
  const text = reply.value.trim();
  if (text === '') { return; }
  emit('changed', await api.reply(props.comment.id, text));
  reply.value = '';
  replying.value = false;
}, 'Couldn\'t send the reply');
const toggle = () => act(async () => { emit('changed', await api.resolve(props.comment.id, !resolved.value)); }, 'Couldn\'t change the comment');
const remove = () => act(async () => { if (await api.remove(props.comment.id)) { emit('removed', props.comment.id); } }, 'Couldn\'t delete the comment');
const toChat = () => act(() => api.sendToChat(props.comment, props.uri), 'Couldn\'t start a chat');
const when = (at: number) => host.format.relativeTime(at, Date.now());
</script>

<template>
  <article class="thread" :class="{ resolved }" :data-comment="comment.id">
    <header class="head">
      <span v-if="number !== undefined" class="pin">{{ number }}</span>
      <strong class="who">{{ comment.author.name }}</strong>
      <span v-if="comment.from === 'agent'" class="agent">agent</span>
      <span class="where">{{ placeOf(comment) }}</span>
      <time class="when" :title="host.format.fullTime(comment.createdAt)">{{ when(comment.createdAt) }}</time>
      <component :is="ui.Badge" v-if="resolved" tone="ok">Resolved</component>
    </header>
    <pre v-if="comment.quote" class="quote">{{ comment.quote }}</pre>
    <p class="body">{{ comment.body }}</p>
    <div v-if="comment.markup || comment.photos.length > 0" class="pics">
      <template v-for="photo in [...(comment.markup ? [comment.markup] : []), ...comment.photos]" :key="photo.id">
        <component
          :is="ui.Image" v-if="pictures.get(photo.id)" class="pic" :src="pictures.get(photo.id) ?? ''" size="thumb" where="page" :mime="photo.mime"
          :alt="photo.id === comment.markup?.id ? 'The marked-up picture' : 'A photo'" :name="`${photo.id === comment.markup?.id ? 'marked-up' : 'photo'}-${photo.id}.${photo.mime.split('/')[1] ?? 'png'}`"
        />
        <span v-else class="pic pic-wait" :aria-label="photo.id === comment.markup?.id ? 'The marked-up picture' : 'A photo'" />
      </template>
    </div>
    <ol v-if="comment.replies.length > 0" class="replies">
      <li v-for="r in comment.replies" :key="r.id" class="reply">
        <header class="head"><strong class="who">{{ r.author.name }}</strong><span v-if="r.from === 'agent'" class="agent">agent</span><time class="when">{{ when(r.at) }}</time></header>
        <p class="body">{{ r.body }}</p>
      </li>
    </ol>
    <form v-if="replying" class="reply-box" @submit.prevent="sendReply">
      <component :is="ui.Textarea" v-model="reply" label="Reply" hide-label placeholder="Reply…" :rows="2" />
      <div class="actions">
        <component :is="ui.Button" variant="ghost" size="sm" @click="replying = false">Cancel</component>
        <component :is="ui.Button" variant="primary" size="sm" type="submit" :loading="busy" :disabled="reply.trim() === ''">Reply</component>
      </div>
    </form>
    <footer v-else class="actions">
      <component :is="ui.Button" variant="ghost" size="sm" icon="reply" @click="replying = true">Reply</component>
      <component :is="ui.Button" variant="ghost" size="sm" :icon="resolved ? 'undo' : 'check'" :loading="busy" @click="toggle">{{ resolved ? 'Reopen' : 'Resolve' }}</component>
      <component :is="ui.Button" variant="ghost" size="sm" icon="chat" @click="toChat">Send to chat</component>
      <span class="grow" />
      <component :is="ui.Button" v-if="mine" variant="ghost" size="sm" icon="trash" @click="remove">Delete</component>
    </footer>
  </article>
</template>

<style scoped>
.thread { display: grid; gap: var(--space-2); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-left: 3px solid var(--accent); border-radius: var(--radius); background: var(--surface); font-family: var(--font, inherit); }
.thread.resolved { border-left-color: var(--ok); opacity: 0.85; }
.head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: var(--text-xs); }
.pin { display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: #ff2d55; color: #fff; font-weight: 700; font-size: 11px; }
.who { font-size: var(--text-sm); }
.agent { padding: 0 6px; border-radius: var(--radius-full); background: var(--accent-soft); color: var(--accent); }
.where, .when { color: var(--text-dim); }
.quote { margin: 0; max-height: 8em; overflow: auto; padding: 4px var(--space-2); border-left: 3px solid var(--border); background: var(--surface-2); font: var(--text-xs)/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
.body { margin: 0; font-size: var(--text-sm); white-space: pre-wrap; overflow-wrap: anywhere; }
.pics { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.pic-wait { display: block; width: 96px; height: 96px; border: 1px solid var(--border); border-radius: var(--radius-sm, 6px); background: var(--surface-2); }
.replies { display: grid; gap: var(--space-2); margin: 0; padding: 0 0 0 var(--space-3); list-style: none; border-left: 2px solid var(--border); }
.reply { display: grid; gap: 2px; }
.reply-box { display: grid; gap: var(--space-2); }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
.grow { flex: 1; }
</style>
