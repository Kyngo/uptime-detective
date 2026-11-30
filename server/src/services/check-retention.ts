import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { getDb } from '../db/connection.js';

const DEFAULT_RAW_DAYS = 90;
const AGGREGATE_DAYS = 365;
const BATCH_SIZE = 10_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

export type DailyCheckTotal = { day: string; total: number; successful: number };

function firstDay(days: number, now = Date.now()): string {
  return new Date(now - (days - 1) * DAY).toISOString().slice(0, 10);
}

export function getDailyCheckTotals(monitorId: number, days: number): DailyCheckTotal[] {
  return getDailyCheckTotalsForMonitors([monitorId], days).get(monitorId) ?? [];
}

export function getDailyCheckTotalsForMonitors(
  monitorIds: number[],
  days: number,
  now = Date.now(),
): Map<number, DailyCheckTotal[]> {
  const byMonitor = new Map<number, DailyCheckTotal[]>();
  if (monitorIds.length === 0) return byMonitor;

  const rows = getDb().prepare(`
    SELECT monitor_id, day, total, successful
    FROM check_daily_totals
    WHERE monitor_id IN (SELECT value FROM json_each(?)) AND day >= ?
    ORDER BY monitor_id, day
  `).all(JSON.stringify(monitorIds), firstDay(days, now)) as (DailyCheckTotal & { monitor_id: number })[];

  for (const { monitor_id, ...total } of rows) {
    const totals = byMonitor.get(monitor_id);
    if (totals) totals.push(total);
    else byMonitor.set(monitor_id, [total]);
  }
  return byMonitor;
}

export function pruneCheckHistory(rawDays: number, now = Date.now()): number {
  const db = getDb();
  const cutoff = firstDay(rawDays, now);
  const archiveCutoff = firstDay(AGGREGATE_DAYS, now);
  // Raw checks already contributed to the daily totals when they were inserted.
  return db.transaction(() => {
    const { changes } = db.prepare(`
      DELETE FROM checks WHERE id IN (
        SELECT id FROM checks WHERE created_at < ? ORDER BY created_at, id LIMIT ?
      )
    `).run(cutoff, BATCH_SIZE);
    db.prepare('DELETE FROM check_daily_totals WHERE day < ?').run(archiveCutoff);
    return changes;
  }).immediate();
}

export function startCheckRetention(): () => void {
  const configured = Number(process.env.CHECK_RETENTION_DAYS || DEFAULT_RAW_DAYS);
  const rawDays = Number.isInteger(configured) && configured >= 2 && configured <= AGGREGATE_DAYS
    ? configured : DEFAULT_RAW_DAYS;
  let stopped = false;
  let cleaning = false;

  async function clean() {
    if (cleaning) return;
    cleaning = true;
    try {
      while (!stopped && pruneCheckHistory(rawDays) === BATCH_SIZE) await yieldToEventLoop();
    } catch (err) {
      console.error('[db] Could not prune check history:', err);
    } finally {
      cleaning = false;
    }
  }

  const timer = setInterval(() => void clean(), HOUR);
  timer.unref();
  setImmediate(() => void clean());
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
