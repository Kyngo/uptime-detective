import { lookup } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { fetch as undiciFetch, Agent, buildConnector } from 'undici';
import type { Monitor, CheckStatus } from '@uptime-detective/shared';
import { processCheckResult } from './shared.js';

export interface CheckResult {
  status: CheckStatus;
  response_time: number | null;
  status_code: number | null;
  message: string | null;
}

const MAX_RESPONSE_BYTES = 1024 * 1024;
const nonPublic = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) nonPublic.addSubnet(address, prefix, 'ipv4');

for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) nonPublic.addSubnet(address, prefix, 'ipv6');

const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');

export function isPrivateIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return nonPublic.check(ip, 'ipv4');
  return family !== 6 || !globalIpv6.check(ip, 'ipv6') || nonPublic.check(ip, 'ipv6');
}

class BlockedTargetError extends Error {
  constructor() {
    super('Blocked: target resolves to a private IP. Set ALLOW_PRIVATE_IPS=true to monitor internal services.');
  }
}

const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) {
      callback(error, '');
    } else if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) {
      callback(new BlockedTargetError(), '');
    } else if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
};

function createDispatcher(ignoreTls: boolean, allowPrivate: boolean): Agent {
  const connect = buildConnector({
    rejectUnauthorized: !ignoreTls,
    lookup: allowPrivate ? undefined : publicLookup,
  });
  return new Agent({
    maxResponseSize: MAX_RESPONSE_BYTES,
    connect(options, callback) {
      // IP literals bypass DNS. Apply the policy before every new connection.
      const hostname = options.hostname.replace(/^\[|\]$/g, '');
      if (!allowPrivate && isIP(hostname) && isPrivateIp(hostname)) {
        callback(new BlockedTargetError(), null);
        return;
      }
      connect(options, callback);
    },
  });
}

async function readBody(body: Awaited<ReturnType<typeof undiciFetch>>['body']): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error('Response body exceeds 1 MiB');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

function testBody(pattern: string, body: string, signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    // Keep regex evaluation off the scheduler thread and under the same deadline.
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      parentPort.postMessage(new RegExp(workerData.pattern).test(workerData.body));
    `, { eval: true, workerData: { pattern, body } });
    const abort = () => {
      void worker.terminate();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => {
      signal.removeEventListener('abort', abort);
      reject(new Error('Body matcher exited without a result'));
    });
  });
}

export async function performHttpCheck(monitor: Monitor): Promise<CheckResult> {
  const config = monitor.config || {};
  const start = performance.now();
  const result = (status: CheckStatus, status_code: number | null, message: string | null,
    response_time = Math.round(performance.now() - start)): CheckResult => ({ status, response_time, status_code, message });

  let target: URL;
  try {
    target = new URL(monitor.target);
  } catch {
    return result(0, null, 'Invalid URL');
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    return result(0, null, `Blocked scheme: ${target.protocol}`);
  }

  const method = config.method || 'GET';
  const headers = { ...config.headers };
  const body = ['POST', 'PUT', 'PATCH'].includes(method) ? config.body : undefined;
  if (body && !Object.keys(headers).some(name => name.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }

  const signal = AbortSignal.timeout(monitor.timeout);
  const dispatcher = createDispatcher(config.ignoreTls === true, process.env.ALLOW_PRIVATE_IPS === 'true');
  try {
    const response = await undiciFetch(target.href, {
      method, headers, body, signal, dispatcher,
      redirect: config.follow_redirects === false ? 'manual' : 'follow',
    });

    const responseTime = Math.round(performance.now() - start);
    if (!acceptsStatus(response.status, config.accepted_status_codes || '200-299')) {
      return result(0, response.status, `Unexpected status code: ${response.status}`, responseTime);
    }

    if (config.body_match) {
      const matches = await testBody(config.body_match, await readBody(response.body), signal);
      if (!matches) return result(0, response.status, `Body does not match pattern: ${config.body_match}`, responseTime);
    }

    return result(1, response.status, null, responseTime);
  } catch (err) {
    if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return result(0, null, `Timeout after ${monitor.timeout}ms`);
    }
    const cause = err instanceof Error ? err.cause : undefined;
    const message = cause instanceof Error ? cause.message : err instanceof Error ? err.message : 'Connection failed';
    return result(0, null, message);
  } finally {
    await dispatcher.destroy();
  }
}

/**
 * Execute a check with retries, persist result, handle status transitions.
 */
export async function executeCheck(monitor: Monitor, isCurrent = () => true): Promise<void> {
  let result: CheckResult | null = null;

  // Try with retries
  for (let attempt = 0; attempt <= monitor.retries && isCurrent(); attempt++) {
    result = await performHttpCheck(monitor);

    if (result.status === 1) break; // Success, no need to retry

    if (attempt < monitor.retries && isCurrent()) {
      // Wait before retry
      await sleep(monitor.retry_interval * 1000);
    }
  }

  if (!result || !isCurrent()) return;

  // Persist, detect transitions, emit
  processCheckResult(monitor, result);
}

function acceptsStatus(status: number, spec: string): boolean {
  return spec.split(',').some(part => {
    const [start, end = start] = part.split('-').map(Number);
    return status >= start && status <= (end ?? start);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
