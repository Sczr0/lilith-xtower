import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { GET } from '../route';

describe('GET /health', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('does not forward client cookies or authorization', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'set-cookie': 'phigros_auth_session=forged; Path=/',
          },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = new NextRequest('https://lilith.test/health', {
      headers: {
        accept: 'application/json',
        cookie: 'phigros_auth_session=sealed',
        authorization: 'Bearer secret',
      },
    });
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.redirect).toBe('manual');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Accept).toBe('application/json');
    expect(headers.Cookie).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
    await expect(res.json()).resolves.toEqual({ status: 'ok' });
  });

  it('maps upstream redirects to 502 without leaking Location', async () => {
    const cancel = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      status: 302,
      headers: new Headers({ location: 'https://evil.test/' }),
      body: { cancel },
    })) as unknown as typeof fetch;

    const res = await GET(new NextRequest('https://lilith.test/health'));
    expect(res.status).toBe(502);
    expect(res.headers.get('location')).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
