import { describe, expect, it } from 'vitest';

import worker from '../src/index';
import type { Env } from '../src/flow';

function makeEnv(): Env {
  const tapFlow = {
    getByName: () => ({
      create: async () => undefined,
      status: async () => ({ res: { status: 'Pending' }, upstreamMs: 0, polled: false }),
    }),
  } as unknown as Env['TAP_FLOW'];
  return {
    TAP_FLOW: tapFlow,
    HANDLE_MODE: 'do',
    CN_FALLBACK_COUNTRIES: 'CN',
    PROXY_BASE: 'https://seekend.xtower.site/api/v1',
  };
}

function statusRequest(qrId: string, ip: string): Request {
  return new Request(`https://lilith.xtower.site/api/auth/qrcode/${qrId}/status`, {
    method: 'GET',
    headers: { 'cf-connecting-ip': ip },
  });
}

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

describe('taptap flow worker', () => {
  it('rejects unknown paths instead of proxying arbitrary endpoints', async () => {
    const res = await worker.fetch(
      new Request('https://lilith.xtower.site/api/other', { headers: { 'cf-connecting-ip': '203.0.113.10' } }),
      makeEnv(),
    );
    expect(res.status).toBe(404);
  });

  it('rejects non-UUID qrId in do mode before touching Durable Objects', async () => {
    const res = await worker.fetch(statusRequest('not-a-uuid', '203.0.113.11'), makeEnv());
    expect(res.status).toBe(400);
  });

  it('rate limits status polling per IP', async () => {
    const ip = '203.0.113.12';
    for (let index = 0; index < 240; index += 1) {
      const res = await worker.fetch(statusRequest(VALID_UUID, ip), makeEnv());
      expect(res.status).toBe(200);
    }
    const limited = await worker.fetch(statusRequest(VALID_UUID, ip), makeEnv());
    expect(limited.status).toBe(429);
  });
});
