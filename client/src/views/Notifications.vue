<script setup lang="ts">
import { ref, onMounted, computed, nextTick } from 'vue';
import { useApi } from '../composables/useApi.js';
import { useAuthStore } from '../stores/auth.js';

const api = useApi();
const auth = useAuthStore();
type MonitorMuteSetting = { id: number; name: string; target: string; muted: boolean };
const muteDialog = ref<HTMLDialogElement | null>(null);
const muteChannel = ref<{ id: number; name: string } | null>(null);
const muteSettings = ref<MonitorMuteSetting[]>([]);
const muteLoading = ref(false);
const muteSaving = ref(false);
const muteError = ref('');
const showMonitorPicker = ref(false);
const monitorPickerTrigger = ref<HTMLButtonElement | null>(null);
const monitorPicker = ref<HTMLUListElement | null>(null);
const mutedMonitors = computed(() => muteSettings.value.filter(monitor => monitor.muted));
const availableMonitors = computed(() => muteSettings.value.filter(monitor => !monitor.muted));

async function toggleMonitorPicker() {
  showMonitorPicker.value = !showMonitorPicker.value;
  if (showMonitorPicker.value) {
    await nextTick();
    monitorPicker.value?.querySelector('button')?.focus();
  }
}

function dismissMonitorPicker(event: KeyboardEvent) {
  if (!showMonitorPicker.value || muteSaving.value) return;
  event.preventDefault();
  showMonitorPicker.value = false;
  monitorPickerTrigger.value?.focus();
}

async function openMutes(channel: { id: number; name: string }) {
  muteChannel.value = channel;
  muteSettings.value = [];
  showMonitorPicker.value = false;
  muteError.value = '';
  muteLoading.value = true;
  await nextTick();
  muteDialog.value?.showModal();
  try {
    muteSettings.value = await api.get<MonitorMuteSetting[]>(`/api/v1/notifications/${channel.id}/monitor-mutes`);
  } catch (err) {
    muteError.value = (err as Error).message;
  } finally {
    muteLoading.value = false;
  }
}

async function setMute(monitor: MonitorMuteSetting, muted: boolean) {
  if (!muteChannel.value || muteSaving.value) return;
  muteSaving.value = true;
  muteError.value = '';
  try {
    const result = await api.put<{ muted: boolean }>(
      `/api/v1/notifications/${muteChannel.value.id}/monitor-mutes/${monitor.id}`,
      { muted },
    );
    monitor.muted = result.muted;
    showMonitorPicker.value = false;
  } catch (err) {
    muteError.value = (err as Error).message;
  } finally {
    muteSaving.value = false;
    await nextTick();
    if (showMonitorPicker.value) {
      monitorPicker.value?.querySelector<HTMLButtonElement>(`[data-monitor-id="${monitor.id}"]`)?.focus();
    } else {
      (monitorPickerTrigger.value?.disabled ? muteDialog.value?.querySelector<HTMLButtonElement>('[data-close-mutes]')
        : monitorPickerTrigger.value)?.focus();
    }
  }
}

const channels = ref<any[]>([]);
const loading = ref(true);
const showForm = ref(false);
const editingId = ref<number | null>(null);
const testMsg = ref('');

const form = ref({ name: '', type: 'webhook', config: {} as any, is_default: false });

const configFields = computed(() => {
  switch (form.value.type) {
    case 'webhook': return [{ key: 'url', label: 'Webhook URL', placeholder: 'https://...' }, { key: 'secret', label: 'Secret (optional)', placeholder: 'HMAC secret' }];
    case 'email': return [{ key: 'to', label: 'To Email', placeholder: 'alerts@example.com' }];
    case 'slack': return [{ key: 'webhook_url', label: 'Slack Webhook URL', placeholder: 'https://hooks.slack.com/...' }];
    case 'discord': return [{ key: 'webhook_url', label: 'Discord Webhook URL', placeholder: 'https://discord.com/api/webhooks/...' }];
    case 'telegram': return [{ key: 'chat_id', label: 'Chat ID', placeholder: '-1001234567890' }];
    default: return [];
  }
});

async function fetchChannels() {
  loading.value = true;
  try { channels.value = await api.get('/api/v1/notifications'); } catch {}
  finally { loading.value = false; }
}

function openCreate() {
  editingId.value = null;
  form.value = { name: '', type: 'webhook', config: {}, is_default: false };
  showForm.value = true;
}

function openEdit(ch: any) {
  editingId.value = ch.id;
  // Telegram channels only store the chat ID; the bot token is global.
  const config = { ...ch.config };
  form.value = { name: ch.name, type: ch.type, config, is_default: Boolean(ch.is_default) };
  showForm.value = true;
}

