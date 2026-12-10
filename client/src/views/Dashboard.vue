<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { Group, MonitorStatus, MonitorWithStatus, ServerToClientEvents } from '@uptime-detective/shared';
import DashboardMonitorRow from '../components/DashboardMonitorRow.vue';
import { useApi } from '../composables/useApi.js';
import { useSocket } from '../composables/useSocket.js';

type DisplayStatus = MonitorStatus | 'paused';

const statusLabels = {
  up: 'Up',
  down: 'Down',
  degraded: 'Degraded',
  maintenance: 'Maintenance',
  paused: 'Paused',
  pending: 'Pending',
} satisfies Record<DisplayStatus, string>;
const statusColors: Record<DisplayStatus, string> = {
  up: 'text-emerald-700 dark:text-emerald-400',
  down: 'text-rose-700 dark:text-rose-400',
  degraded: 'text-amber-800 dark:text-amber-300',
  maintenance: 'text-indigo-700 dark:text-indigo-300',
  paused: 'text-slate-600 dark:text-slate-300',
  pending: 'text-slate-600 dark:text-slate-300',
};
const statuses: DisplayStatus[] = ['up', 'down', 'degraded', 'maintenance', 'paused', 'pending'];
const statusOrder: DisplayStatus[] = ['down', 'degraded', 'maintenance', 'pending', 'up', 'paused'];
const ungrouped = { id: null, name: 'Ungrouped' };
const downSection = { id: 'down' as const, name: 'Down monitors' };
type SectionId = number | null | typeof downSection.id;

const typeLabels = {
  http: 'HTTP',
  icmp: 'Ping',
  dns: 'DNS',
  tls: 'TLS',
  tcp: 'TCP',
  heartbeat: 'Heartbeat',
} satisfies Record<MonitorWithStatus['type'], string>;

const api = useApi();
const { getSocket } = useSocket();
const monitors = ref<MonitorWithStatus[]>([]);
const groups = ref<Group[]>([]);
const loading = ref(true);
const error = ref('');
const search = ref('');
const filter = ref<DisplayStatus | 'all'>('all');
const inventoryHeading = ref<HTMLElement | null>(null);
const collapsedGroups = ref(new Set<SectionId>());
const collapsedResults = ref(new Set<SectionId>());
const collapsedSections = computed(() =>
  filter.value !== 'all' || search.value.trim() ? collapsedResults.value : collapsedGroups.value);

watch([search, filter], () => collapsedResults.value.clear());

const groupsById = computed(() => new Map<number | null, Group>(groups.value.map(group => [group.id, group])));
const inventory = computed(() => monitors.value.map(monitor => ({
  monitor,
  status: monitor.active ? monitor.current_status : 'paused' as const,
  group: groupsById.value.get(monitor.group_id) ?? ungrouped,
  type: typeLabels[monitor.type],
})).sort((a, b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status)
  || a.monitor.name.localeCompare(b.monitor.name)));

const counts = computed(() => {
  const result: Record<DisplayStatus, number> = {
    up: 0, down: 0, degraded: 0, maintenance: 0, paused: 0, pending: 0,
  };
  for (const row of inventory.value) result[row.status]++;
  return result;
});

const downMonitors = computed(() => inventory.value.filter(row => row.status === 'down'));
const firstDown = computed(() => downMonitors.value[0]?.monitor);
const outageDescription = computed(() => {
  const monitor = firstDown.value;
  if (!monitor) return '';
  if (downMonitors.value.length > 1) return downMonitors.value.map(row => row.monitor.name).join(', ');

  const check = monitor.last_check;
  if (check?.status === 1) return `${monitor.name} · Latest check passed, awaiting recovery`;
  const code = monitor.type === 'http' && check?.status_code ? `HTTP ${check.status_code}` : '';
  return [monitor.name, code, check?.message].filter(Boolean).join(' · ');
});

