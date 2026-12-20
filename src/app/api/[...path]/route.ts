import { NextRequest } from 'next/server';

import { computeWeakEtag, isEtagFresh } from '@/app/lib/utils/httpCache';
import { filterOutSiteOwnedCookies, sanitizeUpstreamSetCookie } from '@/app/lib/utils/proxyCookies';
import { SITE_OWNED_COOKIE_NAMES } from '@/app/lib/constants/cookies';
import {
  matchPublicGetCache,
  UpstreamPassthroughError,
  type PublicProxyCacheEntry,
  type PublicProxyCacheInstance,
  type PublicProxyCacheRule,
} from '@/app/lib/api/publicProxyCache';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UPSTREAM_BASE = (process.env.UNIFIED_API_BASE_URL || 'https://seekend.xtower.site').replace(/\/+$/, '');

const TIMEOUT_MS = 15_000;

/**
 * 代理路径前缀白名单（纵深防御）：
 * 仅转发本站前端明确依赖的上游前缀，未列入的 /api/* 一律 404，
 * 避免 catch-all 路由成为上游任意端点的公开代理面。
 * 可通过环境变量 API_PROXY_ALLOWED_PREFIXES 扩展（逗号分隔）。
 */
const DEFAULT_ALLOWED_PREFIXES = ['auth', 'developer', 'leaderboard', 'public', 'image', 'songs', 'verify'] as const;

function parseAllowedPrefixes(): Set<string> {
  const raw = (process.env.API_PROXY_ALLOWED_PREFIXES ?? '').trim();
  const prefixes = raw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const merged = prefixes.length ? prefixes : Array.from(DEFAULT_ALLOWED_PREFIXES);
  return new Set(merged);
}

const ALLOWED_PREFIXES = parseAllowedPrefixes();

type RouteContext = { params: Promise<{ path: string[] }> };


function buildUpstream(pathParts: string[], search: string): string {
  let safe = '';
  for (const part of pathParts) {
    if (!part) continue;
    safe = safe ? `${safe}/${encodeURIComponent(part)}` : encodeURIComponent(part);
  }
  return `${UPSTREAM_BASE}/api/v1/${safe}${search}`;
}

let upstreamBaseAllowsProxy: boolean | null = null;

function isAllowedProxyPath(pathParts: string[]): boolean {
  for (const part of pathParts) {
    if (part === '.' || part === '..') return false;
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      if (code === 47 || code === 92 || code === 0) return false;
    }
  }
  const first = pathParts[0]?.toLowerCase() ?? '';
  if (!ALLOWED_PREFIXES.has(first)) return false;
  if (upstreamBaseAllowsProxy === null) {
    try {
      const basePathname = new URL(UPSTREAM_BASE).pathname;
      upstreamBaseAllowsProxy =
        basePathname === '/' || basePathname === '/api/v1' || basePathname.startsWith('/api/v1/');
    } catch {
      upstreamBaseAllowsProxy = false;
    }
  }
  return upstreamBaseAllowsProxy;
}

function notFound() {
  return Response.json(
    { error: 'Not Found' },
    { status: 404, headers: { 'Cache-Control': 'private, no-store' } },
  );
}

export async function GET(req: NextRequest, ctx: RouteContext) {
  return handleProxy(req, await ctx.params);
}

export async function POST(req: NextRequest, ctx: RouteContext) {
  return handleProxy(req, await ctx.params);
}

export async function PUT(req: NextRequest, ctx: RouteContext) {
  return handleProxy(req, await ctx.params);
}

export async function PATCH(req: NextRequest, ctx: RouteContext) {
  return handleProxy(req, await ctx.params);
}

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  return handleProxy(req, await ctx.params);
}

const PUBLIC_NO_STORE = 'private, no-store, no-cache, max-age=0, must-revalidate';