async function submit() {
  try {
    // Keep only the chat ID for Telegram channels — the bot token is configured
    // once in Settings → Telegram Bot.
    const config = Object.fromEntries(Object.entries(form.value.config).filter(([, value]) => value !== ''));
    const payload = { ...form.value, config };
    if (editingId.value) {
      await api.put(`/api/v1/notifications/${editingId.value}`, payload);
    } else {
      await api.post('/api/v1/notifications', payload);
    }
    showForm.value = false;
    await fetchChannels();
  } catch {}
}

async function deleteChannel(id: number) {
  if (!confirm('Delete this notification channel?')) return;
  await api.del(`/api/v1/notifications/${id}`);
  await fetchChannels();
}

async function testChannel(id: number) {
  testMsg.value = '';
  try {
    await api.post(`/api/v1/notifications/${id}/test`, {});
    testMsg.value = `✓ Test sent to channel #${id}`;
  } catch (err: any) { testMsg.value = `✗ ${err.message}`; }
  setTimeout(() => testMsg.value = '', 4000);
}

function typeIcon(type: string): string {
  const map: Record<string, string> = { webhook: '🔗', email: '📧', slack: '💬', discord: '🎮', telegram: '✈️' };
  return map[type] || '📡';
}

onMounted(fetchChannels);
</script>

