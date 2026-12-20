import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

const createReq = (url: string) =>
  ({
    nextUrl: new URL(url),
  }) as unknown as NextRequest;

describe('GET /api/proxy/image', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses redirect: manual and cache: no-store, and sets public Cache-Control on 200 png', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png', ETag: '"abc"' },
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { GET } = await import('../route');
    const res = await GET(createReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/cover.png'));

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=604800, stale-while-revalidate=86400');
    expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe('manual');
    expect(fetchMock.mock.calls[0]?.[1]?.cache).toBe('no-store');
  });

  it('rejects image/svg+xml and cancels upstream body with no-store', async () => {
    const cancelMock = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Type': 'image/svg+xml; charset=utf-8' }),
      body: { cancel: cancelMock },
    })) as unknown as typeof fetch;

    const { GET } = await import('../route');
    const res = await GET(createReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/evil.svg'));

    expect(res.status).toBe(415);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it('cancels upstream body and returns no-store on non-ok response', async () => {
    const cancelMock = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 404,
      headers: new Headers(),
      body: { cancel: cancelMock },
    })) as unknown as typeof fetch;

    const { GET } = await import('../route');
    const res = await GET(createReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/missing.png'));

    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });

  it('maps upstream 3xx redirects to 502 without exposing Location', async () => {
    const cancelMock = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 302,
      headers: new Headers({ Location: 'https://evil.example/steal.png' }),
      body: { cancel: cancelMock },
    })) as unknown as typeof fetch;

    const { GET } = await import('../route');
    const res = await GET(createReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/redirect.png'));

    expect(res.status).toBe(502);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(cancelMock).toHaveBeenCalledTimes(1);
  });
});
