import { getDb } from '../db/connection.js';
import { parseTimestamp, sqliteTimestamp } from './timestamps.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const INCIDENT_THRESHOLD = 3;

/** The monitor stays unstable until fewer than three confirmed outages remain in the window. */
export function getUnstableUntil(monitorId: number, now = Date.now()): number | null {
  const cutoff = sqliteTimestamp(now - WINDOW_MS);
  const incident = getDb().prepare(`
    SELECT started_at FROM incidents
    WHERE monitor_id = ? AND started_at > ?
    ORDER BY started_at DESC LIMIT 1 OFFSET ?
  `).get(monitorId, cutoff, INCIDENT_THRESHOLD - 1) as { started_at: string } | undefined;

  return incident ? parseTimestamp(incident.started_at) + WINDOW_MS : null;
}
