import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const getSessionAuthContextMock = vi.fn();

vi.mock('@/app/lib/auth/sessionAuthContext', () => ({
  getSessionAuthContext: (...args: unknown[]) => getSessionAuthContextMock(...args),
}));

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
}

function makeRequest(body: unknown, options?: { signal?: AbortSignal }) {
  return {
    nextUrl: new URL('http://localhost/api/image/song?format=svg'),
    json: async () => body,
    signal: options?.signal,
  } as unknown as NextRequest;
}

describe('POST /api/image/song', () => {
  const prevBaseUrl = process.env.SEEKEND_API_BASE_URL;

  beforeEach(() => {
    vi.resetModules();
    getSessionAuthContextMock.mockReset();
    process.env.SEEKEND_API_BASE_URL = 'https://mock-upstream.test/api/v1';
    getSessionAuthContextMock.mockResolvedValue({
      authBody: {
        externalCredentials: { apiUserId: 'server-user', apiToken: null },
        taptapVersion: 'cn',
      },
      taptapVersion: 'cn',
    });
  });

  afterEach(() => {
    if (prevBaseUrl === undefined) delete process.env.SEEKEND_API_BASE_URL;
    else process.env.SEEKEND_API_BASE_URL = prevBaseUrl;
    vi.restoreAllMocks();
  });

  it('forwards query string and server auth while stripping forged client auth fields', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    const req = makeRequest(
      {
        song: 'Spasmodic',
        sessionToken: 'client-forged',
        externalCredentials: { apiUserId: 'injected' },
        auth: { token: 'injected' },
      },
      { signal: controller.signal },
    );

    // 需在 resetModules 后加载路由，获取独立的信号量实例
    const { POST } = await import('../route');
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://mock-upstream.test/api/v1/image/song?format=svg',
    );
    const forwardedBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(forwardedBody.song).toBe('Spasmodic');
    expect(forwardedBody.sessionToken).toBeUndefined();
    expect(forwardedBody.externalCredentials).toEqual({ apiUserId: 'server-user', apiToken: null });
    expect(forwardedBody.auth).toBeUndefined();
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns 503 when the semaphore queue is full', async () => {
    const pendingResolvers: Array<() => void> = [];
    const fetchMock = vi.fn(() => {
      const { promise, resolve } = Promise.withResolvers<Response>();
      pendingResolvers.push(() =>
        resolve(new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } })),
      );
      return promise;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { POST } = await import('../route');

    const requests = Array.from({ length: 21 }, () => POST(makeRequest({ song: 'Spasmodic' })));
    await flushMicrotasks();

    expect(fetchMock).toHaveBeenCalledTimes(4);
    const overflow = await requests[20]!;
    expect(overflow.status).toBe(503);
    expect(overflow.headers.get('Cache-Control')).toBe('no-store');

    let resolved = 0;
    while (resolved < 20) {
      await flushMicrotasks();
      const batch = pendingResolvers.splice(0);
      resolved += batch.length;
      for (const resolve of batch) resolve();
    }
    const results = await Promise.all(requests.slice(0, 20));
    for (const result of results) expect(result.status).toBe(200);
  });

  it('maps timeout and abort failures to 504 and other failures to 502', async () => {
    const fetchMock = vi
      .fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      .mockRejectedValueOnce(new Error('upstream exploded'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { POST } = await import('../route');

    const timeoutRes = await POST(makeRequest({ song: 'Spasmodic' }));
    expect(timeoutRes.status).toBe(504);
    expect(await timeoutRes.json()).toEqual({ message: '请求超时，请稍后重试' });

    const failureRes = await POST(makeRequest({ song: 'Spasmodic' }));
    expect(failureRes.status).toBe(502);
    expect(await failureRes.json()).toEqual({ message: '请求失败，请稍后重试' });
  });

  it('aborts the upstream fetch when the client signal aborts', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const { promise, reject } = Promise.withResolvers<Response>();
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      return promise;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const controller = new AbortController();
    const { POST } = await import('../route');

    const pending = POST(makeRequest({ song: 'Spasmodic' }, { signal: controller.signal }));
    await flushMicrotasks();
    controller.abort(new Error('The operation was aborted'));

    const res = await pending;
    expect(res.status).toBe(504);
  });
});
