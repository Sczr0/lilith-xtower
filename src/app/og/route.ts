import { ImageResponse } from 'next/og'
import React from 'react'

import { resolveClientIpFromHeaders, slidingWindowAllow } from '@/app/lib/api/rateLimit'
import { createSemaphore, SemaphoreQueueFullError } from '@/app/lib/api/upstreamSemaphore'

// 标题来自公开 query，仅用于文案渲染：截断以避免超长入参放大 satori 布局开销
const TITLE_MAX_LENGTH = 60

const OG_RATE_LIMIT = 30
const OG_RATE_WINDOW_MS = 60_000
const ogGate = createSemaphore(2, { maxQueue: 8 })

export async function GET(req: Request) {
  const ip = resolveClientIpFromHeaders(req.headers)
  if (!slidingWindowAllow(`og:${ip}`, OG_RATE_LIMIT, OG_RATE_WINDOW_MS)) {
    return new Response('Too Many Requests', {
      status: 429,
      headers: { 'Cache-Control': 'no-store' },
    })
  }

  const { searchParams } = new URL(req.url)
  const title = (searchParams.get('title') ?? 'Phigros Query').slice(0, TITLE_MAX_LENGTH)
  const style: React.CSSProperties = {
    width: '1200px',
    height: '630px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'linear-gradient(135deg, #0f172a, #1e293b)',
    color: 'white',
    fontSize: 72,
    fontWeight: 700,
    letterSpacing: '-0.02em',
    padding: '80px',
    textAlign: 'center',
  }

  try {
    const buf = await ogGate.run(
      async () => {
        const res = new ImageResponse(React.createElement('div', { style }, title), {
          width: 1200,
          height: 630,
        })
        return res.arrayBuffer()
      },
      { signal: req.signal },
    )

    // ImageResponse 每次都要跑一遍 satori + resvg 栅格化，同一标题的结果是确定性的：
    // 交给 CDN 缓存，避免社交抓取/页面预览每次命中源站 CPU。
    return new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800',
      },
    })
  } catch (error) {
    if (error instanceof SemaphoreQueueFullError) {
      return new Response('Service Unavailable', {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    return new Response('Service Unavailable', {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    })
  }
}
