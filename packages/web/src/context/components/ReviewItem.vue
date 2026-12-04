<script setup lang="ts">
/**
 * One item as Review shows it: its question (when it has one), its title (opening the item), its system and status,
 * when its text last changed, and the start of its text, so an admin can judge it without opening it. `label` names its
 * side of a pair ("Older", "Newer"). The `actions` slot holds what can be done to this one item.
 */
import type { ContextReviewItem } from '@fnloom/core';
import { links } from '../../app/routes.ts';
import { fullTime, relativeTime, UiBadge } from '../../ui/index.ts';
import { STATUS_WORDS } from '../logic/context.ts';
import { STATUS_TONES, statusTitle } from '../logic/review.ts';

withDefaults(defineProps<{ item: ContextReviewItem; now: number; label?: string }>(), { label: '' });
const slots = defineSlots<{ actions?: () => unknown }>();
</script>

<template>
  <article class="review-item" :data-context="item.name" data-testid="review-item">
    <header class="head">
      <span v-if="label !== ''" class="label">{{ label }}</span>
      <span class="badge" :title="statusTitle(item)"><UiBadge :tone="STATUS_TONES[item.status]">{{ STATUS_WORDS[item.status] }}</UiBadge></span>
    </header>
    <p v-if="item.question" class="question">{{ item.question }}</p>
    <RouterLink :to="links.contextItem(item.name)" class="title" data-testid="review-item-open">{{ item.title }}</RouterLink>
    <p class="facts">
      <code>{{ item.name }}</code>
      <span>·</span>
      <time :datetime="new Date(item.lastModified).toISOString()" :title="`Last modified ${fullTime(item.lastModified)}`">changed {{ relativeTime(item.lastModified, now) }}</time>
    </p>
    <p v-if="item.excerpt" class="excerpt">{{ item.excerpt }}</p>
    <div v-if="slots.actions" class="actions"><slot name="actions" /></div>
  </article>
</template>

<style scoped>
.review-item { display: grid; align-content: start; gap: var(--space-1); min-width: 0; padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); }
.head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-height: 22px; }
.label { color: var(--text-faint); font-size: var(--text-xs); font-weight: var(--weight-medium); text-transform: uppercase; letter-spacing: 0.04em; }
.badge { display: inline-flex; margin-left: auto; }
.question { margin: 0; color: var(--accent); font-size: var(--text-xs); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.title { color: var(--text); font-size: var(--text-sm); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.title:hover { color: var(--accent); }
.facts { display: flex; flex-wrap: wrap; gap: var(--space-1); margin: 0; color: var(--text-faint); font-size: var(--text-xs); }
.facts code { overflow-wrap: anywhere; }
.excerpt { margin: var(--space-1) 0 0; color: var(--text-dim); font-size: var(--text-sm); white-space: pre-line; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
.actions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-top: var(--space-2); }
</style>
