<script setup lang="ts">
/**
 * One entry of Review, laid out for its kind:
 * - a possible duplicate: the older item beside the newer one it may repeat, how alike their questions are and the
 *   decision model's reason; Merge (pick which to keep), Not a duplicate, or Hide the older;
 * - a contradiction: both items side by side with the reason, each with Hide;
 * - waiting for approval: the item, with Approve and Hide;
 * - waiting for removal: why its source dropped it, then Confirm removal or Keep.
 * Side by side on wide screens, one above the other on a phone. Every action is emitted; the page does it.
 */
import type { ContextReviewEntry, ContextStatusAction, QualifiedName } from '@fnloom/core';
import { computed } from 'vue';
import { UiButton, UiIcon } from '../../ui/index.ts';
import { similarityText } from '../logic/review.ts';
import ReviewItem from './ReviewItem.vue';

const props = withDefaults(defineProps<{ entry: ContextReviewEntry; now: number; busy?: boolean }>(), { busy: false });
const emit = defineEmits<{ merge: [entry: ContextReviewEntry]; notDuplicate: [entry: ContextReviewEntry]; status: [action: ContextStatusAction, name: QualifiedName, reason: string | undefined] }>();

const alike = computed(() => similarityText(props.entry.flag?.similarity));
const pair = computed(() => props.entry.other !== undefined && (props.entry.kind === 'duplicate' || props.entry.kind === 'contradiction'));
</script>

<template>
  <li class="entry" :data-kind="entry.kind" :data-context="entry.item.name" data-testid="review-entry">
    <template v-if="pair && entry.other">
      <div class="pair">
        <ReviewItem :item="entry.item" :now="now" :label="entry.kind === 'duplicate' ? 'Older' : 'This one'">
          <template v-if="entry.kind === 'contradiction'" #actions>
            <UiButton size="sm" icon="eye-off" :loading="busy" data-testid="review-hide-this" @click="emit('status', 'hide', entry.item.name, `Contradicted ${entry.other.name}.`)">Hide this one</UiButton>
          </template>
        </ReviewItem>
        <ReviewItem :item="entry.other" :now="now" :label="entry.kind === 'duplicate' ? 'Newer' : 'The other'">
          <template v-if="entry.kind === 'contradiction'" #actions>
            <UiButton size="sm" icon="eye-off" :loading="busy" data-testid="review-hide-other" @click="emit('status', 'hide', entry.other.name, `Contradicted ${entry.item.name}.`)">Hide this one</UiButton>
          </template>
        </ReviewItem>
      </div>
      <p v-if="entry.flag" class="why" data-testid="review-reason">
        <UiIcon :name="entry.kind === 'duplicate' ? 'copy' : 'warning'" :size="14" />
        <span><strong v-if="alike !== ''">{{ alike }}.</strong> {{ entry.flag.reason }}</span>
      </p>
      <div v-if="entry.kind === 'duplicate'" class="actions">
        <UiButton size="sm" variant="primary" icon="layers" :loading="busy" data-testid="review-merge" @click="emit('merge', entry)">Merge…</UiButton>
        <UiButton size="sm" icon="x" :loading="busy" data-testid="review-not-duplicate" @click="emit('notDuplicate', entry)">Not a duplicate</UiButton>
        <UiButton size="sm" variant="ghost" icon="eye-off" :loading="busy" data-testid="review-hide-older" @click="emit('status', 'hide', entry.item.name, `Repeats ${entry.other.name}.`)">Hide the older</UiButton>
      </div>
    </template>
    <template v-else-if="entry.kind === 'pending_approval'">
      <ReviewItem :item="entry.item" :now="now">
        <template #actions>
          <UiButton size="sm" variant="primary" icon="check" :loading="busy" data-testid="review-approve" @click="emit('status', 'approve', entry.item.name, undefined)">Approve</UiButton>
          <UiButton size="sm" icon="eye-off" :loading="busy" data-testid="review-hide" @click="emit('status', 'hide', entry.item.name, undefined)">Hide</UiButton>
        </template>
      </ReviewItem>
    </template>
    <template v-else-if="entry.kind === 'pending_removal'">
      <ReviewItem :item="entry.item" :now="now">
        <template #actions>
          <p class="why inline" data-testid="review-reason"><UiIcon name="info" :size="14" /><span>{{ entry.item.statusReason ?? 'Its source no longer has it.' }} It keeps working until the removal is confirmed.</span></p>
          <UiButton size="sm" variant="danger" icon="trash" :loading="busy" data-testid="review-confirm-removal" @click="emit('status', 'confirm_removal', entry.item.name, undefined)">Confirm removal</UiButton>
          <UiButton size="sm" icon="undo" :loading="busy" data-testid="review-keep" @click="emit('status', 'restore', entry.item.name, 'Kept after its source dropped it.')">Keep</UiButton>
        </template>
      </ReviewItem>
    </template>
    <!-- a flag whose other item is gone: the item alone -->
    <ReviewItem v-else :item="entry.item" :now="now" />
  </li>
</template>

<style scoped>
.entry { display: grid; gap: var(--space-2); min-width: 0; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
.why { display: flex; align-items: flex-start; gap: var(--space-2); margin: 0; color: var(--text-dim); font-size: var(--text-sm); overflow-wrap: anywhere; }
.why :deep(svg), .why > svg { flex: none; margin-top: 3px; }
.why.inline { flex-basis: 100%; }
.actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
@media (max-width: 719.98px) {
  .pair { grid-template-columns: minmax(0, 1fr); }
}
</style>
