<script setup lang="ts">
import { computed } from 'vue';
import type { MonitorWithStatus } from '@uptime-detective/shared';

const props = defineProps<{
  monitor: MonitorWithStatus;
  status: string;
  statusColor: string;
  group: string;
  type: string;
}>();

const latency = computed(() => props.monitor.avg_response_time == null ? '—' : `${props.monitor.avg_response_time} ms`);
const uptime = computed(() => props.monitor.uptime_24h == null ? '—' : `${props.monitor.uptime_24h}%`);
</script>

<template>
  <tr class="text-sm hover:bg-teal-50/60 focus-within:bg-teal-50/60 dark:hover:bg-slate-700/60 dark:focus-within:bg-slate-700/60 [&>td]:border-t [&>td]:border-slate-100 dark:[&>td]:border-slate-700">
    <td class="px-3 py-2.5 sm:px-4">
      <router-link
        :to="`/monitors/${monitor.id}`"
        class="block rounded-sm font-semibold [overflow-wrap:anywhere] hover:text-teal-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 dark:hover:text-teal-300"
      >
        {{ monitor.name }}
      </router-link>
      <p class="mt-0.5 truncate font-mono text-xs text-slate-600 dark:text-slate-300" :title="monitor.target">
        {{ type }}<template v-if="monitor.target"> · {{ monitor.target }}</template>
      </p>
      <div v-if="monitor.tags?.length" class="mt-1 flex flex-wrap gap-1">
        <span v-for="tag in monitor.tags" :key="tag" class="max-w-full rounded bg-slate-100 px-1.5 text-xs text-slate-700 [overflow-wrap:anywhere] dark:bg-slate-700 dark:text-slate-200">
          {{ tag }}
        </span>
      </div>
      <p class="mt-0.5 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300 md:hidden">
        {{ group }}<template v-if="monitor.avg_response_time != null"> · {{ latency }} avg</template>
      </p>
    </td>
    <td class="px-1 py-2.5 sm:px-2">
      <span class="inline-flex items-center gap-1.5 text-xs font-semibold sm:text-sm" :class="statusColor">
        <span aria-hidden="true" class="h-1.5 w-1.5 shrink-0 rounded-full bg-current"></span>
        {{ status }}
      </span>
    </td>
    <td class="hidden px-2 py-2.5 text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300 md:table-cell">{{ group }}</td>
    <td class="hidden px-2 py-2.5 text-right font-mono text-xs tabular-nums md:table-cell">
      <span v-if="monitor.avg_response_time == null" aria-label="No response time data">—</span>
      <template v-else>{{ latency }}</template>
    </td>
    <td class="px-2 py-2.5 text-right font-mono text-xs tabular-nums sm:px-4">
      <span v-if="monitor.uptime_24h == null" aria-label="No uptime data">—</span>
      <template v-else>{{ uptime }}</template>
    </td>
  </tr>
</template>
