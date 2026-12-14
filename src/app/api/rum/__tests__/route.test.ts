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
    const res = await POST({
      headers: new Headers({
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.11',
        'user-agent': 'Vitest',
      }),
      json: async () => ({
        name: 'LCP',
        value: 1200,
        rating: 'good',
        path: '/',
      }),
    } as never);

    expect(res.status).toBe(204);
    expect(sharedLog.info).toHaveBeenCalledWith(
      'web-vitals',
      expect.objectContaining({ name: 'LCP', value: 1200 }),
    );
    expect(sharedLog.flush).not.toHaveBeenCalled();
  });

  it('drops rate-limited requests before reading JSON', async () => {
    const jsonSpy = vi.fn(async () => ({ name: 'LCP', value: 100 }));
    for (let i = 0; i < 60; i += 1) {
      await POST({
        headers: new Headers({ 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.222' }),
        json: async () => ({ name: 'LCP', value: 100 }),
      } as never);
    }

    const blocked = await POST({
      headers: new Headers({ 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.222' }),
      json: jsonSpy,
    } as never);

    expect(blocked.status).toBe(204);
    expect(jsonSpy).not.toHaveBeenCalled();
  });
});
