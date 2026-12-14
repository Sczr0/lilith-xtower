import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('getSongInfoData', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    delete (globalThis as { __songInfoCache?: unknown }).__songInfoCache;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (globalThis as { __songInfoCache?: unknown }).__songInfoCache;
  });

  it('backs off for FAILURE_COOLDOWN_MS and returns lastGood without storming upstream', async () => {
    let failMode = false;
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (failMode) {
        return new Response('down', { status: 503 });
      }
      const u = String(url);
      if (u.endsWith('info.csv')) {
        return new Response('id,name,composer,illustrator,EZ,HD,IN,AT\nS1.A,Song1,Comp,Ill,1,2,3,\n', { status: 200 });
      }
      if (u.endsWith('difficulty.csv')) {
        return new Response('id,EZ,HD,IN,AT\nS1.A,1.0,5.0,12.0,\n', { status: 200 });
      }
      return new Response('3.20.0 (1)', { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { getSongInfoData } = await import('../songInfo');

    const initial = await getSongInfoData();
    expect(initial.songs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 超过 1 小时 TTL，且上游宕机
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);
    failMode = true;

    const fallback1 = await getSongInfoData();
    expect(fallback1.songs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // 冷却期内再次请求，直接返回 lastGood，不再发起上游请求
    vi.advanceTimersByTime(30 * 1000);
    const fallback2 = await getSongInfoData();
    expect(fallback2.songs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(6);

    // 超过 60s 冷却期且上游恢复，重新拉取成功
    vi.advanceTimersByTime(31 * 1000);
    failMode = false;
    const recovered = await getSongInfoData();
    expect(recovered.songs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });
});
