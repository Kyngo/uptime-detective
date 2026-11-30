import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Monitor } from '@uptime-detective/shared';

const { getRow } = vi.hoisted(() => ({ getRow: vi.fn() }));
vi.mock('../../src/db/connection.js', () => ({
  getDb: () => ({ prepare: () => ({ get: getRow }) }),
}));
vi.mock('../../src/services/checker/index.js', () => ({ executeCheck: vi.fn() }));

import { executeCheck } from '../../src/services/checker/index.js';
import { restartMonitorJob, startMonitorJob, stopMonitorJob, getRunningJobCount, stopAllMonitors } from '../../src/services/scheduler.js';

const monitor: Monitor = {
  id: 1, name: 'Test', type: 'http', target: 'https://example.com',
  interval: 45, timeout: 5000, retries: 0, retry_interval: 5,
  failure_threshold: 1, recovery_threshold: 1, status: 'pending', config: {},
  group_id: null, tags: [], active: true, heartbeat_token: null, created_at: '', updated_at: '',
};

describe('Scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    getRow.mockReturnValue({ ...monitor, config: '{}', tags: '[]', active: 1 });
  });
  afterEach(() => {
    stopAllMonitors();
    vi.useRealTimers();
  });

  it.each([45, 90, 2700])('uses elapsed time for a %i-second interval', async interval => {
    startMonitorJob({ ...monitor, interval });
    await vi.advanceTimersByTimeAsync(interval * 1000 - 1);
    expect(executeCheck).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 + interval * 2000);
    expect(executeCheck).toHaveBeenCalledTimes(3);
  });

  it('prevents overlap and invalidates a running check when the job is replaced', async () => {
    let finish!: () => void;
    vi.mocked(executeCheck).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    startMonitorJob(monitor);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(executeCheck).toHaveBeenCalledTimes(1);
    const isCurrent = vi.mocked(executeCheck).mock.calls[0][1]!;
    startMonitorJob({ ...monitor, interval: 60 });
    expect(isCurrent()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(executeCheck).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(executeCheck).toHaveBeenCalledTimes(2);
  });

  it('queues a Telegram restart behind an in-flight scheduled check', async () => {
    let finish!: () => void;
    vi.mocked(executeCheck).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    startMonitorJob(monitor);
    await vi.advanceTimersByTimeAsync(45_000);
    const restart = restartMonitorJob(monitor);
    expect(executeCheck).toHaveBeenCalledTimes(1);
    finish();
    await expect(restart).resolves.toBe(true);
    expect(executeCheck).toHaveBeenCalledTimes(2);
  });

  it('skips inactive monitors and cancels an explicitly stopped job', async () => {
    startMonitorJob({ ...monitor, active: false });
    expect(getRunningJobCount()).toBe(0);
    startMonitorJob(monitor);
    expect(getRunningJobCount()).toBe(1);
    stopMonitorJob(monitor.id);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(getRunningJobCount()).toBe(0);
    expect(executeCheck).not.toHaveBeenCalled();
  });
});