<template>
  <div>
    <div class="flex items-center justify-between mb-6">
      <h1 class="text-2xl font-bold text-gray-900 dark:text-white">Notifications</h1>
      <button @click="openCreate" class="px-4 py-2 bg-primary-600 text-white rounded-lg hover:bg-primary-700 text-sm font-medium">+ Add Channel</button>
    </div>

    <div v-if="testMsg" class="mb-4 p-3 rounded-lg text-sm" :class="testMsg.startsWith('✓') ? 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400' : 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-400'">{{ testMsg }}</div>

    <!-- Form modal -->
    <div v-if="showForm" class="fixed inset-0 bg-black/50 flex items-center justify-center z-50" @click.self="showForm = false">
      <div class="bg-white dark:bg-gray-800 rounded-xl p-6 w-full max-w-md shadow-xl">
        <h2 class="text-lg font-bold text-gray-900 dark:text-white mb-4">{{ editingId ? 'Edit' : 'Create' }} Channel</h2>
        <form @submit.prevent="submit" class="space-y-4">
          <div>
            <label class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Name</label>
            <input v-model="form.name" required class="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" placeholder="My Slack Alerts" />
          </div>
          <div>
            <label class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Type</label>
            <select v-model="form.type" @change="form.config = {}" class="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white">
              <option value="webhook">Webhook</option>
              <option value="email">Email</option>
              <option value="slack">Slack</option>
              <option value="discord">Discord</option>
              <option value="telegram">Telegram</option>
            </select>
          </div>
          <div v-for="field in configFields" :key="field.key">
            <label class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{{ field.label }}</label>
            <input v-model="form.config[field.key]" class="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white" :placeholder="editingId && ['url', 'webhook_url', 'secret'].includes(field.key) ? 'Leave blank to keep saved value' : field.placeholder" />
          </div>
          <p v-if="form.type === 'telegram'" class="text-xs text-gray-500 dark:text-gray-400">
            The bot token is configured once in
            <router-link to="/telegram" class="text-primary-600 dark:text-primary-400 hover:underline">Telegram Bot</router-link>
            settings. Each Telegram channel only stores a chat ID.
          </p>
          <label class="flex items-center gap-2">
            <input type="checkbox" v-model="form.is_default" class="rounded" />
            <span class="text-sm text-gray-700 dark:text-gray-300">Default channel (notify for all monitors)</span>
          </label>
          <div class="flex justify-end gap-2">
            <button type="button" @click="showForm = false" class="px-4 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg">Cancel</button>
            <button type="submit" class="px-4 py-2 text-sm bg-primary-600 text-white rounded-lg hover:bg-primary-700">{{ editingId ? 'Update' : 'Create' }}</button>
          </div>
        </form>
      </div>
    </div>

    <dialog ref="muteDialog" aria-labelledby="mute-channel-title" @close="muteChannel = null"
      @cancel="(event) => { if (muteLoading || muteSaving) event.preventDefault(); }"
      @keydown.esc="dismissMonitorPicker"
      class="w-[calc(100%-2rem)] max-w-lg rounded-xl bg-white dark:bg-gray-800 dark:text-white p-6 shadow-xl backdrop:bg-black/50">
      <section v-if="muteChannel">
        <h2 id="mute-channel-title" class="text-lg font-bold mb-1">Muted monitors · {{ muteChannel.name }}</h2>
        <p class="text-sm text-gray-500 dark:text-gray-400 mb-4">Mute alerts for individual monitors on this channel until you unmute them.</p>
        <p v-if="muteError" role="alert" class="text-sm text-red-600 dark:text-red-400 mb-3">{{ muteError }}</p>
        <p v-if="muteLoading" class="text-sm text-gray-500">Loading monitors…</p>
        <template v-else>
          <div class="mb-3">
            <button type="button" ref="monitorPickerTrigger" @click="toggleMonitorPicker"
              :disabled="muteSaving || !availableMonitors.length" :aria-expanded="showMonitorPicker"
              aria-controls="mute-monitor-picker"
              class="inline-flex items-center gap-2 rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50">
              Mute a monitor <span aria-hidden="true">▾</span>
            </button>
            <ul v-show="showMonitorPicker" id="mute-monitor-picker" ref="monitorPicker"
              class="mt-2 max-h-48 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-600">
              <li v-for="monitor in availableMonitors" :key="monitor.id">
                <button type="button" :data-monitor-id="monitor.id" :disabled="muteSaving" @click="setMute(monitor, true)"
                  class="w-full px-3 py-2 text-left hover:bg-gray-50 focus-visible:bg-gray-50 dark:hover:bg-gray-700 dark:focus-visible:bg-gray-700 disabled:opacity-50">
                  <span class="block text-sm font-medium break-words">{{ monitor.name }}</span>
                  <span class="block truncate text-xs text-gray-500 dark:text-gray-400" :title="monitor.target">{{ monitor.target }}</span>
                </button>
              </li>
            </ul>
          </div>
          <p v-if="!mutedMonitors.length && !muteError" class="text-sm text-gray-500 dark:text-gray-400">
            {{ availableMonitors.length ? 'No muted monitors.' : 'No monitors configured.' }}
          </p>
          <ul v-else-if="mutedMonitors.length" class="max-h-[40vh] overflow-y-auto divide-y divide-gray-200 dark:divide-gray-700">
            <li v-for="monitor in mutedMonitors" :key="monitor.id" class="flex items-center justify-between gap-3 py-2">
              <div class="min-w-0">
                <p class="text-sm font-medium break-words">{{ monitor.name }}</p>
                <p class="truncate text-xs text-gray-500 dark:text-gray-400" :title="monitor.target">{{ monitor.target }}</p>
              </div>
              <button type="button" @click="setMute(monitor, false)" :disabled="muteSaving"
                :aria-label="`Unmute ${monitor.name}`"
                class="shrink-0 rounded border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-xs disabled:opacity-50">
                Unmute
              </button>
            </li>
          </ul>
        </template>
        <div class="mt-4 flex justify-end">
          <button type="button" data-close-mutes @click="muteDialog?.close()" :disabled="muteLoading || muteSaving"
            class="rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm disabled:opacity-50">Close</button>
        </div>
      </section>
    </dialog>

    <div v-if="loading" class="text-center py-12 text-gray-500">Loading...</div>
    <div v-else-if="channels.length === 0" class="text-center py-12 text-gray-500">
      <p>No notification channels configured.</p>
      <p class="text-sm mt-1">Add a channel to get alerted when monitors go down.</p>
    </div>
    <div v-else class="grid gap-3">
      <div v-for="ch in channels" :key="ch.id" class="bg-white dark:bg-gray-800 rounded-lg p-4 border border-gray-200 dark:border-gray-700 flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3">
          <span class="text-xl">{{ typeIcon(ch.type) }}</span>
          <div>
            <h3 class="font-medium text-gray-900 dark:text-white">{{ ch.name }}</h3>
            <p class="text-sm text-gray-500">{{ ch.type }} {{ ch.is_default ? '· Default' : '' }}</p>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <button v-if="auth.user?.role === 'admin'" @click="openMutes(ch)"
            class="px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded hover:bg-gray-50 dark:hover:bg-gray-700">Muted monitors</button>
          <button @click="testChannel(ch.id)" class="px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded hover:bg-gray-50 dark:hover:bg-gray-700">🧪 Test</button>
          <button @click="openEdit(ch)" class="px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 rounded hover:bg-gray-50 dark:hover:bg-gray-700">Edit</button>
          <button @click="deleteChannel(ch.id)" class="px-3 py-1.5 text-xs border border-red-300 text-red-600 rounded hover:bg-red-50">Delete</button>
        </div>
      </div>
    </div>
  </div>
</template>
