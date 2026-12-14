const USER_ID_ENDPOINT = '/api/auth/user-id';
const DEFAULT_TIMEOUT_MS = 3_000;

function readString(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object') return null;
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/**
 * 通过本站鉴权代理获取当前登录用户的站内 userId（即排行榜 user_hash）。
 *
 * 说明：封禁拦截只作用于业务接口，/api/auth/user-id 仍可用；调用方需在清除
 * 服务端会话前请求，否则代理会返回 401。
 */
export async function fetchSiteUserId(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(USER_ID_ENDPOINT, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
      signal: controller.signal,
    });

    const text = await res.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      // 非 JSON 响应按缺少字段处理
    }

    if (!res.ok) {
      const message = readString(payload, 'message') ?? readString(payload, 'detail');
      throw new Error(message ?? `请求失败（${res.status}）`);
    }

    const userId = readString(payload, 'userId');
    if (!userId) throw new Error('返回格式异常：缺少 userId');
    return userId;
  } finally {
    clearTimeout(timer);
  }
}
