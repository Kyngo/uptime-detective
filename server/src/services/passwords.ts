import { z } from 'zod';

export const newPassword = z.string()
  .min(12, 'Password must be at least 12 characters')
  .refine(value => Buffer.byteLength(value) <= 72, 'Password must be at most 72 bytes');
