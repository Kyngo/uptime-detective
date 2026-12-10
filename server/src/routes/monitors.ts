import { Router } from 'express';
import type { Monitor } from '@uptime-detective/shared';
import { getDb } from '../db/connection.js';
import { parseTimestamp, sqliteTimestamp } from '../services/timestamps.js';
import { getDailyCheckTotals } from '../services/check-retention.js';
import { authMiddleware, requireAdmin } from '../middleware/auth.js';
import {
  createMonitor,
  deleteMonitor,
  getMonitorWithStatus,
  listMonitorsWithStatus,
  rotateHeartbeatToken,
  setMonitorActive,
  updateMonitor,
  validateCreateMonitorInput,
  validateUpdateMonitorInput,
} from '../services/monitor-service.js';

export const monitorsRouter = Router();

// All monitor routes require authentication
monitorsRouter.use('/monitors', authMiddleware);

function redactMonitor<T extends Monitor>(monitor: T): T {
  return { ...monitor, config: {}, heartbeat_token: null };
}

monitorsRouter.post('/monitors/:id/heartbeat-token', requireAdmin, (req, res) => {
  const token = rotateHeartbeatToken(Number(req.params.id));
  if (!token) {
    res.status(404).json({ error: 'Heartbeat monitor not found' });
    return;
  }
  res.set('Cache-Control', 'no-store').json({ heartbeat_token: token });
});

// GET /api/v1/monitors
monitorsRouter.get('/monitors', (req, res) => {
  const { group_id, tag, active } = req.query;

  const monitors = listMonitorsWithStatus({
    group_id: group_id ? Number(group_id) : undefined,
    tag: typeof tag === 'string' ? tag : undefined,
    active: active !== undefined ? active === 'true' : undefined,
  });

  res.json(req.user!.role === 'admin' ? monitors : monitors.map(redactMonitor));
});

// GET /api/v1/monitors/:id
monitorsRouter.get('/monitors/:id', (req, res) => {
  const monitor = getMonitorWithStatus(Number(req.params.id));
  if (!monitor) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }
  res.json(req.user!.role === 'admin' ? monitor : redactMonitor(monitor));
});

// POST /api/v1/monitors
monitorsRouter.post('/monitors', requireAdmin, (req, res) => {
  const validationError = validateCreateMonitorInput(req.body || {});
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }

  const monitor = createMonitor(req.body);
  res.status(201).json(monitor);
});

// PUT /api/v1/monitors/:id
monitorsRouter.put('/monitors/:id', requireAdmin, (req, res) => {
  const validationError = validateUpdateMonitorInput(req.body);
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }
  const monitor = updateMonitor(Number(req.params.id), req.body);
  if (!monitor) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }
  res.json(monitor);
});

// DELETE /api/v1/monitors/:id
monitorsRouter.delete('/monitors/:id', requireAdmin, (req, res) => {
  const deleted = deleteMonitor(Number(req.params.id));
  if (!deleted) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }
  res.json({ message: 'Monitor deleted' });
});

// POST /api/v1/monitors/:id/pause
monitorsRouter.post('/monitors/:id/pause', requireAdmin, (req, res) => {
  const monitor = setMonitorActive(Number(req.params.id), false);
  if (!monitor) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }
  res.json(monitor);
});

// POST /api/v1/monitors/:id/resume
monitorsRouter.post('/monitors/:id/resume', requireAdmin, (req, res) => {
  const monitor = setMonitorActive(Number(req.params.id), true);
  if (!monitor) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }
  res.json(monitor);
});

// GET /api/v1/monitors/:id/checks — check history
monitorsRouter.get('/monitors/:id/checks', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const { from, to, limit, offset } = req.query;

  // Verify monitor exists
  const exists = db.prepare('SELECT id FROM monitors WHERE id = ?').get(id);
  if (!exists) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }

  const filters = ['monitor_id = ?'];
  const params: (number | string)[] = [id];
  for (const [key, value, comparison] of [['from', from, '>='], ['to', to, '<=']] as const) {
    if (value === undefined) continue;
    const time = typeof value === 'string' ? parseTimestamp(value) : NaN;
    if (!Number.isFinite(time)) {
      res.status(400).json({ error: `${key} must be a valid timestamp` });
      return;
    }
    filters.push(`created_at ${comparison} ?`);
    const wholeSecond = key === 'from' ? Math.ceil(time / 1000) * 1000 : time;
    params.push(sqliteTimestamp(wholeSecond));
  }

  const lim = limit === undefined ? 100 : Number(limit);
  const off = offset === undefined ? 0 : Number(offset);
  if (!Number.isSafeInteger(lim) || lim < 1 || lim > 1000 || !Number.isSafeInteger(off) || off < 0) {
    res.status(400).json({ error: 'limit must be 1–1000 and offset must be a nonnegative integer' });
    return;
  }

  const where = filters.join(' AND ');
  const checks = db.prepare(`
    SELECT * FROM checks WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
  `).all(...params, lim, off) as Array<{ created_at: string }>;
  const { total } = db.prepare(`SELECT COUNT(*) as total FROM checks WHERE ${where}`)
    .get(...params) as { total: number };

  res.json({
    checks: checks.map(check => ({ ...check, created_at: new Date(parseTimestamp(check.created_at)).toISOString() })),
    total, limit: lim, offset: off,
  });
});

// GET /api/v1/monitors/:id/uptime — uptime calculation
monitorsRouter.get('/monitors/:id/uptime', (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const days = req.query.days === undefined ? 30 : Number(req.query.days);
  if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
    res.status(400).json({ error: 'days must be an integer between 1 and 365' });
    return;
  }

  const exists = db.prepare('SELECT id FROM monitors WHERE id = ?').get(id);
  if (!exists) {
    res.status(404).json({ error: 'Monitor not found' });
    return;
  }

  const totals = getDailyCheckTotals(id, days);
  const totalChecks = totals.reduce((sum, day) => sum + day.total, 0);
  const successfulChecks = totals.reduce((sum, day) => sum + day.successful, 0);
  const uptime = totalChecks ? Math.round(successfulChecks / totalChecks * 10000) / 100 : null;

  res.json({
    monitor_id: id,
    period_days: days,
    uptime_percentage: uptime,
    total_checks: totalChecks,
    successful_checks: successfulChecks,
  });
});
