import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const UPSTREAM = 'https://mock-upstream.test';

const createPostRequest = (pathname: string, body = '{}') =>
  ({
    method: 'POST',
    headers: new Headers({ 'content-type': 'application/json', accept: 'application/json' }),
    nextUrl: new URL(`http://localhost/api/unified/${pathname}`),
    text: async () => body,
  }) as unknown as NextRequest;

const routeContext = (path: string[]) => ({ params: Promise.resolve({ path }) });

describe('unified API proxy route', () => {
  beforeEach(() => {
    vi.resetModules();
    delete process.env.UNIFIED_API_ALLOWED_PREFIXES;
    process.env.UNIFIED_API_BASE_URL = UPSTREAM;
    process.env.UNIFIED_API_LOCAL_PROBE = '0';
  });

  afterEach(() => {
    delete process.env.UNIFIED_API_ALLOWED_PREFIXES;
    delete process.env.UNIFIED_API_BASE_URL;
    delete process.env.UNIFIED_API_LOCAL_PROBE;
    vi.restoreAllMocks();
  });

  it('allows whitelisted prefixes like bind and get/playerIdList', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { POST } = await import('../route');
    const res1 = await POST(createPostRequest('bind'), routeContext(['bind']));
    const res2 = await POST(createPostRequest('get/playerIdList'), routeContext(['get', 'playerIdList']));

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${UPSTREAM}/bind`);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(`${UPSTREAM}/get/playerIdList`);
    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe('manual');
  });

  it('rejects non-whitelisted paths and path traversal with 404', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { POST } = await import('../route');
    const res1 = await POST(createPostRequest('admin/users'), routeContext(['admin', 'users']));
    const res2 = await POST(createPostRequest('get/../admin'), routeContext(['get', '..', 'admin']));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res1.status).toBe(404);
    expect(res2.status).toBe(404);
  });
});
