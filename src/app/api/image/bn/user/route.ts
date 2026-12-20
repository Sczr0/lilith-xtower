import { NextRequest, NextResponse } from 'next/server';

import { resolveClientIpFromHeaders, slidingWindowAllow } from '@/app/lib/api/rateLimit';
import { createSemaphore, SemaphoreQueueFullError } from '@/app/lib/api/upstreamSemaphore';
import { getSeekendApiBaseUrl } from '@/app/lib/auth/upstream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 30_000;
const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MAX_BODY_CHARS = 64 * 1024;
const upstreamGate = createSemaphore(2, { maxQueue: 8 });

function jsonError(message: string, status: number) {
  return NextResponse.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** 公开自报成绩渲染：限流 + 并发闸，避免绕过鉴权路由的上游渲染保护。 */
export async function POST(req: NextRequest) {
  const ip = resolveClientIpFromHeaders(req.headers);
  if (!slidingWindowAllow(`image-bn-user:${ip}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS)) {
    return jsonError('请求过于频繁，请稍后重试', 429);
  }

  const contentType = req.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return jsonError('请求格式无效', 415);
  }

  const contentLength = Number(req.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_CHARS) {
    return jsonError('请求体过大', 413);
  }
  const rawText = await req.text().catch(() => '');
  if (rawText.length > MAX_BODY_CHARS) {
    return jsonError('请求体过大', 413);
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawText);
  } catch {
    return jsonError('请求体不是有效 JSON', 400);
  }
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return jsonError('请求体格式无效', 400);
  }

  const upstream = `${getSeekendApiBaseUrl()}/image/bn/user${req.nextUrl.search}`;
  try {
    const res = await upstreamGate.run(
      () => {
        const timeoutSignal = AbortSignal.timeout(TIMEOUT_MS);
        const signal = req.signal ? AbortSignal.any([req.signal, timeoutSignal]) : timeoutSignal;
        return fetch(upstream, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: '*/*',
            'X-Forwarded-By': 'PhigrosQuery',
          },
          body: rawText,
          cache: 'no-store',
          redirect: 'manual',
          signal,
        });
      },
      { signal: req.signal },
    );

    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel();
      return jsonError('图片服务暂不可用', 502);
    }

    if (!res.ok) {
      const raw = await res.text();
      return new NextResponse(raw, {
        status: res.status,
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': res.headers.get('content-type') || 'application/json; charset=utf-8',
        },
      });
    }

    const headers = new Headers();
    headers.set('Cache-Control', 'no-store');
    headers.set('Content-Type', res.headers.get('content-type') || 'application/octet-stream');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
    return new NextResponse(res.body, { status: 200, headers });
  } catch (error) {
    if (error instanceof SemaphoreQueueFullError) {
      return jsonError('服务器繁忙，请稍后重试', 503);
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    const isTimeout = /aborted|abort/i.test(message);
    return jsonError(isTimeout ? '请求超时，请稍后重试' : '请求失败，请稍后重试', isTimeout ? 504 : 502);
  }
}