function handleProxy(req: NextRequest, params: { path: string[] }): Response | Promise<Response> {
  if (!isAllowedProxyPath(params.path)) {
    return notFound();
  }

  // 公开只读 GET（排行榜 Top/按名次、公开档案、歌曲搜索）：
  // 源站内存缓存 + ETag/304 + 公开 Cache-Control；不转发 Cookie、不带 Vary。
  const publicGet = matchPublicGetCache(req.method, params.path);
  if (publicGet) {
    const nextUrl = req.nextUrl;
    const cacheKey = buildPublicCacheKey(nextUrl.pathname, nextUrl.search);
    const cached = publicGet.cache.peek(cacheKey);
    if (cached) return createPublicCacheResponse(req, cached, publicGet.rule);
    return proxyPublicGet(req, params.path, publicGet.rule, publicGet.cache, cacheKey);
  }

  return proxyPassthrough(req, params.path);
}

let cachedPassthroughType = '';
let cachedPassthroughHeaders: Headers | null = null;

async function proxyPassthrough(req: NextRequest, pathParts: string[]): Promise<Response> {
  const upstream = buildUpstream(pathParts, req.nextUrl.search);

  try {
    const reqHeaders = req.headers;
    const headers: Record<string, string> = {
      Accept: reqHeaders.get('accept') || 'application/json',
      'X-Forwarded-By': 'PhigrosQuery',
    };

    const contentType = reqHeaders.get('content-type');
    if (contentType) headers['Content-Type'] = contentType;

    // 安全：剔除站内自有 Cookie（会话/debug 放行等）后再转发，
    // 其余 Cookie（上游经由本站中转的会话）原样保留
    const cookie = reqHeaders.get('cookie');
    const forwardCookie = cookie ? filterOutSiteOwnedCookies(cookie, SITE_OWNED_COOKIE_NAMES) : '';
    if (forwardCookie) headers.Cookie = forwardCookie;

    const userAgent = reqHeaders.get('user-agent');
    if (userAgent) headers['User-Agent'] = userAgent;

    const method = req.method;
    const body = method === 'GET' || method === 'HEAD' ? undefined : await req.text().catch(() => undefined);

    const res = await fetch(upstream, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'manual',
    });

    const resHeaders = res.headers;
    const resContentType = resHeaders.get('content-type') || 'application/json; charset=utf-8';
    const location = resHeaders.get('location');
    const setCookies = resHeaders.getSetCookie();

    let responseHeaders: Headers | Record<string, string>;
    if (!location && setCookies.length === 0) {
      if (resContentType !== cachedPassthroughType || !cachedPassthroughHeaders) {
        cachedPassthroughType = resContentType;
        cachedPassthroughHeaders = new Headers({
          'Content-Type': resContentType,
          'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
          Vary: 'Cookie, Authorization',
        });
      }
      responseHeaders = cachedPassthroughHeaders;
    } else {
      const baseHeaders: Record<string, string> = {
        'Content-Type': resContentType,
        'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
        Vary: 'Cookie, Authorization',
      };
      if (location) baseHeaders.Location = location;

      responseHeaders = baseHeaders;
      if (setCookies.length > 0) {
        const headers = new Headers(baseHeaders);
        for (const value of setCookies) {
          // 安全：上游 Set-Cookie 落在本站域 —— 丢弃与站内 Cookie 同名的项（防覆盖
          // 会话状态），剥离 Domain 属性（收窄为 host-only），其余原样透传
          const sanitized = sanitizeUpstreamSetCookie(value, SITE_OWNED_COOKIE_NAMES);
          if (sanitized) headers.append('Set-Cookie', sanitized);
        }
        responseHeaders = headers;
      }
    }

    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel();
      return new Response(null, { status: res.status, headers: responseHeaders });
    }

    // 流式透传上游响应体：/api/save 等可能返回较大的云存档，避免整体读入内存。
    // 超时由 AbortSignal.timeout 覆盖到 body 传输结束（手工 setTimeout + finally
    // clearTimeout 会在响应体传完前就解除超时保护）。
    return new Response(res.body, { status: res.status, headers: responseHeaders });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    const isTimeout = /aborted|abort/i.test(message);
    return Response.json(
      { error: isTimeout ? 'API 请求超时，请稍后重试' : `API 请求失败：${message}` },
      {
        status: isTimeout ? 504 : 502,
        headers: {
          'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
          Vary: 'Cookie, Authorization',
        },
      },
    );
  }
}

