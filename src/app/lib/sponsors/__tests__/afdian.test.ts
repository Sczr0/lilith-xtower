import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const unstableCacheMock = vi.fn(
  (fn: (...args: unknown[]) => Promise<unknown>, ...meta: unknown[]) => {
    void meta;
    const store = new Map<string, unknown>();
    return async (...args: unknown[]) => {
      const k = JSON.stringify(args);
      if (store.has(k)) return store.get(k);
      const val = await fn(...args);
      store.set(k, val);
      return val;
    };
  },
);

vi.mock('next/cache', () => ({
  unstable_cache: unstableCacheMock,
}));

describe('fetchAfdianSponsorsCached', () => {
  const prevId = process.env.AFDIAN_USER_ID;
  const prevToken = process.env.AFDIAN_TOKEN;

  beforeEach(() => {
    vi.resetModules();
    unstableCacheMock.mockClear();
    process.env.AFDIAN_USER_ID = 'uid';
    process.env.AFDIAN_TOKEN = 'tok';
  });

  afterEach(() => {
    if (prevId === undefined) delete process.env.AFDIAN_USER_ID;
    else process.env.AFDIAN_USER_ID = prevId;
    if (prevToken === undefined) delete process.env.AFDIAN_TOKEN;
    else process.env.AFDIAN_TOKEN = prevToken;
    vi.restoreAllMocks();
  });

  it('registers afdian-sponsors cache tag and does not cache failed responses', async () => {
    let callCount = 0;
    globalThis.fetch = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response('upstream error', { status: 500 });
      }
      return new Response(
        JSON.stringify({ ec: 200, em: 'ok', data: { total_count: 1, total_page: 1, list: [] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const { fetchAfdianSponsorsCached } = await import('../afdian');
    expect(unstableCacheMock).toHaveBeenCalledTimes(1);
    expect(unstableCacheMock.mock.calls[0]?.[2]).toEqual({ revalidate: 300, tags: ['afdian-sponsors'] });

    const first = await fetchAfdianSponsorsCached(1, 24);
    expect(first.ok).toBe(false);
    expect(first.status).toBe(500);

    // 第二次应重新请求上游并成功（第一次失败未被缓存）
    const second = await fetchAfdianSponsorsCached(1, 24);
    expect(second.ok).toBe(true);
    expect(second.payload.ec).toBe(200);
    expect(callCount).toBe(2);

    // 第三次命中缓存，不再请求上游
    const third = await fetchAfdianSponsorsCached(1, 24);
    expect(third.ok).toBe(true);
    expect(callCount).toBe(2);
  });

  it('handles NaN page and per_page safely in /internal/sponsors', async () => {
    globalThis.fetch = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { params: string };
      const params = JSON.parse(body.params) as { page: number; per_page: number };
      expect(params.page).toBe(1);
      expect(params.per_page).toBe(12);
      return new Response(
        JSON.stringify({ ec: 200, em: 'ok', data: { total_count: 0, total_page: 1, list: [] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const { GET } = await import('../../../internal/sponsors/route');
    const res = await GET(new Request('http://localhost/internal/sponsors?page=abc&per_page=xyz'));
    expect(res.status).toBe(200);
  });
});
