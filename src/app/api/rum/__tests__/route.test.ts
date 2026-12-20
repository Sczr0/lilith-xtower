import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sharedLog, loggerCtorMock } = vi.hoisted(() => {
  const sharedLog = { info: vi.fn(), flush: vi.fn().mockResolvedValue(undefined) };
  const loggerCtorMock = vi.fn(function () { return sharedLog; });
  return { sharedLog, loggerCtorMock };
});

vi.mock('next-axiom', () => ({
  Logger: loggerCtorMock,
}));

import { POST } from '../route';

describe('POST /api/rum', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses module-scoped Logger without per-request flush', async () => {
    const body = {
      name: 'LCP',
      value: 1200,
      rating: 'good',
      path: '/',
    };
    const res = await POST({
      headers: new Headers({
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.11',
        'user-agent': 'Vitest',
      }),
      text: async () => JSON.stringify(body),
    } as never);

    expect(res.status).toBe(204);
    expect(sharedLog.info).toHaveBeenCalledWith(
      'web-vitals',
      expect.objectContaining({ name: 'LCP', value: 1200 }),
    );
    expect(sharedLog.flush).not.toHaveBeenCalled();
    expect(loggerCtorMock).not.toHaveBeenCalled();
  });

  it('drops rate-limited requests before reading JSON', async () => {
    const textSpy = vi.fn(async () => JSON.stringify({ name: 'LCP', value: 100 }));
    for (let i = 0; i < 60; i += 1) {
      await POST({
        headers: new Headers({ 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.222' }),
        text: async () => JSON.stringify({ name: 'LCP', value: 100 }),
      } as never);
    }
    expect(sharedLog.info).toHaveBeenCalledTimes(60);

    const blocked = await POST({
      headers: new Headers({ 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.222' }),
      text: textSpy,
    } as never);

    expect(blocked.status).toBe(204);
    expect(textSpy).not.toHaveBeenCalled();
    expect(sharedLog.info).toHaveBeenCalledTimes(60);
    expect(loggerCtorMock).not.toHaveBeenCalled();
  });

  it('rejects oversized JSON bodies with 413', async () => {
    const res = await POST({
      headers: new Headers({ 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.223' }),
      text: async () => 'x'.repeat(70 * 1024),
    } as never);

    expect(res.status).toBe(413);
    expect(sharedLog.info).not.toHaveBeenCalled();
  });
});
