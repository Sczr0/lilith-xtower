import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UPSTREAM_HEALTH_URL = 'https://seekend.xtower.site/health';
const TIMEOUT_MS = 10_000;
const NO_STORE = 'no-store, no-cache, must-revalidate';

/** 健康检查仅探测上游存活，不转发客户端 Cookie/Authorization。 */
export async function GET(request: NextRequest) {
  try {
    const accept = request.headers.get('accept') || 'application/json';
    const res = await fetch(UPSTREAM_HEALTH_URL, {
      method: 'GET',
      headers: { Accept: accept, 'X-Forwarded-By': 'PhigrosQuery' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel();
      return NextResponse.json(
        { status: 'error', message: '上游健康检查返回重定向' },
        { status: 502, headers: { 'Cache-Control': NO_STORE } },
      );
    }

    const body = await res.arrayBuffer();
    return new NextResponse(body, {
      status: res.status,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/json; charset=utf-8',
        'Cache-Control': NO_STORE,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    const isTimeout = /aborted|abort/i.test(message);
    return NextResponse.json(
      { status: 'error', message: isTimeout ? '健康检查超时' : '健康检查失败' },
      { status: isTimeout ? 504 : 502, headers: { 'Cache-Control': NO_STORE } },
    );
  }
}
