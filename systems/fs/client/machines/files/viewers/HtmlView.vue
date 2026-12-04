<script setup lang="ts">
/**
 * An HTML file drawn in a sandboxed frame with no scripts, forms or popups (`sandbox=""`), and no way to reach the
 * page around it. Links to its own pictures and styles don't load (they are on the machine, not a web address).
 */
defineProps<{ text: string; title: string }>();
</script>

<template>
  <iframe class="frame" sandbox="" referrerpolicy="no-referrer" :title="title" :srcdoc="text" />
  <p class="note">Shown without its scripts. Its own pictures and styles from the machine don't load here.</p>
</template>

<style scoped>
.frame { display: block; width: 100%; height: 70vh; border: 1px solid var(--border); border-radius: var(--radius); background: #fff; }
.note { margin: var(--space-2) 0 0; color: var(--text-dim); font-size: var(--text-xs); }
</style>
