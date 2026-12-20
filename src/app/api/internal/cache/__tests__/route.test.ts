import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/app/lib/content/agreement', () => ({ invalidateAgreementCache: vi.fn() }));
vi.mock('@/app/lib/content/parser', () => ({ invalidateContentCache: vi.fn() }));
vi.mock('@/app/lib/qa', () => ({ invalidateQACache: vi.fn() }));
vi.mock('@/app/lib/info/songInfo', () => ({ invalidateSongInfoCache: vi.fn() }));
vi.mock('@/app/lib/api/publicProxyCache', () => ({ clearPublicProxyCache: vi.fn() }));

import { POST } from '../route';

describe('POST /api/internal/cache', () => {
  const previousToken = process.env.CACHE_ADMIN_TOKEN;

  afterEach(() => {
    if (previousToken === undefined) delete process.env.CACHE_ADMIN_TOKEN;
    else process.env.CACHE_ADMIN_TOKEN = previousToken;
  });

  it('treats prototype keys as unknown tags', async () => {
    process.env.CACHE_ADMIN_TOKEN = 'test-token';
    const req = new NextRequest('http://localhost/api/internal/cache', {
      method: 'POST',
      headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
      body: JSON.stringify({ tags: ['constructor', '__proto__'] }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      results: [
        { target: 'tag:constructor', ok: false, error: 'unknown tag' },
        { target: 'tag:__proto__', ok: false, error: 'unknown tag' },
      ],
    });
  });
});
