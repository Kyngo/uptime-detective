import type { Monitor } from '@uptime-detective/shared';
import { getDb } from '../db/connection.js';
import { executeCheck } from './checker/index.js';

export const MAX_INTERVAL_SECONDS = Math.floor(2_147_483_647 / 1000);

type MonitorJob = { timer?: ReturnType<typeof setInterval> };
const jobs = new Map<number, MonitorJob>();
const inFlight = new Map<number, Promise<void>>();

function runCheck(id: number, job: MonitorJob, includePaused: boolean): Promise<void> | undefined {
  const isCurrent = () => jobs.get(id) === job;
  if (!isCurrent() || inFlight.has(id)) return;

  const check = Promise.resolve().then(async () => {
    if (!isCurrent()) return;
    const row = getDb().prepare('SELECT * FROM monitors WHERE id = ? AND (active = 1 OR ? = 1)')
      .get(id, Number(includePaused)) as Parameters<typeof readMonitor>[0] | undefined;
    if (row) await executeCheck(readMonitor(row), isCurrent);
  }).finally(() => inFlight.delete(id));
  inFlight.set(id, check);
  return check;
}

function readMonitor(row: Omit<Monitor, 'config' | 'tags' | 'active'> & {
  config: string;
  tags: string;
  active: number;
}): Monitor {
  return { ...row, config: JSON.parse(row.config), tags: JSON.parse(row.tags), active: Boolean(row.active) };
}

export function startMonitorJob(monitor: Monitor): void {
  const { id, active, interval } = monitor;
  stopMonitorJob(id);
  if (!active) return;

  if (!Number.isInteger(interval) || interval < 1 || interval > MAX_INTERVAL_SECONDS) {
    console.error(`[scheduler] Invalid interval for monitor ${id}: ${interval}`);
    return;
  }

  const job: MonitorJob = {};
  job.timer = setInterval(() => {
    runCheck(id, job, false)?.catch(err => {
      console.error(`[scheduler] Error checking monitor ${id}:`, err);
    });
  }, interval * 1000);
  job.timer.unref();
  jobs.set(id, job);
}

export async function restartMonitorJob(monitor: Monitor): Promise<boolean> {
  startMonitorJob(monitor);
  const job = jobs.get(monitor.id) ?? {};
  jobs.set(monitor.id, job);
  try {
    // A previous check may still be finishing after the old job was invalidated.
    await inFlight.get(monitor.id)?.catch(() => {});
    const check = runCheck(monitor.id, job, true);
    if (!check) return false;
    await check;
    return jobs.get(monitor.id) === job;
  } finally {
    if (!job.timer && jobs.get(monitor.id) === job) stopMonitorJob(monitor.id);
  }
}

export function stopMonitorJob(monitorId: number): void {
  const job = jobs.get(monitorId);
  if (job?.timer) clearInterval(job.timer);
  jobs.delete(monitorId);
}

export function updateMonitorJob(monitor: Monitor): void {
  startMonitorJob(monitor);
}

export function startAllMonitors(): void {
  const rows = getDb().prepare('SELECT * FROM monitors WHERE active = 1')
    .all() as Parameters<typeof readMonitor>[0][];
  for (const row of rows) {
    try {
      startMonitorJob(readMonitor(row));
    } catch (err) {
      console.error(`[scheduler] Invalid configuration for monitor ${row.id}:`, err);
    }
  }
}

export function stopAllMonitors(): void {
  for (const id of jobs.keys()) stopMonitorJob(id);
}

export function getRunningJobCount(): number {
  return [...jobs.values()].filter(job => job.timer).length;
}
