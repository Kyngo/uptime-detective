<script setup lang="ts">
defineProps<{
  bars: { date: string; uptime_pct: number | null; total_checks: number }[];
}>();

function barColor(pct: number | null): string {
  if (pct === null) return 'bg-gray-200 dark:bg-gray-700';
  if (pct >= 99.5) return 'bg-green-500';
  if (pct >= 95) return 'bg-yellow-500';
  if (pct >= 90) return 'bg-orange-500';
  return 'bg-red-500';
}

function barTitle(bar: { date: string; uptime_pct: number | null }): string {
  if (bar.uptime_pct === null) return bar.date + ' · No data';
  return `${bar.date}: ${bar.uptime_pct}% uptime`;
}
</script>

<template>
  <div class="flex items-end gap-px h-8">
    <div
      v-for="bar in bars"
      :key="bar.date"
      :class="['flex-1 min-w-[3px] rounded-sm transition-all hover:opacity-80 cursor-default', barColor(bar.uptime_pct)]"
      :style="{ height: `${Math.max(20, bar.uptime_pct ?? 100)}%` }"
      :title="barTitle(bar)"
    ></div>
  </div>
</template>
