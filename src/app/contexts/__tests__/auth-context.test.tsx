// @vitest-environment jsdom

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthProvider, useAuth } from '../AuthContext';
import { AuthStorage } from '../../lib/storage/auth';

const { pathnameMock, routerMock } = vi.hoisted(() => ({
  pathnameMock: { current: '/' },
  // 真实的 useRouter() 在每次渲染返回同一个稳定对象，mock 必须与之一致：
  // 否则 useCallback([router]) 的依赖会在每次渲染都变，进而让 Context value 身份变化，
  // 把「软导航不该改变 value 身份」的断言误判为失败。
  routerMock: { replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  usePathname: () => pathnameMock.current,
}));

// Cap 客户端 mock：默认无 token（与 initCap 未调用时一致），
// 单个用例内可通过 getCapToken.mockResolvedValue 指定返回。
vi.mock('../../lib/cap/client', () => ({
  getCapToken: vi.fn().mockResolvedValue(undefined),
}));

// AgreementModal / SessionExpiredModal 均经 next/dynamic 懒加载：测试里不真正异步加载，
// 渲染为可探测标记，并按模块名区分，便于分别断言两个弹窗的显隐。
vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: (loader: () => Promise<unknown>) => {
    const testId = String(loader).includes('SessionExpiredModal') ? 'session-expired-modal' : 'dynamic-modal';
    const DynamicPlaceholder = (props: { onReLogin?: () => void; onDismiss?: () => void }) => (
      <div data-testid={testId}>
        {testId === 'session-expired-modal' && props.onReLogin && (
          <button onClick={props.onReLogin}>relogin</button>
        )}
      </div>
    );
    DynamicPlaceholder.displayName = `DynamicPlaceholder(${testId})`;
    return DynamicPlaceholder;
  },
}));

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const GUEST_PAYLOAD = { isAuthenticated: false, credential: null };
const AUTHED_PAYLOAD = {
  isAuthenticated: true,
  credential: { type: 'api', api_user_id: 'u1', timestamp: 0 },
  taptapVersion: 'cn',
  consentRequired: false,
};
const AUTHED_PAYLOAD_WITH_CONSENT = { ...AUTHED_PAYLOAD, consentRequired: true };

function AuthStateProbe() {
  const { isAuthenticated, isLoading, isSessionVerified, login } = useAuth();
  return (
    <div>
      <span data-testid="auth-state">
        {isLoading ? 'loading' : isAuthenticated ? 'authed' : 'guest'}
      </span>
      <span data-testid="session-verified">{isSessionVerified ? 'verified' : 'unverified'}</span>
      <button onClick={() => login({ type: 'api', api_user_id: 'u1', timestamp: 0 })}>login</button>
    </div>
  );
}

function FailingLoginProbe({ onError }: { onError: (error: unknown) => void }) {
  const { isAuthenticated, isLoading, login } = useAuth();
  return (
    <div>
      <span data-testid="auth-state">
        {isLoading ? 'loading' : isAuthenticated ? 'authed' : 'guest'}
      </span>
      <button
        onClick={() => {
          void login({ type: 'api', api_user_id: 'u1', timestamp: 0 }).catch(onError);
        }}
      >
        login-may-fail
      </button>
    </div>
  );
}

