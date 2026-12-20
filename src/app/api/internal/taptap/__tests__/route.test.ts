import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { resetRateLimitForTest } from '@/app/lib/api/rateLimit';

function makeRequest(ip: string) {
  return new NextRequest('http://localhost/api/internal/taptap', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ action: 'device_code', version: 'cn' }),
  });
}

describe('POST /api/internal/taptap', () => {
  afterEach(() => {
    resetRateLimitForTest();
    vi.restoreAllMocks();
  });

  it('rate limits device_code per client IP before calling upstream', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ qrId: 'qr-1', verificationUrl: 'https://accounts.taptap.cn/device' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const { POST } = await import('../route');

    const ip = '203.0.113.77';
    for (let index = 0; index < 30; index += 1) {
      const res = await POST(makeRequest(ip));
      expect(res.status).toBe(200);
    }
    expect(fetchMock).toHaveBeenCalledTimes(30);

    const limited = await POST(makeRequest(ip));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: '请求过于频繁，请稍后重试' });
    expect(fetchMock).toHaveBeenCalledTimes(30);
  });
});
