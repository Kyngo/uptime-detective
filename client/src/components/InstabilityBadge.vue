<script setup lang="ts">
import { ref, watch } from 'vue';

const props = defineProps<{ until: number | null }>();
const visible = ref(false);

watch(() => props.until, (until, _previous, onCleanup) => {
  const remaining = (until ?? 0) - Date.now();
  visible.value = remaining > 0;
  if (visible.value) {
    const timer = setTimeout(() => { visible.value = false; }, remaining);
    onCleanup(() => clearTimeout(timer));
  }
}, { immediate: true });
</script>

<template>
  <span v-if="visible" class="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200"
    title="At least 3 confirmed outages in the past 24 hours">Unstable</span>
</template>
