/**
 * Unit tests for HTTP checker: performHttpCheck, SSRF protection, status codes
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/db/connection.js', () => ({
  getDb: vi.fn(() => ({
    prepare: vi.fn(() => ({ run: vi.fn(), get: vi.fn(), all: vi.fn(() => []) })),
  })),
}));
vi.mock('../../src/socket.js', () => ({ getIO: vi.fn(() => ({ emit: vi.fn() })) }));
vi.mock('../../src/services/notifiers/dispatcher.js', () => ({
  dispatchNotifications: vi.fn(async () => {}),
}));
vi.mock('node:dns', () => ({ lookup: vi.fn() }));
vi.mock('undici', () => ({
  Agent: vi.fn(function(this: any, options: any) {
    this.connect = options.connect;
    this.destroy = vi.fn(async () => {});
  }),
  buildConnector: vi.fn(options => (connectOptions, callback) => {
    options.lookup?.(connectOptions.hostname, {}, (error: Error | null) => callback(error));
    if (!options.lookup) callback(null);
  }),
  fetch: vi.fn(),
}));

import { performHttpCheck } from '../../src/services/checker/http.js';
import { isPrivateIp } from '../../src/services/outbound-network.js';
import { lookup } from 'node:dns';
import { fetch as undiciFetch, buildConnector } from 'undici';
import type { Monitor } from '@uptime-detective/shared';

function createMonitor(overrides: Partial<Monitor> = {}): Monitor {
  return {
    id: 1, name: 'Test Monitor', type: 'http', target: 'https://example.com',
    interval: 60, timeout: 5000, retries: 0, retry_interval: 5,
    failure_threshold: 1, recovery_threshold: 1, status: 'pending', config: {},
    group_id: null, tags: [], active: true, heartbeat_token: null,
    created_at: '2024-01-01T00:00:00Z', updated_at: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

function mockAddress(address: string, family: number) {
  vi.mocked(lookup).mockImplementation(((_host: string, _options: unknown, callback: Function) =>
    callback(null, [{ address, family }])) as typeof lookup);
}

describe('HTTP Checker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddress('93.184.216.34', 4);
    vi.mocked(undiciFetch).mockImplementation(async (target, options) => {
      await new Promise<void>((resolve, reject) => {
        (options?.dispatcher as any).connect({ hostname: new URL(String(target)).hostname }, (error: Error | null) =>
          error ? reject(new TypeError('fetch failed', { cause: error })) : resolve()
        );
      });
      return new Response('OK') as any;
    });
    delete process.env.ALLOW_PRIVATE_IPS;
  });

  afterEach(() => { vi.restoreAllMocks(); });

  describe('SSRF protection', () => {
    it('blocks 10.x.x.x', async () => {
      mockAddress('10.0.0.1', 4);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('private IP');
    });

    it('blocks 172.16.x.x', async () => {
      mockAddress('172.16.0.1', 4);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('private IP');
    });

    it('blocks 192.168.x.x', async () => {
      mockAddress('192.168.1.1', 4);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('private IP');
    });

    it('blocks 127.x.x.x loopback', async () => {
      mockAddress('127.0.0.1', 4);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('private IP');
    });

    it('blocks 169.254.x.x (cloud metadata)', async () => {
      mockAddress('169.254.169.254', 4);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('private IP');
    });

    it('blocks IPv6 loopback ::1', async () => {
      mockAddress('::1', 6);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('private IP');
    });

    it('classifies local IPv6 addresses as non-public', () => {
      expect(isPrivateIp('fcab::1')).toBe(true);
      expect(isPrivateIp('fe90::1')).toBe(true);
      expect(isPrivateIp('2606:4700::1111')).toBe(false);
    });

    it('allows public IPs', async () => {
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(1);
    });

    it('allows private IPs when ALLOW_PRIVATE_IPS=true', async () => {
      process.env.ALLOW_PRIVATE_IPS = 'true';
      vi.mocked(undiciFetch).mockResolvedValue(new Response('', { status: 200 }) as any);
      const result = await performHttpCheck(createMonitor({ target: 'http://192.168.1.1:8080' }));
      expect(result.status).toBe(1);
    });

    it('returns error on DNS failure', async () => {
      vi.mocked(lookup).mockImplementation(((_host: string, _options: unknown, callback: Function) => callback(new Error('ENOTFOUND'))) as typeof lookup);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toContain('ENOTFOUND');
    });

    it('blocks non-http schemes', async () => {
      const result = await performHttpCheck(createMonitor({ target: 'ftp://example.com' }));
      expect(result.status).toBe(0);
      expect(result.message).toContain('Blocked scheme');
    });

    it('returns error for invalid URLs', async () => {
      const result = await performHttpCheck(createMonitor({ target: 'not-a-url' }));
      expect(result.status).toBe(0);
      expect(result.message).toContain('Invalid URL');
    });
  });

  describe('HTTP response handling', () => {
    it('returns UP for 200', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('OK', { status: 200 }) as any);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(1);
      expect(result.status_code).toBe(200);
      expect(result.message).toBeNull();
    });

    it('returns DOWN for unexpected status code', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('', { status: 500 }) as any);
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.status_code).toBe(500);
      expect(result.message).toContain('Unexpected status code: 500');
    });

    it('accepts custom range (200-302)', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('', { status: 301 }) as any);
      const result = await performHttpCheck(createMonitor({ config: { accepted_status_codes: '200-302' } }));
      expect(result.status).toBe(1);
    });

    it('accepts comma-separated codes', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('', { status: 404 }) as any);
      const result = await performHttpCheck(createMonitor({ config: { accepted_status_codes: '200,404' } }));
      expect(result.status).toBe(1);
    });

    it('returns DOWN when body does not match pattern', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('Hello World', { status: 200 }) as any);
      const result = await performHttpCheck(createMonitor({ config: { body_match: 'foobar' } }));
      expect(result.status).toBe(0);
      expect(result.message).toContain('Body does not match');
    });

    it('returns UP when body matches pattern', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('Hello World', { status: 200 }) as any);
      const result = await performHttpCheck(createMonitor({ config: { body_match: 'World' } }));
      expect(result.status).toBe(1);
    });

    it('keeps the deadline active while receiving a response body', async () => {
      vi.mocked(undiciFetch).mockImplementation(async (_target, options) => new Response(
        new ReadableStream({
          start(controller) {
            options!.signal!.addEventListener('abort', () => controller.error(options!.signal!.reason));
          },
        }),
      ) as any);
      const result = await performHttpCheck(createMonitor({ timeout: 25, config: { body_match: 'OK' } }));
      expect(result.status).toBe(0);
      expect(result.message).toContain('Timeout');
    });

    it('caps the decoded body used for matching', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('x'.repeat(1_048_577)) as any);
      const result = await performHttpCheck(createMonitor({ config: { body_match: 'OK' } }));
      expect(result.status).toBe(0);
      expect(result.message).toContain('exceeds 1 MiB');
    });

    it('verifies certificates unless explicitly disabled', async () => {
      await performHttpCheck(createMonitor());
      expect(buildConnector).toHaveBeenLastCalledWith(expect.objectContaining({ rejectUnauthorized: true }));
      await performHttpCheck(createMonitor({ config: { ignoreTls: true } }));
      expect(buildConnector).toHaveBeenLastCalledWith(expect.objectContaining({ rejectUnauthorized: false }));
    });

    it('returns DOWN on timeout', async () => {
      vi.mocked(undiciFetch).mockRejectedValue(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      const result = await performHttpCheck(createMonitor({ timeout: 1000 }));
      expect(result.status).toBe(0);
      expect(result.message).toContain('Timeout');
    });

    it('returns DOWN on connection error', async () => {
      vi.mocked(undiciFetch).mockRejectedValue(new Error('ECONNREFUSED'));
      const result = await performHttpCheck(createMonitor());
      expect(result.status).toBe(0);
      expect(result.message).toBe('ECONNREFUSED');
    });

    it('sends configured method and body', async () => {
      vi.mocked(undiciFetch).mockResolvedValue(new Response('', { status: 200 }) as any);
      await performHttpCheck(createMonitor({ config: { method: 'POST', body: '{"k":"v"}' } }));
      expect(undiciFetch).toHaveBeenCalledWith('https://example.com/', expect.objectContaining({ method: 'POST', body: '{"k":"v"}' }));
    });
  });
});