describe('AuthContext 登录缓存与异常弹窗', () => {
  beforeEach(() => {
    localStorage.clear();
    pathnameMock.current = '/';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('缓存已登录但会话无效时：清除缓存并弹出登录状态异常', async () => {
    AuthStorage.setCachedLogin(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(GUEST_PAYLOAD)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByTestId('session-expired-modal')).toBeTruthy();
    expect(AuthStorage.getCachedLogin()).toBe(false);
    expect(screen.getByTestId('auth-state').textContent).toBe('guest');
  });

  it('无缓存且会话无效时：不弹窗', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(GUEST_PAYLOAD)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('guest')).toBeTruthy();
    expect(screen.queryByTestId('session-expired-modal')).toBeNull();
  });

  it('缓存已登录且会话有效时：不弹窗', async () => {
    AuthStorage.setCachedLogin(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(AUTHED_PAYLOAD)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('authed')).toBeTruthy();
    expect(screen.queryByTestId('session-expired-modal')).toBeNull();
  });

  it('登录成功后写入登录缓存', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(GUEST_PAYLOAD))
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          credential: { type: 'api', api_user_id: 'u1', timestamp: 0 },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('guest')).toBeTruthy();
    expect(AuthStorage.getCachedLogin()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'login' }));

    expect(await screen.findByText('authed')).toBeTruthy();
    expect(AuthStorage.getCachedLogin()).toBe(true);
  });

  it('登录接口失败时：login 必须 reject，而不是把失败伪装成成功', async () => {
    // 回归用例：login 旧实现吞掉异常后正常 resolve，扫码组件据此渲染「正在跳转到首页…」，
    // 但 isAuthenticated 仍为 false，页面级跳转条件不成立，用户永久卡死。
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(GUEST_PAYLOAD))
      .mockResolvedValueOnce(
        jsonResponse({ success: false, message: '安全验证未完成，请刷新页面后重试', code: 'CAP_FAILED' }, 403),
      );
    vi.stubGlobal('fetch', fetchMock);

    const onError = vi.fn();
    render(
      <AuthProvider>
        <FailingLoginProbe onError={onError} />
      </AuthProvider>,
    );

    expect(await screen.findByText('guest')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'login-may-fail' }));

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect((onError.mock.calls[0][0] as Error).message).toBe('安全验证未完成，请刷新页面后重试');
    expect(screen.getByTestId('auth-state').textContent).toBe('guest');
    expect(AuthStorage.getCachedLogin()).toBe(false);
  });

  it('登录时未显式携带 capToken 也会自动附加 Cap token（手动/API/平台登录均可通过强制校验）', async () => {
    const { getCapToken } = await import('../../lib/cap/client');
    (getCapToken as ReturnType<typeof vi.fn>).mockResolvedValue('cap-token-abc');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(GUEST_PAYLOAD))
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          credential: { type: 'api', api_user_id: 'u1', timestamp: 0 },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('guest')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'login' }));

    expect(await screen.findByText('authed')).toBeTruthy();

    // 登录 POST 必须携带 capToken（CAP_SECRET_KEY 强制校验时缺失会被 403 CAP_FAILED 拒绝）
    const loginCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(loginCall[1].body as string)).toMatchObject({
      capToken: 'cap-token-abc',
    });
  });

  /**
   * 回归用例（P0-2）：/api/session 抽风（超时/网络错误/上游 5xx）不得被当成「未登录」。
   * 否则守卫会把用户踢到 /login，而 /login 又因本地缓存弹回 /dashboard，来回跳转。
   */
  it('会话状态接口 5xx 且存在登录缓存时：保留登录态、不弹异常弹窗、标记未确认', async () => {
    AuthStorage.setCachedLogin(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: '会话校验失败' }, 502)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByTestId('session-verified')).toBeTruthy();
    // 瞬时失败已重试耗尽后：仍是登录态（沿用缓存），但标记为未确认。
    expect(await screen.findByText('authed', undefined, { timeout: 4_000 })).toBeTruthy();
    expect(screen.getByTestId('session-verified').textContent).toBe('unverified');
    expect(screen.queryByTestId('session-expired-modal')).toBeNull();
    expect(AuthStorage.getCachedLogin()).toBe(true);
  });

  it('会话状态接口网络错误且存在登录缓存时：保留登录态、标记未确认', async () => {
    AuthStorage.setCachedLogin(true);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('authed', undefined, { timeout: 4_000 })).toBeTruthy();
    expect(screen.getByTestId('session-verified').textContent).toBe('unverified');
    expect(screen.queryByTestId('session-expired-modal')).toBeNull();
  });

  it('服务端权威判定未登录时：清除缓存并弹窗（保持原行为）', async () => {
    AuthStorage.setCachedLogin(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(GUEST_PAYLOAD)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('guest')).toBeTruthy();
    expect(screen.getByTestId('session-verified').textContent).toBe('verified');
    expect(await screen.findByTestId('session-expired-modal')).toBeTruthy();
    expect(AuthStorage.getCachedLogin()).toBe(false);
  });
});

