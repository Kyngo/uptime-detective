import { fetch, type RequestInit } from 'undici';
import { createDispatcher } from '../outbound-network.js';

export async function postNotification(url: string, options: RequestInit): Promise<number> {
  if (typeof url !== 'string') throw new Error('Notification URL must be a string');
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Notification URL must use HTTP or HTTPS without embedded credentials');
  }

  const dispatcher = createDispatcher();
  try {
    const response = await fetch(target, {
      method: 'POST',
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      dispatcher,
    });
    await response.body?.cancel();
    return response.status;
  } finally {
    await dispatcher.destroy();
  }
}
