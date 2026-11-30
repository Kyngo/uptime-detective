import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { getDailyCheckTotalsForMonitors, type DailyCheckTotal } from '../services/check-retention.js';
import { getDb } from '../db/connection.js';
import type { Monitor, MonitorStatus } from '@uptime-detective/shared';
import { normalizeMonitorStatus } from '../services/checker/thresholds.js';

export const publicStatusRouter = Router();

const JWT_SECRET = () => process.env.JWT_SECRET || 'dev-secret-change-me';
const HISTORY_DAYS = 90;
const DAY_MS = 86_400_000;

type StatusMonitor = Pick<Monitor, 'id' | 'name' | 'type' | 'status'>;
type StatusGroup = { id: number; name: string; description: string | null };
type StatusSection = { monitors: StatusMonitor[] } &
  ({ type: 'group'; group: StatusGroup } | { type: 'monitor' });

/**
 * Attempt to authenticate the request optionally.
 * Returns true if a valid token is present, false otherwise.
 * Does NOT reject unauthenticated requests — this is best-effort.
 */
function isAuthenticated(req: any): boolean {
  const authHeader = req.headers.authorization;
  if (!authHeader) return false;

  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;

  // Try JWT
  try {
    jwt.verify(token, JWT_SECRET());
    return true;
  } catch {
    // Not a valid JWT — try API token
  }

  // Try API token lookup
  const db = getDb();
  const user = db.prepare('SELECT id FROM users WHERE api_token = ?').get(token);
  return !!user;
}

/**
 * GET /api/v1/status/:slug
 * Public endpoint with optional auth.
 * - Public pages (is_public=1) are served to everyone.
 * - Private pages (is_public=0) are served only to authenticated users.
 */
publicStatusRouter.get('/status/:slug', (req, res) => {
  const db = getDb();
  const { slug } = req.params;

  const page = db.prepare('SELECT * FROM status_pages WHERE slug = ?').get(slug) as any;
  if (!page) { res.status(404).json({ error: 'Status page not found' }); return; }

  // If the page is private, require authentication
  if (!page.is_public && !isAuthenticated(req)) {
    res.status(404).json({ error: 'Status page not found' });
    return;
  }

  // Get items with their associated data
  const items = db.prepare('SELECT * FROM status_page_items WHERE status_page_id = ? ORDER BY sort_order ASC').all(page.id) as any[];

  const sections: StatusSection[] = [];

  for (const item of items) {
    if (item.group_id) {
      // Group item — get group + all monitors in it
      const group = db.prepare('SELECT id, name, description FROM groups WHERE id = ?').get(item.group_id) as StatusGroup | undefined;
      if (!group) continue;

      const monitors = db.prepare(
        'SELECT id, name, type, status FROM monitors WHERE group_id = ? AND active = 1 ORDER BY name ASC'
      ).all(item.group_id) as StatusMonitor[];

      sections.push({ type: 'group', group, monitors });
    } else if (item.monitor_id) {
      // Individual monitor item
      const monitor = db.prepare(
        'SELECT id, name, type, status FROM monitors WHERE id = ? AND active = 1'
      ).get(item.monitor_id) as StatusMonitor | undefined;
      if (!monitor) continue;

      sections.push({ type: 'monitor', monitors: [monitor] });
    }
  }

  const now = Date.now();
  const monitors = new Map(sections.flatMap(section => section.monitors.map(monitor => [monitor.id, monitor] as const)));
  const totals = getDailyCheckTotalsForMonitors([...monitors.keys()], HISTORY_DAYS, now);
  const dates = Array.from({ length: HISTORY_DAYS }, (_, index) =>
    new Date(now - (HISTORY_DAYS - 1 - index) * DAY_MS).toISOString().slice(0, 10)
  );
  const enriched = new Map([...monitors.values()].map(monitor =>
    [monitor.id, enrichMonitor(db, monitor, totals.get(monitor.id) ?? [], dates)] as const
  ));
  const enrichedSections = sections.map(section => ({
    ...section,
    monitors: section.monitors.map(monitor => enriched.get(monitor.id)!),
  }));

  res.json({
    title: page.title,
    slug: page.slug,
    description: page.description,
    logo_url: page.logo_url,
    custom_css: page.custom_css,
    show_powered_by: Boolean(page.show_powered_by),
    overall_status: calculateOverallStatus([...enriched.values()]),
    sections: enrichedSections,
    generated_at: new Date(now).toISOString(),
  });
});

function enrichMonitor(db: ReturnType<typeof getDb>, monitor: StatusMonitor, totals: DailyCheckTotal[], dates: string[]) {
  // Reported status is the confirmed status persisted on the monitor: it only
  // flips after the configured failure/recovery threshold is reached.
  const currentStatus: MonitorStatus = normalizeMonitorStatus(monitor.status);

  const samples = totals.reduce((sum, day) => sum + day.total, 0);
  const successful = totals.reduce((sum, day) => sum + day.successful, 0);
  const uptime90d = samples ? Math.round(successful / samples * 10000) / 100 : null;
  const byDay = new Map(totals.map(day => [day.day, day]));
  const dailyBars = dates.map(date => {
    const day = byDay.get(date);
    return {
      date,
      uptime_pct: day ? Math.round(day.successful / day.total * 10000) / 100 : null,
      total_checks: day?.total ?? 0,
    };
  });

  // Recent incidents (last 30 days, resolved)
  const incidents = db.prepare(`
    SELECT started_at, resolved_at, duration_seconds, cause
    FROM incidents WHERE monitor_id = ? AND started_at >= datetime('now', '-30 days')
    ORDER BY started_at DESC LIMIT 10
  `).all(monitor.id);

  return {
    id: monitor.id,
    name: monitor.name,
    type: monitor.type,
    current_status: currentStatus,
    uptime_90d: uptime90d,
    daily_bars: dailyBars,
    incidents,
  };
}

function calculateOverallStatus(monitors: { current_status: MonitorStatus }[]): string {
  if (monitors.length === 0) return 'no_data';

  const statuses = monitors.map((m) => m.current_status);
  if (statuses.some((s) => s === 'down')) {
    const downCount = statuses.filter((s) => s === 'down').length;
    if (downCount === statuses.length) return 'major_outage';
    return 'partial_outage';
  }
  if (statuses.some((s) => s === 'degraded')) return 'degraded_performance';
  if (statuses.some((s) => s === 'maintenance')) return 'maintenance';
  return statuses.every(status => status === 'up') ? 'operational' : 'no_data';
}
