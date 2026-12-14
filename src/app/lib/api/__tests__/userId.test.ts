import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchSiteUserId } from '../userId';

const USER_ID = 'a'.repeat(32);

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchSiteUserId', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns userId from the auth proxy', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ userId: USER_ID, userKind: 'session_token' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchSiteUserId()).resolves.toBe(USER_ID);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/user-id',
      expect.objectContaining({ method: 'POST', cache: 'no-store' }),
    );
  });

  it('surfaces the proxy error message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ message: '未登录' }, 401)));

    await expect(fetchSiteUserId()).rejects.toThrow('未登录');
  });

  it('rejects a successful response without userId', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({})));

    await expect(fetchSiteUserId()).rejects.toThrow('缺少 userId');
  });
});
