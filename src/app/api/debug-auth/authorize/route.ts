import { NextResponse } from 'next/server'
import { timingSafeEqual } from 'node:crypto'

import { resolveClientIpFromHeaders, slidingWindowAllow } from '@/app/lib/api/rateLimit'
import {
  DEBUG_AUTH_COOKIE_MAX_AGE_SECONDS,
  DEBUG_AUTH_COOKIE_NAME,
  signDebugAuthCookie,
} from '@/app/lib/auth/debugAuthCookie'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const RATE_LIMIT_MAX = 10
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000

type JsonResponse = { success: true } | { success: false; error: string }

/** 恒定时间字符串比较：长度不等时先短路，避免 timingSafeEqual 抛错。 */
function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ba.length !== bb.length) return false
  return timingSafeEqual(ba, bb)
}

function isDebugAuthEnabled(): boolean {
  // 说明：为避免误开启后被外部探测，生产环境需显式设置 DEBUG_AUTH_ENABLED=1 才允许启用。
  // 开发环境放宽限制，便于本地排障。
  return process.env.NODE_ENV !== 'production' || process.env.DEBUG_AUTH_ENABLED === '1'
}

function normalizeKey(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

async function readKeyFromRequest(request: Request): Promise<string> {
  const contentType = request.headers.get('content-type') || ''

  if (contentType.includes('application/json')) {
    const body = (await request.json().catch(() => null)) as unknown
    if (body && typeof body === 'object') {
      const key = (body as Record<string, unknown>).key
      return normalizeKey(key)
    }
    return ''
  }

  // 兼容 <form method="post"> 提交：避免 key 出现在 URL
  const form = await request.formData().catch(() => null)
  if (!form) return ''
  return normalizeKey(form.get('key'))
}

function resolveRequestOrigin(request: Request): string {
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  const host = forwardedHost || request.headers.get('host')?.trim()
  if (host) {
    const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
    const proto =
      forwardedProto === 'http' || forwardedProto === 'https'
        ? forwardedProto
        : new URL(request.url).protocol.replace(/:$/, '')
    try {
      return new URL(`${proto}://${host}`).origin
    } catch {
      // 回退到 request.url
    }
  }
  return new URL(request.url).origin
}

function safeRedirectUrl(request: Request): URL {
  // 说明：仅允许跳回 /debug-auth，避免 open redirect；优先使用转发头还原对外域名。
  return new URL('/debug-auth', resolveRequestOrigin(request))
}

export async function POST(request: Request) {
  // 安全：禁止任何缓存层缓存授权结果（包含 Set-Cookie）。
  const baseHeaders = { 'Cache-Control': 'no-store' }

  const enabled = isDebugAuthEnabled()
  const requiredKey = (process.env.DEBUG_AUTH_ACCESS_KEY || '').trim()
  if (!enabled || !requiredKey) {
    // 对外表现为 404，降低被探测的可见性
    return NextResponse.json({ success: false, error: 'Not Found' } satisfies JsonResponse, {
      status: 404,
      headers: baseHeaders,
    })
  }

  const accept = request.headers.get('accept') || ''
  const wantsHtml = accept.includes('text/html')

  const ip = resolveClientIpFromHeaders(request.headers)
  if (!slidingWindowAllow(`debug-auth:${ip}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS)) {
    if (wantsHtml) {
      const url = safeRedirectUrl(request)
      url.searchParams.set('auth', 'failed')
      return NextResponse.redirect(url, { status: 303, headers: baseHeaders })
    }
    return NextResponse.json({ success: false, error: 'Too Many Requests' } satisfies JsonResponse, {
      status: 429,
      headers: baseHeaders,
    })
  }

  const key = await readKeyFromRequest(request)
  const ok = safeEqual(key, requiredKey)

  if (!ok) {
    if (wantsHtml) {
      // 说明：失败时不回显原因，避免把“路由是否存在/是否启用”等信息暴露给外部探测。
      const url = safeRedirectUrl(request)
      url.searchParams.set('auth', 'failed')
      return NextResponse.redirect(url, { status: 303, headers: baseHeaders })
    }

    return NextResponse.json({ success: false, error: 'Unauthorized' } satisfies JsonResponse, {
      status: 401,
      headers: baseHeaders,
    })
  }

  const cookieValue = signDebugAuthCookie(requiredKey)

  if (wantsHtml) {
    const res = NextResponse.redirect(safeRedirectUrl(request), { status: 303, headers: baseHeaders })
    res.cookies.set(DEBUG_AUTH_COOKIE_NAME, cookieValue, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/debug-auth',
      maxAge: DEBUG_AUTH_COOKIE_MAX_AGE_SECONDS,
    })
    return res
  }

  const res = NextResponse.json({ success: true } satisfies JsonResponse, { headers: baseHeaders })
  res.cookies.set(DEBUG_AUTH_COOKIE_NAME, cookieValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/debug-auth',
    maxAge: DEBUG_AUTH_COOKIE_MAX_AGE_SECONDS,
  })
  return res
}

