import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/app/lib/auth/authRequest', () => ({
  buildAuthRequestBody: vi.fn(),
}));

vi.mock('@/app/lib/auth/credentialSummary', () => ({
  toCredentialSummary: vi.fn(),
}));

vi.mock('@/app/lib/auth/session', () => ({
  ensureAuthSessionKey: vi.fn((s: { sessionKey?: string }) => {
    if (!s.sessionKey) s.sessionKey = 'new-session-key';
    return s.sessionKey;
  }),
  getAuthSession: vi.fn(),
  getAuthSessionTtlMs: vi.fn(() => 604800000),
  getSessionRevocationKey: vi.fn((s: { sessionKey?: string }) => (s.sessionKey ? `sid:${s.sessionKey}` : null)),
}));

vi.mock('@/app/lib/auth/sessionRevocation', () => ({
  revokeAuthSession: vi.fn(),
}));

vi.mock('@/app/lib/auth/upstream', () => ({
  getSeekendApiBaseUrl: vi.fn(),
}));

vi.mock('@/app/lib/auth/phi-session', () => ({
  exchangeBackendToken: vi.fn(),
}));

import { buildAuthRequestBody } from '@/app/lib/auth/authRequest';
import { ensureAuthSessionKey, getAuthSession } from '@/app/lib/auth/session';
import { revokeAuthSession } from '@/app/lib/auth/sessionRevocation';
import { exchangeBackendToken } from '@/app/lib/auth/phi-session';
import { getSeekendApiBaseUrl } from '@/app/lib/auth/upstream';
import { resetRateLimitForTest } from '@/app/lib/api/rateLimit';
import { POST } from '../route';

describe('api/session/login', () => {
  const mockBuildAuthRequestBody = vi.mocked(buildAuthRequestBody);
  const mockGetAuthSession = vi.mocked(getAuthSession);
  const mockEnsureAuthSessionKey = vi.mocked(ensureAuthSessionKey);
  const mockGetSeekendApiBaseUrl = vi.mocked(getSeekendApiBaseUrl);
  const mockExchangeBackendToken = vi.mocked(exchangeBackendToken);

  const mockRevokeAuthSession = vi.mocked(revokeAuthSession);

  beforeEach(() => {
    mockBuildAuthRequestBody.mockReset();
    mockGetAuthSession.mockReset();
    mockEnsureAuthSessionKey.mockClear();
    mockRevokeAuthSession.mockReset();
    mockGetSeekendApiBaseUrl.mockReset();
    mockExchangeBackendToken.mockReset();

    mockBuildAuthRequestBody.mockReturnValue({} as never);
    mockGetSeekendApiBaseUrl.mockReturnValue('https://upstream.example');
    mockExchangeBackendToken.mockResolvedValue({ accessToken: 'backend-token', expiresIn: 3600, tokenType: 'Bearer' });
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch;
  });

  it('passes through 403 FORBIDDEN with code for global-ban detection', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ code: 'FORBIDDEN', detail: '管理员自定义封禁文案' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch;

    const request = {
      headers: new Headers({ 'content-type': 'application/json' }),
      json: vi.fn().mockResolvedValue({
        credential: { type: 'session', token: 'token', timestamp: Date.now() },
        taptapVersion: 'cn',
      }),
    };

    const response = await POST(request as never);
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
    // 说明：上游 detail 不再回显，仅透传受控错误码与固定文案
    expect(body.detail).toBeUndefined();
    expect(body.message).toBe('用户已被全局封禁');
    expect(mockGetAuthSession).not.toHaveBeenCalled();
  });

  it('does not treat 403 without FORBIDDEN code as global ban', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: '用户已被全局封禁' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as unknown as typeof fetch;

    const request = {
      headers: new Headers({ 'content-type': 'application/json' }),
      json: vi.fn().mockResolvedValue({
        credential: { type: 'session', token: 'token', timestamp: Date.now() },
        taptapVersion: 'cn',
      }),
    };

    const response = await POST(request as never);
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.code).toBeUndefined();
    // 说明：上游 detail 不再回显，统一使用受控文案
    expect(body.message).toBe('登录凭证已过期或无效，请重新登录');
  });

  it('rate limits login attempts per client IP before parsing body', async () => {
    resetRateLimitForTest();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const makeRequest = () => ({
      headers: new Headers({ 'content-type': 'text/plain', 'x-forwarded-for': '203.0.113.88' }),
      json: vi.fn(),
    });

    for (let index = 0; index < 30; index += 1) {
      const response = await POST(makeRequest() as never);
      expect(response.status).toBe(415);
    }
    const limited = await POST(makeRequest() as never);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects non-JSON form posts before touching upstream', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const request = {
      headers: new Headers({ 'content-type': 'text/plain' }),
      json: vi.fn(),
    };

    const response = await POST(request as never);
    expect(response.status).toBe(415);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clears previous account backendAccessToken/consent, rotates sessionKey, and cancels upstream body on success', async () => {
    const cancelMock = vi.fn(async () => {});
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      body: { cancel: cancelMock },
    })) as unknown as typeof fetch;

    const save = vi.fn(async () => {});
    const existingSession: Record<string, unknown> = {
      sessionKey: 'old-session-key',
      credential: { type: 'session', token: 'old-user', timestamp: 1 },
      backendAccessToken: 'old-user-backend-token',
      backendExpAt: Date.now() + 10_000,
      acceptedAgreementVersion: '2026-01-01',
      acceptedPrivacyVersion: '2026-01-01',
      acceptedAt: 123,
      save,
    };
    mockGetAuthSession.mockResolvedValue(existingSession as never);
    // 新账号 token exchange 失败返回 null
    mockExchangeBackendToken.mockResolvedValue(null);

    const request = {
      headers: new Headers({ 'content-type': 'application/json' }),
      json: vi.fn().mockResolvedValue({
        credential: { type: 'session', token: 'new-user-token', timestamp: Date.now() },
        taptapVersion: 'cn',
      }),
    };

    const response = await POST(request as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(mockRevokeAuthSession).toHaveBeenCalledWith('sid:old-session-key', 604800000);
    expect(existingSession.sessionKey).toBe('new-session-key');
    expect(existingSession.backendAccessToken).toBeUndefined();
    expect(existingSession.backendExpAt).toBeUndefined();
    expect(existingSession.acceptedAgreementVersion).toBeUndefined();
    expect(existingSession.acceptedPrivacyVersion).toBeUndefined();
    expect(existingSession.acceptedAt).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
