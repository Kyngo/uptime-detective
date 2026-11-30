<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { useRoute } from 'vue-router';

defineProps<{ isDark: boolean }>();
const emit = defineEmits<{
  logout: [];
  'toggle-theme': [];
}>();

const route = useRoute();
const mobileOpen = ref(false);
const menuButton = ref<HTMLButtonElement | null>(null);
const sidebar = ref<HTMLElement | null>(null);

const sections = [
  {
    label: 'Monitoring',
    items: [
      { path: '/', label: 'Monitors', icon: '▦' },
      { path: '/monitors/new', label: 'Add monitor', icon: '+' },
      { path: '/groups', label: 'Groups', icon: '▤' },
      { path: '/maintenance', label: 'Maintenance', icon: '◷' },
    ],
  },
  {
    label: 'Communication',
    items: [
      { path: '/status-pages', label: 'Status pages', icon: '◉' },
      { path: '/notifications', label: 'Notifications', icon: '◇' },
      { path: '/telegram', label: 'Telegram bot', icon: '↗' },
    ],
  },
  {
    label: 'Instance',
    items: [{ path: '/settings', label: 'Settings', icon: '⚙' }],
  },
];

function isCurrent(path: string): boolean {
  return route.path === path || (
    path === '/' && (route.name === 'monitor-detail' || route.name === 'monitor-edit')
  );
}

async function openMenu() {
  mobileOpen.value = true;
  await nextTick();
  sidebar.value?.querySelector<HTMLElement>('nav a[aria-current]')?.focus();
}

function closeMenu() {
  if (!mobileOpen.value) return;
  mobileOpen.value = false;
  menuButton.value?.focus();
}
</script>

<template>
  <div v-if="mobileOpen" class="fixed inset-0 z-40 bg-black/50 lg:hidden" @click="closeMenu"></div>

  <div class="fixed inset-x-0 top-0 z-30 flex h-14 items-center gap-3 border-b border-slate-200 bg-white px-4 dark:border-slate-700 dark:bg-slate-800 lg:hidden">
    <button
      ref="menuButton"
      type="button"
      aria-label="Open navigation"
      aria-controls="app-sidebar"
      :aria-expanded="mobileOpen"
      class="-ml-1 px-2 py-1 text-xl text-slate-700 dark:text-slate-200"
      @click="openMenu"
    >
      <span aria-hidden="true">☰</span>
    </button>
    <router-link to="/" class="flex items-center gap-2 font-bold tracking-tight text-slate-900 dark:text-white">
      <span aria-hidden="true" class="brand-mark h-7 w-7"></span>
      Uptime Detective
    </router-link>
  </div>

  <aside
    id="app-sidebar"
    ref="sidebar"
    :class="[
      'fixed inset-y-0 left-0 z-50 flex w-56 shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-200 dark:border-slate-700 dark:bg-slate-800 lg:static lg:w-52',
      mobileOpen ? 'visible translate-x-0' : 'invisible -translate-x-full lg:visible lg:translate-x-0',
    ]"
    @keydown.esc="closeMenu"
  >
    <div class="flex items-center justify-between gap-2 px-5 py-6">
      <router-link to="/" class="flex items-center gap-2.5 font-bold leading-tight tracking-tight text-slate-900 dark:text-white" @click="closeMenu">
        <span aria-hidden="true" class="brand-mark h-9 w-9"></span>
        <span>Uptime<br />Detective</span>
      </router-link>
      <button type="button" aria-label="Close navigation" class="rounded-md px-2 py-1 text-xl leading-none text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700 lg:hidden" @click="closeMenu">
        <span aria-hidden="true">×</span>
      </button>
    </div>

    <nav aria-label="Main navigation" class="flex-1 space-y-5 overflow-y-auto px-3 pb-4 pt-2">
      <div v-for="section in sections" :key="section.label">
        <p class="mb-1.5 px-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300">{{ section.label }}</p>
        <ul class="space-y-0.5">
          <li v-for="item in section.items" :key="item.path">
            <router-link
              :to="item.path"
              :aria-current="route.path === item.path ? 'page' : isCurrent(item.path) ? 'location' : undefined"
              class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm"
              :class="isCurrent(item.path)
                ? 'bg-teal-50 font-semibold text-teal-900 dark:bg-teal-900/60 dark:text-teal-100'
                : 'font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700'"
              @click="closeMenu"
            >
              <span aria-hidden="true" class="w-4 shrink-0 text-center">{{ item.icon }}</span>
              {{ item.label }}
            </router-link>
          </li>
        </ul>
      </div>
    </nav>

    <div class="space-y-1 border-t border-slate-200 p-3 dark:border-slate-700">
      <button type="button" class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700" @click="emit('toggle-theme')">
        <span aria-hidden="true" class="w-4 text-center">{{ isDark ? '☀' : '☾' }}</span>
        {{ isDark ? 'Light mode' : 'Dark mode' }}
      </button>
      <button type="button" class="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/40" @click="emit('logout')">
        <span aria-hidden="true" class="w-4 text-center">→</span>
        Log out
      </button>
    </div>
  </aside>
</template>

<style scoped>
.brand-mark {
  @apply relative inline-block shrink-0 rounded-lg bg-teal-800 text-white dark:bg-teal-300 dark:text-teal-950;
}

.brand-mark::before {
  content: '';
  position: absolute;
  inset: 28% auto auto 28%;
  width: 37%;
  height: 37%;
  border: 2px solid currentColor;
  border-radius: 50%;
}

.brand-mark::after {
  content: '';
  position: absolute;
  top: 61%;
  left: 58%;
  width: 24%;
  height: 2px;
  border-radius: 2px;
  background: currentColor;
  transform: rotate(45deg);
  transform-origin: left center;
}
</style>
