import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const getSessionAuthContextMock = vi.fn();

vi.mock('@/app/lib/auth/sessionAuthContext', () => ({
  getSessionAuthContext: (...args: unknown[]) => getSessionAuthContextMock(...args),
}));

describe('POST /api/image/song', () => {
  const prevBaseUrl = process.env.SEEKEND_API_BASE_URL;

  beforeEach(() => {
    vi.resetModules();
    getSessionAuthContextMock.mockReset();
    process.env.SEEKEND_API_BASE_URL = 'https://mock-upstream.test/api/v1';
    getSessionAuthContextMock.mockResolvedValue({
      authBody: { sessionToken: 'server-session-token' },
    });
  });

  afterEach(() => {
    if (prevBaseUrl === undefined) delete process.env.SEEKEND_API_BASE_URL;
    else process.env.SEEKEND_API_BASE_URL = prevBaseUrl;
    vi.restoreAllMocks();
  });

  it('forwards query string (?format=svg) and strips untrusted auth fields', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const req = {
      nextUrl: new URL('http://localhost/api/image/song?format=svg'),
      json: async () => ({
        song: 'Spasmodic',
        sessionToken: 'client-forged',
        externalCredentials: { apiUserId: 'injected' },
        auth: { token: 'injected' },
      }),
    } as unknown as NextRequest;

    const { POST } = await import('../route');
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://mock-upstream.test/api/v1/image/song?format=svg',
    );
    const forwardedBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(forwardedBody.song).toBe('Spasmodic');
    expect(forwardedBody.sessionToken).toBe('server-session-token');
    expect(forwardedBody.externalCredentials).toBeUndefined();
    expect(forwardedBody.auth).toBeUndefined();
  });
});