/** 缓存 key 对查询参数排序归一，避免同义不同序的参数产生重复条目 */
function buildPublicCacheKey(pathname: string, search: string): string {
  if (!search) return pathname;
  if (search.indexOf('&', 1) === -1) return `${pathname}${search}`;
  const params = new URLSearchParams(search);
  params.sort();
  return `${pathname}?${params.toString()}`;
}

type CachedPublicEntry = PublicProxyCacheEntry & {
  headers?: Headers;
  responseInit?: ResponseInit;
  streamSource?: SingleChunkSource;
};

class SingleChunkSource {
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  start(controller: ReadableStreamDefaultController<Uint8Array>): void {
    controller.enqueue(this.bytes);
    controller.close();
  }
}

function createBodyStream(entry: CachedPublicEntry, bytes: Uint8Array): ReadableStream<Uint8Array> {
  entry.streamSource ??= new SingleChunkSource(bytes);
  return new ReadableStream<Uint8Array>(entry.streamSource);
}

function createPublicCacheResponse(
  req: NextRequest,
  entry: CachedPublicEntry,
  rule: PublicProxyCacheRule,
): Response {
  const cacheControl = rule.cacheControl || PUBLIC_NO_STORE;
  const ifNoneMatch = req.headers.get('if-none-match');

  if (ifNoneMatch && isEtagFresh(ifNoneMatch, entry.etag)) {
    return new Response(null, {
      status: 304,
      headers: { ETag: entry.etag, 'Cache-Control': cacheControl },
    });
  }

  let headers = entry.headers;
  if (!headers) {
    headers = new Headers({
      'Content-Type': entry.contentType,
      'Cache-Control': cacheControl,
      ETag: entry.etag,
    });
    entry.headers = headers;
  }

  const body =
    typeof entry.body === 'string' ? entry.body : createBodyStream(entry, entry.body);
  entry.responseInit ??= { status: entry.status, headers };
  return new Response(body, entry.responseInit);
}

async function proxyPublicGet(
  req: NextRequest,
  pathParts: string[],
  rule: PublicProxyCacheRule,
  cache: PublicProxyCacheInstance,
  cacheKey: string,
): Promise<Response> {
  try {
    const entry = await cache.get(cacheKey, async () => {
      const upstream = buildUpstream(pathParts, req.nextUrl.search);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        // 匿名请求：不带 Cookie/Authorization，上游返回的是公开视图，可安全共享缓存
        const res = await fetch(upstream, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'X-Forwarded-By': 'PhigrosQuery',
          },
          signal: controller.signal,
          cache: 'no-store',
        });

        const contentType = res.headers.get('content-type') || 'application/json; charset=utf-8';
        const bodyBytes = Buffer.from(await res.arrayBuffer());

        if (!res.ok) {
          // 非 2xx 不缓存，原样透传状态码与响应体
          throw new UpstreamPassthroughError(res.status, contentType, bodyBytes.toString('utf8'));
        }

        return { status: res.status, contentType, body: bodyBytes, etag: computeWeakEtag(bodyBytes) };
      } finally {
        clearTimeout(timeout);
      }
    });

    return createPublicCacheResponse(req, entry, rule);
  } catch (err) {
    if (err instanceof UpstreamPassthroughError) {
      return new Response(err.body, {
        status: err.status,
        headers: { 'Content-Type': err.contentType, 'Cache-Control': PUBLIC_NO_STORE },
      });
    }

    const message = err instanceof Error ? err.message : 'Unknown error';
    const isTimeout = /aborted|abort/i.test(message);
    return Response.json(
      { error: isTimeout ? 'API 请求超时，请稍后重试' : `API 请求失败：${message}` },
      {
        status: isTimeout ? 504 : 502,
        headers: { 'Cache-Control': PUBLIC_NO_STORE, Pragma: 'no-cache', Expires: '0' },
      },
    );
  }
}