const visibleMonitors = computed(() => {
  const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return inventory.value.filter(({ monitor, status, group, type }) => {
    if (filter.value !== 'all' && status !== filter.value) return false;
    const searchable = [monitor.name, monitor.target, group.name, type, monitor.type, ...(monitor.tags ?? [])]
      .join(' ').toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
});

const visibleSections = computed(() => {
  const rowsBySection = new Map<SectionId, typeof visibleMonitors.value>();
  for (const row of visibleMonitors.value) {
    const sectionId = row.status === 'down' ? downSection.id : row.group.id;
    const rows = rowsBySection.get(sectionId);
    if (rows) rows.push(row);
    else rowsBySection.set(sectionId, [row]);
  }

  return [downSection, ...groups.value, ungrouped].flatMap(({ id, name }) => {
    const rows = rowsBySection.get(id);
    return rows ? [{ id, name, rows }] : [];
  });
});

function toggleSection(id: SectionId) {
  const collapsed = collapsedSections.value;
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
}

function showDownMonitors() {
  filter.value = 'down';
  search.value = '';
  inventoryHeading.value?.focus();
}

let requestId = 0;
let requestInProgress = false;
const pendingChecks = new Map<number, Parameters<ServerToClientEvents['monitor:status']>[0]>();

async function fetchMonitors() {
  const id = ++requestId;
  requestInProgress = true;
  pendingChecks.clear();
  try {
    const [monitorsData, groupsData] = await Promise.all([
      api.get<MonitorWithStatus[]>('/api/v1/monitors'),
      api.get<Group[]>('/api/v1/groups'),
    ]);
    if (id !== requestId) return;
    for (const monitor of monitorsData) {
      const update = pendingChecks.get(monitor.id);
      if (update) {
        monitor.current_status = update.status;
        monitor.unstable_until = update.unstable_until;
        monitor.last_check = update.check;
      }
    }
    monitors.value = monitorsData;
    groups.value = groupsData;
    error.value = '';
  } catch (err) {
    if (id === requestId) error.value = err instanceof Error ? err.message : 'Could not load monitors.';
  } finally {
    if (id === requestId) {
      loading.value = false;
      requestInProgress = false;
      pendingChecks.clear();
    }
  }
}

function retry() {
  loading.value = true;
  error.value = '';
  void fetchMonitors();
}

const onStatus: ServerToClientEvents['monitor:status'] = (data) => {
  if (requestInProgress) pendingChecks.set(data.monitor_id, data);
  const monitor = monitors.value.find(item => item.id === data.monitor_id);
  if (monitor) {
    monitor.current_status = data.status;
    monitor.unstable_until = data.unstable_until;
    monitor.last_check = data.check;
  }
};

let socket: ReturnType<typeof getSocket>;
onMounted(() => {
  socket = getSocket();
  socket.on('monitor:status', onStatus);
  socket.on('monitor:created', fetchMonitors);
  socket.on('monitor:updated', fetchMonitors);
  socket.on('monitor:deleted', fetchMonitors);
  socket.io.on('reconnect', fetchMonitors);
  void fetchMonitors();
});

onUnmounted(() => {
  requestId++;
  socket?.off('monitor:status', onStatus);
  socket?.off('monitor:created', fetchMonitors);
  socket?.off('monitor:updated', fetchMonitors);
  socket?.off('monitor:deleted', fetchMonitors);
  socket?.io.off('reconnect', fetchMonitors);
});
</script>

<template>
  <div class="mx-auto max-w-[1440px] text-slate-900 dark:text-slate-100">
    <header class="mb-5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:mb-6">
      <h1 class="col-start-1 row-start-1 text-3xl font-bold tracking-tight sm:text-4xl">Monitors</h1>
      <p class="col-span-2 row-start-2 text-sm text-slate-600 dark:text-slate-300 sm:col-span-1">Check availability across your services.</p>
      <router-link
        to="/monitors/new"
        class="col-start-2 row-start-1 inline-flex items-center gap-1.5 rounded-lg bg-teal-800 sm:row-span-2 px-3.5 py-2.5 text-sm font-semibold text-white hover:bg-teal-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 dark:bg-teal-300 dark:text-teal-950 dark:hover:bg-teal-200"
      >
        <span aria-hidden="true">+</span> Add monitor
      </router-link>
    </header>

    <div v-if="loading" role="status" class="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
      Loading monitors…
    </div>
    <div v-else-if="error" class="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-100">
      <p role="alert">{{ error }}</p>
      <button type="button" class="mt-2 font-semibold underline underline-offset-2" @click="retry">Try again</button>
    </div>
    <template v-else>
      <section
        v-if="firstDown"
        aria-label="Current outages"
        class="mb-4 flex flex-wrap items-center justify-between sm:mb-5 gap-x-5 gap-y-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm dark:border-rose-900 dark:bg-rose-950/40"
      >
        <p class="flex min-w-0 flex-1 basis-56 flex-wrap items-baseline gap-x-3 gap-y-1">
          <strong class="shrink-0 text-rose-800 dark:text-rose-300">
            {{ downMonitors.length }} {{ downMonitors.length === 1 ? 'monitor' : 'monitors' }} down
          </strong>
          <span class="min-w-0 text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
            {{ outageDescription }}
          </span>
        </p>
        <router-link v-if="downMonitors.length === 1" :to="`/monitors/${firstDown.id}`" class="font-semibold text-teal-800 hover:underline dark:text-teal-300">
          Inspect failure <span aria-hidden="true">→</span>
        </router-link>
        <button v-else type="button" class="font-semibold text-teal-800 hover:underline dark:text-teal-300" @click="showDownMonitors">
          View down monitors <span aria-hidden="true">→</span>
        </button>
      </section>

      <dl aria-label="Monitor counts" class="mb-4 grid grid-cols-3 gap-2 sm:mb-6 xl:grid-cols-7 xl:gap-3">
        <div class="col-span-3 flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800 xl:col-span-1 xl:block xl:px-4">
          <dt class="text-xs font-medium text-slate-600 dark:text-slate-300">Total monitors</dt>
          <dd class="font-mono text-xl font-semibold sm:text-2xl">{{ monitors.length }}</dd>
        </div>
        <div v-for="status in statuses" :key="status" class="rounded-xl border border-slate-200 bg-white px-2.5 py-2.5 dark:border-slate-700 dark:bg-slate-800 sm:px-4">
          <dt class="text-xs font-medium text-slate-600 dark:text-slate-300">{{ statusLabels[status] }}</dt>
          <dd class="mt-0.5 font-mono text-xl font-semibold sm:text-2xl" :class="statusColors[status]">{{ counts[status] }}</dd>
        </div>
      </dl>

      <section aria-labelledby="monitor-inventory" class="rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800">
        <header class="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
          <h2 id="monitor-inventory" ref="inventoryHeading" tabindex="-1" class="rounded-sm text-lg font-semibold tracking-tight">
            Monitor inventory
          </h2>
          <label v-if="monitors.length" class="w-full sm:w-60">
            <span class="sr-only">Search monitors</span>
            <input v-model="search" type="search" placeholder="Search monitors" class="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm placeholder:text-slate-500 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600 dark:border-slate-600 dark:bg-slate-900 dark:placeholder:text-slate-400 dark:focus:border-teal-400 dark:focus:ring-teal-400" />
          </label>
        </header>

        <p v-if="!monitors.length" class="border-t border-slate-100 px-4 py-8 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          No monitors yet.
          <router-link to="/monitors/new" class="font-semibold text-teal-800 hover:underline dark:text-teal-300">Create your first monitor</router-link>
        </p>
        <template v-else>
          <div role="group" aria-label="Filter by status" class="flex flex-wrap gap-1.5 px-4 pb-3">
            <button
              v-for="status in ['all', ...statuses] as const"
              :key="status"
              type="button"
              :aria-pressed="filter === status"
              class="rounded-md border px-2.5 py-1.5 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
              :class="filter === status
                ? 'border-teal-100 bg-teal-50 text-teal-900 dark:border-teal-800 dark:bg-teal-900/60 dark:text-teal-100'
                : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700'"
              @click="filter = status"
            >
              {{ status === 'all' ? 'All' : statusLabels[status] }}
            </button>
          </div>

          <p v-if="!visibleMonitors.length" role="status" class="border-t border-slate-100 px-4 py-8 text-center text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
            No matching monitors.
          </p>
          <table v-else class="w-full table-fixed border-separate border-spacing-0 text-left">
            <caption class="sr-only">Monitor status and 24-hour metrics</caption>
            <thead class="bg-slate-50 text-xs font-medium text-slate-600 dark:bg-slate-900/60 dark:text-slate-300">
              <tr>
                <th scope="col" class="px-3 py-2 font-semibold sm:px-4">Monitor</th>
                <th scope="col" class="w-[5.25rem] px-1 py-2 font-semibold sm:w-28 sm:px-2">Status</th>
                <th scope="col" class="hidden w-28 px-2 py-2 text-right font-semibold md:table-cell">Avg latency</th>
                <th scope="col" class="w-16 px-2 py-2 text-right font-semibold sm:w-28 sm:px-4">24h uptime</th>
              </tr>
            </thead>
            <tbody v-for="section in visibleSections" :key="section.id ?? 'ungrouped'">
              <tr
                class="text-sm"
                :class="section.id === downSection.id
                  ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300'
                  : 'bg-slate-100 dark:bg-slate-900/60'"
              >
                <th
                  v-for="columns in [3, 4]"
                  :key="columns"
                  scope="rowgroup"
                  :colspan="columns"
                  class="break-words border-t border-slate-200 p-0 font-semibold dark:border-slate-700"
                  :class="columns === 3 ? 'md:hidden' : 'hidden md:table-cell'"
                >
                  <span v-if="section.id === downSection.id" class="block px-3 py-2 sm:px-4">{{ section.name }}</span>
                  <button
                    v-else
                    type="button"
                    :aria-expanded="!collapsedSections.has(section.id)"
                    class="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-200/70 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-600 dark:hover:bg-slate-700 sm:px-4"
                    @click="toggleSection(section.id)"
                  >
                    <span
                      aria-hidden="true"
                      class="h-1.5 w-1.5 shrink-0 border-b-2 border-r-2 border-current text-slate-500 dark:text-slate-400"
                      :class="collapsedSections.has(section.id) ? '-rotate-45' : '-translate-y-px rotate-45'"
                    ></span>
                    <span class="min-w-0">{{ section.name }}</span>
                    <span class="ml-auto shrink-0 text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300">
                      {{ section.rows.length }} <span class="sr-only">{{ section.rows.length === 1 ? 'monitor' : 'monitors' }}</span>
                    </span>
                  </button>
                </th>
              </tr>
              <template v-if="!collapsedSections.has(section.id)">
                <DashboardMonitorRow
                  v-for="{ monitor, status, type } in section.rows"
                  :key="monitor.id"
                  :monitor="monitor"
                  :status="statusLabels[status]"
                  :status-color="statusColors[status]"
                  :type="type"
                />
              </template>
            </tbody>
          </table>
        </template>
      </section>
    </template>
  </div>
</template>
