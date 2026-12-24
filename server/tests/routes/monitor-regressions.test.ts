import { createServer } from 'node:http';
import { once } from 'node:events';
import Database from 'better-sqlite3';
import { io as connectSocket } from 'socket.io-client';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let db: Database.Database;
vi.mock('../../src/db/connection.js', () => ({ getDb: () => db }));

import { createApp } from '../../src/app.js';
import { migrate } from '../../src/db/migrate.js';
import { signToken } from '../../src/middleware/auth.js';
import { setupRouter } from '../../src/routes/setup.js';
import { monitorsRouter } from '../../src/routes/monitors.js';
import { heartbeatRouter } from '../../src/routes/heartbeat.js';
import { groupsRouter } from '../../src/routes/groups.js';
import { notificationsRouter } from '../../src/routes/notifications.js';
import * as notificationHttp from '../../src/services/notifiers/http.js';
import { dispatchNotifications, type NotificationPayload } from '../../src/services/notifiers/dispatcher.js';
import { maintenanceRouter } from '../../src/routes/maintenance.js';
import { publicStatusRouter } from '../../src/routes/public-status.js';
import { setupSocketIO } from '../../src/socket.js';
import { executeHeartbeatCheck } from '../../src/services/checker/heartbeat.js';
import { pruneCheckHistory } from '../../src/services/check-retention.js';
import { getMonitor, createMonitor } from '../../src/services/monitor-service.js';
import { isMaintenanceActive } from '../../src/services/maintenance-windows.js';
import { stopAllMonitors } from '../../src/services/scheduler.js';

function app() {
  const api = createApp();
  api.use('/api/v1/setup', setupRouter);
  api.use('/api/v1', heartbeatRouter, publicStatusRouter, monitorsRouter, groupsRouter, maintenanceRouter, notificationsRouter);
  return api;
}

function admin() {
  db.exec("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES (1, 'admin', 'test')");
  return `Bearer ${signToken({ id: 1, username: 'admin', role: 'admin' })}`;
}

beforeEach(() => {
  db = new Database(':memory:');
  migrate();
  vi.stubEnv('SETUP_TOKEN', 'test-setup-code');
});

