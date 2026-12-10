import type { Monitor } from '@uptime-detective/shared';
import { getDb } from '../../db/connection.js';
import { parseTimestamp } from '../timestamps.js';
import { processCheckResult } from './shared.js';

/** Only pushes establish liveness. Scheduled checks record missed deadlines. */
export async function executeHeartbeatCheck(monitor: Monitor): Promise<void> {
  const { last_heartbeat_at } = getDb().prepare('SELECT last_heartbeat_at FROM monitors WHERE id = ?')
    .get(monitor.id) as { last_heartbeat_at: number | null };
  const elapsed = Date.now() - (last_heartbeat_at ?? parseTimestamp(monitor.created_at));
  if (elapsed < monitor.interval * 2000) return;

  processCheckResult(monitor, {
    status: 0,
    response_time: null,
    status_code: null,
    message: last_heartbeat_at === null ? 'No heartbeat received'
      : `Heartbeat missed — last received ${Math.round(elapsed / 1000)}s ago (max: ${monitor.interval * 2}s)`,
  });
}

export function recordHeartbeat(monitor: Monitor): boolean {
  const now = Date.now();
  const updated = getDb().prepare(`
    UPDATE monitors SET last_heartbeat_at = ?
    WHERE id = ? AND heartbeat_token = ? AND active = 1
      AND (last_heartbeat_at IS NULL OR last_heartbeat_at <= ?)
  `).run(now, monitor.id, monitor.heartbeat_token, now - 500);
  if (!updated.changes) return false;

  processCheckResult(monitor, { status: 1, response_time: null, status_code: null, message: 'Heartbeat received' });
  return true;
}
