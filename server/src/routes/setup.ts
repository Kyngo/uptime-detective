import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { getDb } from '../db/connection.js';
import { signToken } from '../middleware/auth.js';

export const setupRouter = Router();
const generatedSetupToken = randomBytes(24).toString('base64url');

const setupInput = z.object({
  setup_token: z.string().min(1),
  username: z.string().trim().min(3).max(100),
  password: z.string().min(6).refine(value => Buffer.byteLength(value) <= 72, 'Password must be at most 72 bytes'),
  notifications: z.array(z.object({
    name: z.string().trim().min(1),
    type: z.enum(['webhook', 'email', 'slack', 'discord', 'telegram']),
    config: z.record(z.string(), z.unknown()),
    is_default: z.boolean().optional(),
  })).default([]),
});

function isSetupNeeded(): boolean {
  const db = getDb();
  return !db.prepare("SELECT 1 FROM settings WHERE key = 'setup_completed' AND value = 'true'").get()
    && !db.prepare('SELECT 1 FROM users LIMIT 1').get();
}

function setupToken(): string {
  return process.env.SETUP_TOKEN || generatedSetupToken;
}

export function logSetupInstructions(): void {
  if (isSetupNeeded()) {
    console.log(process.env.SETUP_TOKEN
      ? '[setup] Enter the configured SETUP_TOKEN in the setup wizard.'
      : `[setup] Enter this one-time code in the setup wizard: ${setupToken()}`);
  }
}

setupRouter.get('/status', (_req, res) => {
  res.json({ needsSetup: isSetupNeeded() });
});

setupRouter.post('/complete', async (req, res) => {
  if (!isSetupNeeded()) {
    res.status(403).json({ error: 'Setup has already been completed' });
    return;
  }

  const parsed = setupInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup details' });
    return;
  }

  const { setup_token, username, password, notifications } = parsed.data;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (!timingSafeEqual(digest(setup_token), digest(setupToken()))) {
    res.status(403).json({ error: 'Invalid setup code' });
    return;
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const db = getDb();
    const completeSetup = db.transaction(() => {
      if (!isSetupNeeded()) return null;

      const { lastInsertRowid } = db.prepare(
        "INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')"
      ).run(username, passwordHash);

      const insertChannel = db.prepare(
        'INSERT INTO notifications (name, type, config, is_default) VALUES (?, ?, ?, ?)'
      );
      for (const channel of notifications) {
        insertChannel.run(channel.name, channel.type, JSON.stringify(channel.config), channel.is_default ? 1 : 0);
      }

      db.prepare(
        "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('setup_completed', 'true', CURRENT_TIMESTAMP)"
      ).run();

      const user = { id: Number(lastInsertRowid), username, role: 'admin' };
      return { token: signToken(user), user };
    });

    const session = completeSetup.immediate();
    if (!session) {
      res.status(403).json({ error: 'Setup has already been completed' });
      return;
    }
    res.json({ message: 'Setup completed successfully', ...session });
  } catch (err) {
    console.error('[setup] Error completing setup:', err);
    res.status(500).json({ error: 'Setup failed' });
  }
});
