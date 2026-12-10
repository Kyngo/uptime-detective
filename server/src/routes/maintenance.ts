import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/connection.js';
import { authMiddleware, requireAdmin } from '../middleware/auth.js';
import { isMaintenanceActive, RECURRENCES, type MaintenanceSchedule } from '../services/maintenance-windows.js';
import { parseTimestamp } from '../services/timestamps.js';

export const maintenanceRouter = Router();
maintenanceRouter.use(authMiddleware);

interface MaintenanceWindow extends MaintenanceSchedule {
  id: number;
  title: string;
  description: string | null;
}

const timestamp = z.string().refine(value => Number.isFinite(parseTimestamp(value)), 'Invalid maintenance timestamp')
  .transform(value => new Date(parseTimestamp(value)).toISOString());
const maintenanceInput = z.object({
  title: z.string().trim().min(1),
  description: z.string().nullable().optional(),
  start_at: timestamp,
  end_at: timestamp,
  recurring: z.enum(RECURRENCES).nullable().optional(),
  timezone: z.string().refine(zone => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, 'Invalid time zone').optional(),
  monitor_ids: z.array(z.number().int().positive()).optional(),
});

function withMonitors(window: MaintenanceWindow) {
  const monitors = getDb().prepare(`
    SELECT m.id, m.name FROM monitors m
    JOIN maintenance_monitors mm ON mm.monitor_id = m.id
    WHERE mm.maintenance_id = ?
  `).all(window.id);
  const start = parseTimestamp(window.start_at);
  const end = parseTimestamp(window.end_at);
  return {
    ...window,
    start_at: Number.isFinite(start) ? new Date(start).toISOString() : window.start_at,
    end_at: Number.isFinite(end) ? new Date(end).toISOString() : window.end_at,
    is_active: isMaintenanceActive(window),
    monitors,
  };
}

function replaceMonitorLinks(windowId: number, monitorIds: number[]): void {
  const db = getDb();
  db.prepare('DELETE FROM maintenance_monitors WHERE maintenance_id = ?').run(windowId);
  const insert = db.prepare('INSERT INTO maintenance_monitors (maintenance_id, monitor_id) VALUES (?, ?)');
  for (const monitorId of new Set(monitorIds)) insert.run(windowId, monitorId);
}

function monitorsExist(ids: number[]): boolean {
  const find = getDb().prepare('SELECT 1 FROM monitors WHERE id = ?');
  return ids.every(id => Boolean(find.get(id)));
}

function findWindow(id: number): MaintenanceWindow | undefined {
  return getDb().prepare('SELECT * FROM maintenance_windows WHERE id = ?').get(id) as MaintenanceWindow | undefined;
}

maintenanceRouter.get('/maintenance', (_req, res) => {
  const windows = getDb().prepare('SELECT * FROM maintenance_windows ORDER BY start_at DESC').all() as MaintenanceWindow[];
  res.json(windows.map(withMonitors));
});

maintenanceRouter.get('/maintenance/:id', (req, res) => {
  const window = findWindow(Number(req.params.id));
  if (!window) { res.status(404).json({ error: 'Maintenance window not found' }); return; }
  res.json(withMonitors(window));
});

maintenanceRouter.post('/maintenance', requireAdmin, (req, res) => {
  const parsed = maintenanceInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message });
    return;
  }
  const { title, description, start_at, end_at, recurring, timezone, monitor_ids = [] } = parsed.data;
  if (end_at <= start_at || !monitorsExist(monitor_ids)) {
    res.status(400).json({ error: 'Choose an end after the start and link only existing monitors' });
    return;
  }

  const db = getDb();
  const id = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO maintenance_windows (title, description, start_at, end_at, recurring, timezone)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(title, description ?? null, start_at, end_at, recurring ?? null, timezone ?? 'UTC');
    const newId = Number(result.lastInsertRowid);
    replaceMonitorLinks(newId, monitor_ids);
    return newId;
  })();
  res.status(201).json(withMonitors(findWindow(id)!));
});

maintenanceRouter.put('/maintenance/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const existing = findWindow(id);
  if (!existing) { res.status(404).json({ error: 'Maintenance window not found' }); return; }

  const parsed = maintenanceInput.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message });
    return;
  }
  const { monitor_ids, ...changes } = parsed.data;
  const window = { ...existing, ...changes };
  if (!(parseTimestamp(window.end_at) > parseTimestamp(window.start_at))
    || (monitor_ids && !monitorsExist(monitor_ids))) {
    res.status(400).json({ error: 'Choose an end after the start and link only existing monitors' });
    return;
  }

  const db = getDb();
  db.transaction(() => {
    db.prepare(`
      UPDATE maintenance_windows
      SET title = ?, description = ?, start_at = ?, end_at = ?, recurring = ?, timezone = ?
      WHERE id = ?
    `).run(window.title, window.description, window.start_at, window.end_at, window.recurring, window.timezone, id);
    if (monitor_ids) replaceMonitorLinks(id, monitor_ids);
  })();
  res.json(withMonitors(window));
});

maintenanceRouter.delete('/maintenance/:id', requireAdmin, (req, res) => {
  const { changes } = getDb().prepare('DELETE FROM maintenance_windows WHERE id = ?').run(Number(req.params.id));
  if (!changes) { res.status(404).json({ error: 'Maintenance window not found' }); return; }
  res.json({ message: 'Maintenance window deleted' });
});