describe('AuthContext 协议确认弹窗', () => {
  beforeEach(() => {
    localStorage.clear();
    pathnameMock.current = '/';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('协议版本落后时：非阅读页弹出协议确认', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(AUTHED_PAYLOAD_WITH_CONSENT)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('authed')).toBeTruthy();
    expect(screen.getByTestId('dynamic-modal')).toBeTruthy();
  });

  it.each(['/agreement', '/privacy'])('协议版本落后时：%s 阅读页不弹协议确认', async (readPath) => {
    pathnameMock.current = readPath;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(AUTHED_PAYLOAD_WITH_CONSENT)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('authed')).toBeTruthy();
    expect(screen.queryByTestId('dynamic-modal')).toBeNull();
  });

  it('在阅读页读完协议后：离开页面时恢复协议确认拦截', async () => {
    pathnameMock.current = '/agreement';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(AUTHED_PAYLOAD_WITH_CONSENT)));

    const { rerender } = render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('authed')).toBeTruthy();
    expect(screen.queryByTestId('dynamic-modal')).toBeNull();

    // 模拟用户从阅读页导航到其他页面
    pathnameMock.current = '/';
    rerender(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    expect(screen.getByTestId('dynamic-modal')).toBeTruthy();
  });
});

describe('AuthContext value 身份稳定性', () => {
  beforeEach(() => {
    localStorage.clear();
    pathnameMock.current = '/';
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('软导航（pathname 变化）不改变 value 身份，避免消费者全量重渲染', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(GUEST_PAYLOAD)));

    const seen: unknown[] = [];
    function ValueProbe() {
      const value = useAuth();
      seen.push(value);
      return <span data-testid="value-probe">{value.isLoading ? 'loading' : 'ready'}</span>;
    }

    const { rerender } = render(
      <AuthProvider>
        <ValueProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('ready')).toBeTruthy();
    const identityBeforeNavigation = seen[seen.length - 1];

    // 模拟软导航：AuthProvider 会重渲染，但 value 身份应保持不变
    pathnameMock.current = '/dashboard';
    rerender(
      <AuthProvider>
        <ValueProbe />
      </AuthProvider>,
    );

    expect(seen[seen.length - 1]).toBe(identityBeforeNavigation);
  });
});

describe('AuthContext 弹窗关闭与登录页跳转防重入', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    pathnameMock.current = '/';
    routerMock.replace.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('点击 SessionExpiredModal 重新登录按钮时关闭弹窗并跳转 /login', async () => {
    AuthStorage.setCachedLogin(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(GUEST_PAYLOAD)));

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    const modal = await screen.findByTestId('session-expired-modal');
    expect(modal).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'relogin' }));

    await waitFor(() => {
      expect(screen.queryByTestId('session-expired-modal')).toBeNull();
    });
    expect(routerMock.replace).toHaveBeenCalledWith('/login');
  });

  it('在 /login 页面调用 login 时不抢占跳转，保留 postLoginRedirect 给 LoginPage', async () => {
    pathnameMock.current = '/login';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/session/status')) {
          return jsonResponse(GUEST_PAYLOAD);
        }
        if (url.includes('/api/session/login')) {
          return jsonResponse({ success: true, ...AUTHED_PAYLOAD, consentRequired: false });
        }
        if (url.includes('/api/health')) {
          return jsonResponse({ status: 'ok' });
        }
        return jsonResponse({});
      }),
    );

    render(
      <AuthProvider>
        <AuthStateProbe />
      </AuthProvider>,
    );

    await screen.findByText('guest');
    fireEvent.click(screen.getByRole('button', { name: 'login' }));

    await waitFor(() => {
      expect(screen.getByTestId('auth-state').textContent).toBe('authed');
    });
    expect(routerMock.replace).not.toHaveBeenCalled();
  });
});
