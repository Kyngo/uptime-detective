import { Router, type Request, type Response, type NextFunction } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { getDb } from '../db/connection.js';
import { authMiddleware, digestApiToken, signToken } from '../middleware/auth.js';

import { disconnectInvalidSockets } from '../socket.js';
import { newPassword } from '../services/passwords.js';

export const authRouter = Router();

// Rate limit login attempts: 5 per minute per IP in production, relaxed in dev
const loginLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: process.env.NODE_ENV === 'production' ? 5 : 100,
  message: { error: 'Too many login attempts. Please try again in a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const passwordLimiter = rateLimit({
  windowMs: 60_000,
  limit: 5,
  keyGenerator: req => String(req.user!.id),
  standardHeaders: true,
  legacyHeaders: false,
});

function handleAsync(handler: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void handler(req, res).catch(next);
  };
}

// POST /api/v1/auth/login
authRouter.post('/login', loginLimiter, handleAsync(async (req, res) => {
  const { username, password } = req.body ?? {};

  if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
    res.status(400).json({ error: 'Username and password are required' });
    return;
  }

  const db = getDb();
  const user = db
    .prepare('SELECT id, username, password_hash, role, session_version FROM users WHERE username = ? AND telegram_user_id IS NULL')
    .get(username) as { id: number; username: string; password_hash: string; role: string; session_version: number } | undefined;

  if (!user) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }

  const token = signToken({ id: user.id, username: user.username, role: user.role }, user.session_version);

  res.set('Cache-Control', 'no-store').json({
    token,
    user: { id: user.id, username: user.username, role: user.role },
  });
}));

// GET /api/v1/auth/me — get current user info
authRouter.get('/me', authMiddleware, (req, res) => {
  const db = getDb();
  const user = db
    .prepare('SELECT id, username, role, api_token IS NOT NULL AS has_api_token, created_at FROM users WHERE id = ?')
    .get(req.user!.id) as any;

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  res.set('Cache-Control', 'no-store').json({ ...user, has_api_token: Boolean(user.has_api_token) });
});

// POST /api/v1/auth/api-token — generate new API token
authRouter.post('/api-token', authMiddleware, (req, res) => {
  const db = getDb();
  const token = `ud_${crypto.randomBytes(24).toString('hex')}`;

  db.prepare('UPDATE users SET api_token = ? WHERE id = ?').run(digestApiToken(token), req.user!.id);
  disconnectInvalidSockets();

  res.set('Cache-Control', 'no-store').json({ api_token: token });
});

// DELETE /api/v1/auth/api-token — revoke API token
authRouter.delete('/api-token', authMiddleware, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE users SET api_token = NULL WHERE id = ?').run(req.user!.id);

  disconnectInvalidSockets();
  res.json({ message: 'API token revoked' });
});

// PUT /api/v1/auth/password — change password
authRouter.put('/password', authMiddleware, passwordLimiter, handleAsync(async (req, res) => {
  const { current_password, new_password } = req.body ?? {};

  if (typeof current_password !== 'string' || !current_password || typeof new_password !== 'string' || !new_password) {
    res.status(400).json({ error: 'Current and new password are required' });
    return;
  }

  const parsedPassword = newPassword.safeParse(new_password);
  if (!parsedPassword.success) {
    res.status(400).json({ error: parsedPassword.error.issues[0].message });
    return;
  }

  const db = getDb();
  const user = db
    .prepare('SELECT password_hash FROM users WHERE id = ? AND telegram_user_id IS NULL')
    .get(req.user!.id) as { password_hash: string } | undefined;

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const valid = await bcrypt.compare(current_password, user.password_hash);
  if (!valid) {
    res.status(401).json({ error: 'Current password is incorrect' });
    return;
  }

  const hash = await bcrypt.hash(parsedPassword.data, 12);
  const updated = db.prepare(`
    UPDATE users SET password_hash = ?, session_version = session_version + 1, api_token = NULL
    WHERE id = ? AND password_hash = ?
  `).run(hash, req.user!.id, user.password_hash);
  if (!updated.changes) {
    res.status(409).json({ error: 'Password changed during this request' });
    return;
  }
  disconnectInvalidSockets();
  res.json({ message: 'Password updated' });
}));
