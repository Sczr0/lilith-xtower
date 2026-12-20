import { NextRequest } from 'next/server';
import { resolveUnifiedApiUpstreamBaseUrl } from '../upstream';

// 需要服务端代理以绕过浏览器 CORS/CSP，并避免在客户端直连第三方域名
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 15_000;

const DEFAULT_ALLOWED_PREFIXES = ['bind', 'unbind', 'setapitoken', 'token', 'get'] as const;

function parseAllowedPrefixes(): Set<string> {
  const raw = (process.env.UNIFIED_API_ALLOWED_PREFIXES ?? '').trim();
  const prefixes = raw
    .split(',')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  const merged = prefixes.length ? prefixes : Array.from(DEFAULT_ALLOWED_PREFIXES);
  return new Set(merged);
}

const ALLOWED_PREFIXES = parseAllowedPrefixes();

function isAllowedUnifiedPath(pathParts: string[]): boolean {
  let first = '';
  let firstResolved = false;
  for (const part of pathParts) {
    if (part === '.' || part === '..') return false;
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      if (code === 47 || code === 92 || code === 0) return false;
    }
    if (!firstResolved && part) {
      first = part.toLowerCase();
      firstResolved = true;
    }
  }
  return ALLOWED_PREFIXES.has(first);
}

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  return proxyToUnifiedApi(req, path);
}

export async function POST(req: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  return proxyToUnifiedApi(req, path);
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  return proxyToUnifiedApi(req, path);
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  return proxyToUnifiedApi(req, path);
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const { path } = await context.params;
  return proxyToUnifiedApi(req, path);
}

function buildUpstreamUrl(baseUrl: string, pathParts: string[], search: string): string {
  let safe = '';
  for (const part of pathParts) {
    if (typeof part !== 'string' || part.length === 0) continue;
    safe = safe ? `${safe}/${encodeURIComponent(part)}` : encodeURIComponent(part);
  }
  return `${baseUrl}/${safe}${search}`;
}

type BaseUrlInfo = { joinable: boolean };
let cachedBaseInfo: { baseUrl: string; info: BaseUrlInfo } | null = null;
let cachedContentType = '';
let cachedResponseHeaders: Headers | null = null;

function resolveBaseInfo(baseUrl: string): BaseUrlInfo {
  if (cachedBaseInfo?.baseUrl === baseUrl) return cachedBaseInfo.info;
  const pathname = new URL(baseUrl).pathname.replace(/\/+$/, '');
  // 基址含查询串/片段或拼接后脱离基路径时拒绝
  const joinable =
    !baseUrl.includes('?') &&
    !baseUrl.includes('#') &&
    new URL(`${baseUrl}/x`).pathname.startsWith(`${pathname}/`);
  const info = { joinable };
  cachedBaseInfo = { baseUrl, info };
  return info;
}

async function proxyToUnifiedApi(req: NextRequest, pathParts: string[]) {
  if (!isAllowedUnifiedPath(pathParts)) {
    return Response.json(
      { error: 'Not Found' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const resolvedBaseUrl = resolveUnifiedApiUpstreamBaseUrl(req);
  const upstreamBaseUrl = typeof resolvedBaseUrl === 'string' ? resolvedBaseUrl : await resolvedBaseUrl;
  if (!resolveBaseInfo(upstreamBaseUrl).joinable) {
    return Response.json(
      { error: 'Not Found' },
      { status: 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const upstream = buildUpstreamUrl(upstreamBaseUrl, pathParts, req.nextUrl.search);
  const method = req.method.toUpperCase();

  try {
    const reqHeaders = req.headers;
    const contentType = reqHeaders.get('content-type') || 'application/json';
    const accept = reqHeaders.get('accept') || 'application/json';

    const headers: Record<string, string> = {
      Accept: accept,
      'Content-Type': contentType,
      // 标记为站点代理请求，便于上游排查
      'X-Forwarded-By': 'PhigrosQuery',
    };

    const body =
      method === 'GET' || method === 'HEAD'
        ? undefined
        : await req.text().catch(() => undefined);

    const res = await fetch(upstream, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel();
      return new Response(null, {
        status: res.status,
        headers: {
          'Cache-Control': 'no-store',
        },
      });
    }

    const resContentType = res.headers.get('content-type') || 'application/json; charset=utf-8';

    // 流式透传上游响应体，避免大 body 整体读入内存。
    // 超时用 AbortSignal.timeout：它由运行时自动回收，且覆盖到 body 传输结束，
    // 不会像手工 setTimeout + finally clearTimeout 那样在响应体传完前就解除超时保护。
    if (resContentType !== cachedContentType || cachedResponseHeaders === null) {
      cachedContentType = resContentType;
      cachedResponseHeaders = new Headers({
        'Content-Type': resContentType,
        'Cache-Control': 'no-store',
      });
    }
    return new Response(res.body, {
      status: res.status,
      headers: cachedResponseHeaders,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    const isTimeout = /aborted|abort/i.test(message);
    return Response.json(
      { error: isTimeout ? '联合API请求超时，请稍后重试' : `联合API请求失败：${message}` },
      { status: isTimeout ? 504 : 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
