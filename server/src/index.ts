import dotenv from 'dotenv';
import { resolve } from 'path';
import { existsSync } from 'fs';

// Load .env — try cwd first, then parent (monorepo root)
const localEnv = resolve(process.cwd(), '.env');
const parentEnv = resolve(process.cwd(), '..', '.env');

if (existsSync(localEnv)) {
  dotenv.config({ path: localEnv });
} else if (existsSync(parentEnv)) {
  dotenv.config({ path: parentEnv });
}

import { createServer } from 'http';
import { createApp } from './app.js';
import { setupSocketIO } from './socket.js';
import { migrate } from './db/migrate.js';
import { getDb, closeDb } from './db/connection.js';
import { startCheckRetention } from './services/check-retention.js';
import { startAllMonitors, stopAllMonitors } from './services/scheduler.js';
import { bootstrapTelegramAdmins } from './services/telegram/allowlist.js';
import { startTelegramBot, stopTelegramBot } from './services/telegram/bot.js';

const PORT = parseInt(process.env.PORT || '3300', 10);
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');

// Security: Refuse to start with known-insecure JWT secrets in production
const KNOWN_INSECURE_SECRETS = [
  'change-me',
  'change-me-to-a-random-string',
  'dev-secret-change-me',
  'please-change-this-secret',
];

function validateJwtSecret(): void {
  const secret = process.env.JWT_SECRET;
  const localHost = ['127.0.0.1', '::1', 'localhost'].includes(HOST);
  const knownDefault = secret && KNOWN_INSECURE_SECRETS.includes(secret.trim());
  if (!secret || knownDefault || secret.trim().length < 32) {
    if (process.env.NODE_ENV === 'production' || !localHost) {
      console.error('[FATAL] JWT_SECRET must be a strong, random secret of at least 32 characters.');
      console.error('[FATAL] Set a strong, random JWT_SECRET environment variable before running in production.');
      process.exit(1);
    }
    delete process.env.JWT_SECRET;
    console.warn('[WARN] Use a strong JWT_SECRET to keep development sessions across restarts.');
  }
}

validateJwtSecret();

async function main() {
  // Run database migrations on startup
  migrate();

  // Verify DB connection
  getDb();
  console.log('[db] Connected to SQLite');

  // Create Express app and HTTP server
  const app = createApp();
  const httpServer = createServer(app);

  // Setup Socket.IO
  const io = setupSocketIO(httpServer);
  console.log('[socket] Socket.IO ready');

  // Import and register routes
  const { authRouter } = await import('./routes/auth.js');
  const { monitorsRouter } = await import('./routes/monitors.js');
  const { heartbeatRouter } = await import('./routes/heartbeat.js');
  const { groupsRouter } = await import('./routes/groups.js');
  const { statusPagesRouter } = await import('./routes/status-pages.js');
  const { publicStatusRouter } = await import('./routes/public-status.js');
  const { notificationsRouter } = await import('./routes/notifications.js');
  const { maintenanceRouter } = await import('./routes/maintenance.js');
  const { setupRouter, logSetupInstructions } = await import('./routes/setup.js');
  const { telegramRouter } = await import('./routes/telegram.js');

  app.use('/api/v1/setup', setupRouter); // Public — no auth required
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1', heartbeatRouter); // Public — no auth required
  app.use('/api/v1', publicStatusRouter); // Public — no auth required
  app.use('/api/v1/telegram', telegramRouter); // Public webapp/auth handled inside the router
  app.use('/api/v1', monitorsRouter);
  app.use('/api/v1', groupsRouter);
  app.use('/api/v1', statusPagesRouter);
  app.use('/api/v1', notificationsRouter);
  app.use('/api/v1', maintenanceRouter);

  let stopCheckRetention: (() => void) | undefined;

  // Start server
  httpServer.listen(PORT, HOST, () => {
    console.log(`[server] Uptime Detective running at http://${HOST}:${PORT}`);
    console.log(`[server] Environment: ${process.env.NODE_ENV || 'development'}`);

    // Start all active monitors after server is listening
    logSetupInstructions();
    startAllMonitors();
    stopCheckRetention = startCheckRetention();

    // Telegram: bootstrap the allow list from TELEGRAM_ADMIN_USER_IDS, then start long polling.
    // Failures are logged, never fatal for the HTTP server.
    try {
      bootstrapTelegramAdmins();
    } catch (error) {
      console.error('[telegram] Failed to bootstrap admins:', error);
    }
    startTelegramBot().catch((error) => console.error('[telegram] Failed to start bot:', error));
  });

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log('\n[server] Shutting down...');
    const deadline = setTimeout(() => process.exit(1), 5000);
    deadline.unref();
    stopAllMonitors();
    stopCheckRetention?.();
    try {
      await stopTelegramBot();
    } catch (error) {
      console.error('[telegram] Failed to stop bot cleanly:', error);
    }

    try {
      // Socket.IO closes its connections and the attached HTTP server.
      await io.close();
      closeDb();
      clearTimeout(deadline);
      console.log('[server] Goodbye!');
      process.exit(0);
    } catch (error) {
      console.error('[server] Shutdown failed:', error);
      process.exit(1);
    }
  };

  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}

main().catch((err) => {
  console.error('[server] Failed to start:', err);
  process.exit(1);
});
