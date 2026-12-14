import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pollForTokenMock = vi.fn();

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

vi.mock('../src/tap', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tap')>();
  return {
    ...actual,
    pollForToken: (...args: unknown[]) => pollForTokenMock(...args),
  };
});

function createFakeCtx() {
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  let ready: Promise<void> = Promise.resolve();
  return {
    blockConcurrencyWhile: async (fn: () => Promise<void>) => {
      ready = fn();
      await ready;
    },
    waitReady: () => ready,
    storage: {
      get: async <T>(key: string) => kv.get(key) as T | undefined,
      put: async (key: string, value: unknown) => {
        kv.set(key, value);
      },
      delete: async (key: string) => {
        kv.delete(key);
      },
      getAlarm: async () => alarm,
      setAlarm: async (ts: number) => {
        alarm = ts;
      },
      deleteAlarm: async () => {
        alarm = null;
      },
    },
    _dump: () => ({ kv, alarm }),
  };
}

describe('TapTapFlow Durable Object', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    pollForTokenMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('schedules expiry cleanup alarm after confirmed so abandoned tokens are purged', async () => {
    const { TapTapFlow } = await import('../src/flow');
    const ctx = createFakeCtx();
    const flow = new TapTapFlow(ctx as never, {} as never);
    await ctx.waitReady();

    await flow.create({
      version: 'cn',
      deviceId: 'd1',
      deviceCode: 'dc1',
      intervalSec: 5,
      expiresInSec: 300,
    });

    pollForTokenMock.mockResolvedValueOnce('lc-secret-token');
    await flow.alarm();

    const snapshot1 = ctx._dump();
    expect(snapshot1.alarm).toBe(Date.now() + 300_000);
    expect((snapshot1.kv.get('state') as { sessionToken?: string })?.sessionToken).toBe('lc-secret-token');

    // 用户未调用 status() 直接关闭标签页 → 到期后 alarm() 应自动清空
    vi.advanceTimersByTime(300_001);
    await flow.alarm();
    const snapshot2 = ctx._dump();
    expect(snapshot2.kv.has('state')).toBe(false);
    expect(snapshot2.alarm).toBeNull();
  });

  it('does not re-arm alarm from status() while pollOnce is already in flight', async () => {
    const { TapTapFlow } = await import('../src/flow');
    const ctx = createFakeCtx();
    const flow = new TapTapFlow(ctx as never, {} as never);
    await ctx.waitReady();

    await flow.create({
      version: 'cn',
      deviceId: 'd1',
      deviceCode: 'dc1',
      intervalSec: 1,
      expiresInSec: 300,
    });

    let resolvePoll!: (tok: string) => void;
    pollForTokenMock.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolvePoll = resolve;
        }),
    );

    // 模拟闹钟触发但上游慢响应（getAlarm 变为 null）
    await ctx.storage.deleteAlarm();
    const alarmPromise = flow.alarm();
    await Promise.resolve();

    const s = await flow.status();
    expect(s.res.status).toBe('Pending');
    // polling 期间不应由 status() 补闹钟，也不应并发重入 alarm()
    expect(ctx._dump().alarm).toBeNull();
    await flow.alarm();
    expect(pollForTokenMock).toHaveBeenCalledTimes(1);

    resolvePoll('lc-ok');
    await alarmPromise;
    expect(ctx._dump().alarm).not.toBeNull();
  });
});
