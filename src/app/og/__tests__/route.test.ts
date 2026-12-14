import { beforeEach, describe, expect, it, vi } from 'vitest';

const { imageResponseMock } = vi.hoisted(() => ({
  imageResponseMock: vi.fn(),
}));

vi.mock('next/og', () => ({
  ImageResponse: function MockImageResponse(...args: unknown[]) {
    return imageResponseMock(...args);
  },
}));

describe('GET /og', () => {
  beforeEach(() => {
    vi.resetModules();
    imageResponseMock.mockReset();
  });

  it('returns cached PNG response for valid requests', async () => {
    imageResponseMock.mockImplementation(
      () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }),
    );

    const { GET } = await import('../route');
    const req = new Request('http://localhost/og?title=Hello', {
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });

    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe(
      'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800',
    );
  });

  it('returns 503 when og rendering semaphore queue overflows', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    imageResponseMock.mockImplementation(() => ({
      arrayBuffer: async () => {
        await gate;
        return new ArrayBuffer(4);
      },
    }));

    const { GET } = await import('../route');
    // maxConcurrent = 2, maxQueue = 8 -> 10 in-flight/queued, 11th rejects with 503
    const requests = Array.from({ length: 11 }, (_, i) =>
      GET(
        new Request(`http://localhost/og?title=${i}`, {
          headers: { 'x-forwarded-for': `198.51.100.${i + 1}` },
        }),
      ),
    );

    const overflowRes = await requests[10]!;
    expect(overflowRes.status).toBe(503);
    expect(overflowRes.headers.get('cache-control')).toBe('no-store');

    release();
    const settled = await Promise.all(requests.slice(0, 10));
    expect(settled.every((r) => r.status === 200)).toBe(true);
  });

  it('rate limits excessive requests from the same IP with 429', async () => {
    imageResponseMock.mockImplementation(
      () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    );

    const { GET } = await import('../route');
    for (let i = 0; i < 30; i += 1) {
      const res = await GET(
        new Request('http://localhost/og?title=spam', {
          headers: { 'x-forwarded-for': '203.0.113.99' },
        }),
      );
      expect(res.status).toBe(200);
    }

    const blocked = await GET(
      new Request('http://localhost/og?title=spam', {
        headers: { 'x-forwarded-for': '203.0.113.99' },
      }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('cache-control')).toBe('no-store');
  });
});
