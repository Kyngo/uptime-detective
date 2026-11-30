import { getDb } from '../db/connection.js';
import { parseTimestamp } from './timestamps.js';

export const RECURRENCES = ['daily', 'weekly', 'monthly'] as const;
type Recurrence = typeof RECURRENCES[number];

export interface MaintenanceSchedule {
  start_at: string;
  end_at: string;
  recurring: Recurrence | null;
  timezone: string;
}

const DAY = 86_400_000;

function wallTimestamp(timestamp: number, formatter: Intl.DateTimeFormat): number {
  const parts = Object.fromEntries(formatter.formatToParts(timestamp).map(part => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, timestamp % 1000);
}

export function isMaintenanceActive(window: MaintenanceSchedule, now = Date.now()): boolean {
  const start = parseTimestamp(window.start_at);
  const end = parseTimestamp(window.end_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || now < start) return false;
  if (now <= end) return true;
  if (!window.recurring) return false;

  const formatter = new Intl.DateTimeFormat('en', {
    timeZone: window.timezone,
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  });
  const wallStart = wallTimestamp(start, formatter);
  const wallNow = wallTimestamp(now, formatter);
  const elapsed = wallNow - wallStart;
  const wallDuration = wallTimestamp(end, formatter) - wallStart;

  if (window.recurring !== 'monthly') {
    const period = window.recurring === 'daily' ? DAY : 7 * DAY;
    return elapsed % period <= wallDuration;
  }

  const original = new Date(wallStart);
  const current = new Date(wallNow);
  const day = original.getUTCDate();
  const timeOfDay = wallStart % DAY;
  for (let monthsBack = 0; monthsBack <= 2; monthsBack++) {
    const candidate = Date.UTC(current.getUTCFullYear(), current.getUTCMonth() - monthsBack, day) + timeOfDay;
    if (candidate <= wallNow && new Date(candidate).getUTCDate() === day) {
      return wallNow - candidate <= wallDuration;
    }
  }
  return false;
}

export function isInMaintenance(monitorId: number): boolean {
  const windows = getDb().prepare(`
    SELECT mw.start_at, mw.end_at, mw.recurring, mw.timezone FROM maintenance_windows mw
    JOIN maintenance_monitors mm ON mm.maintenance_id = mw.id
    WHERE mm.monitor_id = ?
  `).all(monitorId) as MaintenanceSchedule[];
  const now = Date.now();
  return windows.some(window => isMaintenanceActive(window, now));
}
