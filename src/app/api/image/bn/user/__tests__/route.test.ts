import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

function makeRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/image/bn/user?format=svg', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.31', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /api/image/bn/user', () => {
  const prevBaseUrl = process.env.SEEKEND_API_BASE_URL;

  beforeEach(() => {
    vi.resetModules();
    process.env.SEEKEND_API_BASE_URL = 'https://mock-upstream.test/api/v1';
  });

  afterEach(() => {
    if (prevBaseUrl === undefined) delete process.env.SEEKEND_API_BASE_URL;
    else process.env.SEEKEND_API_BASE_URL = prevBaseUrl;
    vi.restoreAllMocks();
  });

  it('forwards JSON without cookies and hardens the response headers', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response('<svg/>', {
          status: 200,
          headers: {
            'content-type': 'image/svg+xml',
            'set-cookie': 'phigros_auth_session=evil; Path=/',
          },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { POST } = await import('../route');

    const res = await POST(
      makeRequest(
        { nickname: 'alice', scores: [{ song: 'x', difficulty: 'IN', acc: 100 }], theme: 'dark' },
        { cookie: 'phigros_auth_session=secret' },
      ),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('set-cookie')).toBeNull();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://mock-upstream.test/api/v1/image/bn/user?format=svg');
    const forwardHeaders = init?.headers as Record<string, string>;
    expect(forwardHeaders['X-Forwarded-By']).toBe('PhigrosQuery');
    expect(forwardHeaders.Cookie).toBeUndefined();
    expect(init?.redirect).toBe('manual');
  });

  it('rejects non-JSON requests before upstream call', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { POST } = await import('../route');

    const res = await POST(
      new NextRequest('http://localhost/api/image/bn/user', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-forwarded-for': '203.0.113.32' },
        body: 'not-json',
      }),
    );

    expect(res.status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps upstream redirects to 502', async () => {
    const cancel = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      status: 302,
      headers: new Headers({ location: 'https://evil.test/' }),
      body: { cancel },
    })) as unknown as typeof fetch;
    const { POST } = await import('../route');

    const res = await POST(makeRequest({ nickname: 'a', scores: [] }));
    expect(res.status).toBe(502);
    expect(res.headers.get('location')).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
