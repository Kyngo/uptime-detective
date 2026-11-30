import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { getDb } from '../db/connection.js';

const DEFAULT_RAW_DAYS = 90;
const AGGREGATE_DAYS = 365;
const BATCH_SIZE = 10_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

type DailyCheckTotal = { day: string; total: number; successful: number };

function firstDay(days: number, now = Date.now()): string {
  return new Date(now - (days - 1) * DAY).toISOString().slice(0, 10);
}

export function getDailyCheckTotals(monitorId: number, days: number): DailyCheckTotal[] {
  const start = firstDay(days);
  return getDb().prepare(`
    SELECT day, SUM(total) AS total, SUM(successful) AS successful FROM (
      SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS total,
        SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END) AS successful
      FROM checks
      WHERE monitor_id = ? AND created_at >= ?
      GROUP BY day
      UNION ALL
      SELECT day, total, successful FROM check_daily_totals WHERE monitor_id = ? AND day >= ?
    ) GROUP BY day ORDER BY day
  `).all(monitorId, start, monitorId, start) as DailyCheckTotal[];
}

export function pruneCheckHistory(rawDays: number, now = Date.now()): number {
  const db = getDb();
  const cutoff = firstDay(rawDays, now);
  const archiveCutoff = firstDay(AGGREGATE_DAYS, now);
  // Both statements select the same batch inside the write transaction.
  const batch = 'SELECT id FROM checks WHERE created_at < ? ORDER BY created_at, id LIMIT ?';
  return db.transaction(() => {
    db.prepare(`
      INSERT INTO check_daily_totals (monitor_id, day, total, successful)
      SELECT monitor_id, substr(created_at, 1, 10), COUNT(*),
        SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END)
      FROM checks WHERE id IN (${batch}) AND created_at >= ?
      GROUP BY monitor_id, substr(created_at, 1, 10)
      ON CONFLICT(monitor_id, day) DO UPDATE
        SET total = total + excluded.total, successful = successful + excluded.successful
    `).run(cutoff, BATCH_SIZE, archiveCutoff);
    const { changes } = db.prepare(`DELETE FROM checks WHERE id IN (${batch})`).run(cutoff, BATCH_SIZE);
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