afterEach(() => {
  stopAllMonitors();
  db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Monitor and setup regressions', () => {
  it('mutes linked and default destinations independently and restores delivery on unmute', async () => {
    const monitor = createMonitor({ name: 'API', target: 'https://example.com', type: 'http', active: false });
    db.exec(`
      INSERT INTO notifications (name, type, config, is_default) VALUES
        ('Slack A', 'slack', '{"webhook_url":"https://example.com/a"}', 1),
        ('Slack B', 'slack', '{"webhook_url":"https://example.com/b"}', 1);
    `);
    const send = vi.spyOn(notificationHttp, 'postNotification').mockResolvedValue(200);
    const api = request(app());
    const path = '/api/v1/notifications/1/monitor-mutes';
    const setting = `${path}/${monitor.id}`;
    const payload: NotificationPayload = {
      event: 'down', monitor_id: monitor.id, monitor_name: monitor.name, monitor_type: monitor.type,
      target: monitor.target, message: null, response_time: null, status_code: null,
      timestamp: new Date().toISOString(),
    };
    await api.put(setting).set('Authorization', admin()).send({ muted: true }).expect(200);
    const response = await api.get(path).set('Authorization', admin()).expect(200);
    expect(response.body).toEqual([{ id: monitor.id, name: monitor.name, target: monitor.target, muted: true }]);

    await dispatchNotifications(monitor, payload);
    expect(send.mock.calls.map(([url]) => url)).toEqual(['https://example.com/b']);
    send.mockClear();

    await api.post(`/api/v1/monitors/${monitor.id}/notifications/1`).set('Authorization', admin()).expect(200);
    await dispatchNotifications(monitor, payload);
    expect(send).not.toHaveBeenCalled();

    await api.put(setting).set('Authorization', admin()).send({ muted: false }).expect(200);
    await dispatchNotifications(monitor, payload);
    expect(send.mock.calls.map(([url]) => url)).toEqual(['https://example.com/a']);
  });

  it('keeps monitor credentials and notification settings behind admin permissions', async () => {
    db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (2, 'viewer', 'test', 'viewer')");
    const viewer = `Bearer ${signToken({ id: 2, username: 'viewer', role: 'viewer' })}`;
    const api = request(app());
    const monitor = createMonitor({ name: 'Backup', target: 'backup', type: 'heartbeat', active: false });
    const path = `/api/v1/monitors/${monitor.id}`;
    const read = await api.get(path).set('Authorization', viewer).expect(200);
    expect(read.body.heartbeat_token).toBeNull();
    await api.post(`${path}/heartbeat-token`).set('Authorization', viewer).expect(403);
    await api.delete(path).set('Authorization', viewer).expect(403);
    await api.get('/api/v1/notifications').set('Authorization', viewer).expect(403);

    const rotated = await api.post(`${path}/heartbeat-token`).set('Authorization', admin()).expect(200);
    expect(rotated.body.heartbeat_token).not.toBe(monitor.heartbeat_token);
    await api.post(`/api/v1/heartbeat/${monitor.heartbeat_token}`).expect(404);
    await api.post(`/api/v1/heartbeat/${rotated.body.heartbeat_token}`).expect(200);
  });

  it('redacts monitor credentials in group details for viewers', async () => {
    const adminToken = admin();
    db.exec("INSERT INTO users (id, username, password_hash, role) VALUES (2, 'viewer', 'test', 'viewer')");
    const viewer = `Bearer ${signToken({ id: 2, username: 'viewer', role: 'viewer' })}`;
    const api = request(app());
    const group = await api.post('/api/v1/groups').set('Authorization', adminToken)
      .send({ name: 'Production' }).expect(201);
    const heartbeat = createMonitor({
      name: 'Heartbeat', target: 'job', type: 'heartbeat', group_id: group.body.id, active: false,
    });
    const http = createMonitor({
      name: 'HTTP', target: 'https://example.com', type: 'http', group_id: group.body.id,
      active: false, config: { headers: { Authorization: 'test-only-credential' } },
    });
    const path = `/api/v1/groups/${group.body.id}`;

    await api.get(path).expect(401);
    const adminRead = await api.get(path).set('Authorization', adminToken).expect(200);
    expect(adminRead.body.monitors.find((m: any) => m.id === heartbeat.id).heartbeat_token)
      .toBe(heartbeat.heartbeat_token);
    expect(adminRead.body.monitors.find((m: any) => m.id === http.id).config)
      .toContain('test-only-credential');

    const viewerRead = await api.get(path).set('Authorization', viewer).expect(200);
    expect(viewerRead.body.monitors.find((m: any) => m.id === heartbeat.id).heartbeat_token)
      .toBeNull();
    expect(viewerRead.body.monitors.find((m: any) => m.id === http.id).config)
      .toBe('{}');
    expect(JSON.stringify(viewerRead.body)).not.toContain('test-only-credential');
    expect(JSON.stringify(viewerRead.body)).not.toContain(heartbeat.heartbeat_token);
  });

  it('labels recent recurring outages while retaining the confirmed status', async () => {
    const monitor = createMonitor({ name: 'API', target: 'https://example.com', type: 'http', active: false });
    const insert = db.prepare("INSERT INTO incidents (monitor_id, started_at) VALUES (?, datetime('now', ?))");
    insert.run(monitor.id, '-25 hours');
    insert.run(monitor.id, '-6 hours');
    insert.run(monitor.id, '-2 hours');
    const api = request(app());
    const url = `/api/v1/monitors/${monitor.id}`;
    const read = () => api.get(url).set('Authorization', admin()).expect(200);
    expect((await read()).body.unstable_until).toBeNull();

    insert.run(monitor.id, '-1 hour');
    db.prepare("UPDATE monitors SET status = 'down' WHERE id = ?").run(monitor.id);
    const { body } = await read();
    expect(body.current_status).toBe('down');
    expect(body.unstable_until).toBeGreaterThan(Date.now() + 17 * 3600000);
    expect(body.unstable_until).toBeLessThanOrEqual(Date.now() + 18 * 3600000);
  });

  it('requires a setup code and commits the first admin and channels together', async () => {
    const api = request(app());
    const route = '/api/v1/setup/complete';
    const setup = { username: 'firstadmin', password: 'test-password', setup_token: 'test-setup-code' };
    await api.post(route).send({ ...setup, setup_token: 'invalid' }).expect(403);
    db.exec("CREATE TRIGGER fail_channel BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'test rollback'); END");
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const notifications = [{ name: 'Alerts', type: 'webhook', config: { url: 'https://example.com' } }];
    await api.post(route).send({ ...setup, notifications }).expect(500);
    expect(db.prepare('SELECT COUNT(*) AS count FROM users').get()).toEqual({ count: 0 });
    db.exec('DROP TRIGGER fail_channel');

    const responses = await Promise.all([
      api.post(route).send({ ...setup, notifications }),
      api.post(route).send({ ...setup, username: 'secondadmin', notifications }),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 403]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM users').get()).toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM notifications').get()).toEqual({ count: 1 });
  });

  it('requires socket authentication and limits monitor change events to the id', async () => {
    const server = createServer(app());
    const io = setupSocketIO(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const anonymous = connectSocket(url, { reconnection: false });
    const authenticated = connectSocket(url, { reconnection: false, auth: { token: admin().slice(7) } });
    const denied = new Promise<Error>(resolve => anonymous.once('connect_error', resolve));
    const accepted = new Promise<void>((resolve, reject) => {
      authenticated.once('connect', resolve);
      authenticated.once('connect_error', reject);
    });
    try {
      expect((await denied).message).toBe('Unauthorized');
      await accepted;
      const event = new Promise(resolve => authenticated.once('monitor:created', resolve));
      const monitor = createMonitor({
        name: 'Monitor', target: 'https://example.com', type: 'http', active: false,
        config: { headers: { Authorization: 'test-only-credential' } },
      });
      expect(await event).toEqual({ monitor_id: monitor.id });
    } finally {
      anonymous.close();
      authenticated.close();
      await io.close();
    }
  });

  it('stays pending until a push or deadline and requires real pushes to recover', async () => {
    const created = createMonitor({ type: 'heartbeat', name: 'Backup', target: 'backup', interval: 60, recovery_threshold: 2 });
    const api = request(app());
    const started = Date.parse(created.created_at.replace(' ', 'T') + 'Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(started + 60_000);
    await executeHeartbeatCheck(created);
    expect(getMonitor(created.id)?.status).toBe('pending');

    clock.mockReturnValue(started + 120_000);
    await executeHeartbeatCheck(created);
    expect(getMonitor(created.id)?.status).toBe('down');

    const url = `/api/v1/heartbeat/${created.heartbeat_token}`;
    await api.post(url).expect(200);
    await api.post(url).expect(429);
    clock.mockReturnValue(started + 180_000);
    await executeHeartbeatCheck(created);
    expect(getMonitor(created.id)?.status).toBe('down');
    await api.post(url).expect(200);
    expect(getMonitor(created.id)?.status).toBe('up');
  });

  it('validates scheduling inputs before writing and preserves zero retries', async () => {
    const api = request(app());
    const input = { type: 'http', name: 'Example', target: 'https://example.com', active: false, retries: 0 };
    const created = await api.post('/api/v1/monitors').set('Authorization', admin()).send(input).expect(201);
    expect(created.body.retries).toBe(0);
    await api.post('/api/v1/monitors').set('Authorization', admin()).send({ ...input, interval: 0 }).expect(400);
    await api.put(`/api/v1/monitors/${created.body.id}`).set('Authorization', admin()).send({ interval: -1 }).expect(400);
    expect(getMonitor(created.body.id)?.interval).toBe(60);
  });

  it('filters same-day checks and reports no data until a sample exists', async () => {
    const monitor = createMonitor({ type: 'http', name: 'Example', target: 'https://example.com', active: false });
    const api = request(app());
    const base = `/api/v1/monitors/${monitor.id}`;
    const empty = await api.get(base + '/uptime').set('Authorization', admin()).expect(200);
    expect(empty.body.uptime_percentage).toBeNull();

    db.prepare('INSERT INTO checks (monitor_id, status, created_at) VALUES (?, 1, ?)').run(monitor.id, '2025-01-01 12:30:00');
    const result = await api.get(base + '/checks').query({
      from: '2025-01-01T13:00:00+01:00', to: '2025-01-01T13:59:59+01:00',
    }).set('Authorization', admin()).expect(200);
    expect(result.body.total).toBe(1);
    expect(result.body.checks[0].created_at).toBe('2025-01-01T12:30:00.000Z');
  });

  it('preserves public uptime totals across the migration, new checks, and pruning', async () => {
    db.exec(`
      DROP TRIGGER checks_add_daily_total;
      DELETE FROM _migrations WHERE version = 6;
      INSERT INTO groups (name, slug) VALUES ('Examples', 'examples');
      INSERT INTO monitors (name, type, target, group_id)
        VALUES ('Example', 'http', 'https://example.com', 1),
               ('Other', 'http', 'https://example.org', 1);
      INSERT INTO status_pages (title, slug, is_public) VALUES ('Example', 'example', 1);
      INSERT INTO status_page_items (status_page_id, group_id) VALUES (1, 1);
      INSERT INTO status_page_items (status_page_id, monitor_id, sort_order) VALUES (1, 1, 1);
      INSERT INTO check_daily_totals (monitor_id, day, total, successful)
        VALUES (1, date('now', '-15 days'), 2, 1);
      INSERT INTO checks (monitor_id, status, created_at)
        VALUES (1, 1, datetime('now', '-15 days')),
               (1, 0, datetime('now', '-15 days'));
    `);
    migrate();
    migrate();

    const api = request(app());
    const route = '/api/v1/status/example';
    const before = (await api.get(route).expect(200)).body;
    const [example, other] = before.sections[0].monitors;
    expect(example.uptime_90d).toBe(50);
    expect(example.daily_bars[74]).toMatchObject({ total_checks: 4, uptime_pct: 50 });
    expect(other.uptime_90d).toBeNull();
    expect(before.sections[1].monitors[0]).toEqual(example);

    db.prepare('INSERT INTO checks (monitor_id, status) VALUES (1, 1), (2, 0)').run();
    const updated = (await api.get(route).expect(200)).body;
    expect(updated.sections[0].monitors.map((monitor: { uptime_90d: number }) => monitor.uptime_90d)).toEqual([60, 0]);
    expect(updated.sections[0].monitors[0].daily_bars[89]).toMatchObject({ total_checks: 1, uptime_pct: 100 });

    expect(pruneCheckHistory(10)).toBe(2);
    expect(pruneCheckHistory(10)).toBe(0);
    const pruned = (await api.get(route).expect(200)).body;
    expect(pruned.sections).toEqual(updated.sections);
    const uptime = await api.get('/api/v1/monitors/1/uptime').set('Authorization', admin()).expect(200);
    expect(uptime.body).toMatchObject({ total_checks: 5, successful_checks: 3, uptime_percentage: 60 });
  });

  it('migrates legacy heartbeat pushes, TLS settings, and maintenance windows', () => {
    db.exec(`
      DROP TRIGGER checks_add_daily_total;
      DROP TABLE check_daily_totals;
      DROP TABLE notification_monitor_mutes;
      DROP INDEX idx_incidents_monitor_started;
      ALTER TABLE monitors DROP COLUMN last_heartbeat_at;
      ALTER TABLE maintenance_windows DROP COLUMN timezone;
      DELETE FROM _migrations WHERE version IN (5, 6, 7);
      INSERT INTO monitors (name, type, target) VALUES ('Heartbeat', 'heartbeat', 'backup');
      INSERT INTO monitors (name, type, target) VALUES ('HTTP', 'http', 'https://example.com');
      INSERT INTO checks (monitor_id, status, message, created_at)
        VALUES (1, 1, 'Heartbeat received', '2026-11-28 12:00:00'),
               (1, 1, 'Last heartbeat 60s ago', '2026-11-28 12:01:00');
      INSERT INTO maintenance_windows (title, start_at, end_at)
        VALUES ('Legacy', '2026-11-28T09:00', '2026-11-28T10:00');
    `);
    migrate();
    expect(db.prepare('SELECT last_heartbeat_at FROM monitors WHERE id = 1').get()).toEqual({
      last_heartbeat_at: Date.parse('2026-11-28T12:00:00Z'),
    });
    expect(getMonitor(2)?.config.ignoreTls).toBe(true);
    expect(db.prepare('SELECT timezone FROM maintenance_windows').get()).toEqual({ timezone: 'UTC' });
  });

  it('evaluates recurring windows in their saved time zone after a DST change', () => {
    const window = {
      start_at: '2026-03-27T09:00:00Z', end_at: '2026-03-27T10:00:00Z',
      timezone: 'Europe/Madrid', recurring: 'daily' as const,
    };
    expect(isMaintenanceActive(window, Date.parse('2026-03-30T08:30:00Z'))).toBe(true);
    expect(isMaintenanceActive(window, Date.parse('2026-03-30T09:30:00Z'))).toBe(false);
    expect(isMaintenanceActive({ ...window, recurring: null }, Date.parse('2026-03-30T08:30:00Z'))).toBe(false);
  });
});
