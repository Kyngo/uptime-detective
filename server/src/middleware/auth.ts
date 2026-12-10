import { createHash, randomBytes } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { getDb } from '../db/connection.js';
import { isTelegramBotEnabled } from '../services/telegram/config.js';

export interface AuthUser {
  id: number;
  username: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

const ephemeralSecret = randomBytes(32).toString('hex');
const jwtSecret = () => process.env.JWT_SECRET || ephemeralSecret;

interface Account extends AuthUser {
  session_version: number;
  telegram_user_id: number | null;
  is_allowed: number | null;
}

const accountQuery = `
  SELECT u.id, u.username, u.role, u.session_version, u.telegram_user_id, t.is_allowed
  FROM users u LEFT JOIN telegram_users t ON t.telegram_user_id = u.telegram_user_id
`;

export function digestApiToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function authenticateToken(token: string): AuthUser | undefined {
  let account: Account | undefined;
  if (token.startsWith('ud_')) {
    account = getDb().prepare(accountQuery + ' WHERE u.api_token = ?')
      .get(digestApiToken(token)) as Account | undefined;
  } else {
    let decoded;
    try {
      decoded = jwt.verify(token, jwtSecret(), { algorithms: ['HS256'] });
    } catch {
      return undefined;
    }
    if (typeof decoded !== 'object' || !Number.isSafeInteger(decoded.id)
      || !Number.isSafeInteger(decoded.exp) || !Number.isSafeInteger(decoded.version)) return undefined;
    account = getDb().prepare(accountQuery + ' WHERE u.id = ?').get(decoded.id) as Account | undefined;
    if (account?.session_version !== decoded.version) return undefined;
  }
  if (!account || (account.telegram_user_id !== null && (!account.is_allowed || !isTelegramBotEnabled()))) {
    return undefined;
  }
  const { id, username, role } = account;
  return { id, username, role };
}

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.status(401).json({ error: 'Authorization required' });
    return;
  }

  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;
  const user = authenticateToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }

  req.user = user;
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  next();
}

export function signToken(user: AuthUser, version = 0): string {
  const expiresIn = (process.env.SESSION_EXPIRY || '7d') as any;
  return jwt.sign(
    { id: user.id, username: user.username, role: user.role, version },
    jwtSecret(),
    { expiresIn }
  );
}
