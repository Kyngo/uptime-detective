import { Router, type RequestHandler } from 'express';
import { getDb } from '../db/connection.js';
import { recordHeartbeat } from '../services/checker/heartbeat.js';
import type { Monitor } from '@uptime-detective/shared';

export const heartbeatRouter = Router();

/**
 * GET /api/v1/heartbeat/:token
 * 
 * Public endpoint (no auth required). External services hit this URL
 * to report they are alive. The token is unique per heartbeat monitor.
 * 
 * Also supports POST for flexibility.
 */
const receiveHeartbeat: RequestHandler<{ token: string }> = (req, res) => {
  const { token } = req.params;
  res.set('Cache-Control', 'no-store');

  const db = getDb();
  const row = db
    .prepare('SELECT * FROM monitors WHERE heartbeat_token = ? AND type = ?')
    .get(token, 'heartbeat') as any;

  if (!row) {
    res.status(404).json({ error: 'Invalid heartbeat token' });
    return;
  }

  const monitor: Monitor = {
    ...row,
    config: typeof row.config === 'string' ? JSON.parse(row.config) : (row.config || {}),
    tags: typeof row.tags === 'string' ? JSON.parse(row.tags) : (row.tags || []),
    active: Boolean(row.active),
  };

  if (monitor.active && req.method !== 'HEAD' && !recordHeartbeat(monitor)) {
    res.set('Retry-After', '1').status(429).json({ error: 'Heartbeat received too recently' });
    return;
  }

  res.json({ ok: true, msg: 'Heartbeat received' });
};

heartbeatRouter.get('/heartbeat/:token', receiveHeartbeat);
heartbeatRouter.post('/heartbeat/:token', receiveHeartbeat);
