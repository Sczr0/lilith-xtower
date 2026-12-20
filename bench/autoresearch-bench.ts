import { performance } from 'node:perf_hooks';
import { NextRequest } from 'next/server';

(process.env as Record<string, string | undefined>).NODE_ENV = 'test';
process.env.UNIFIED_API_BASE_URL = 'https://bench-upstream.test';
process.env.UNIFIED_API_LOCAL_PROBE = '0';
delete process.env.API_PROXY_ALLOWED_PREFIXES;
delete process.env.UNIFIED_API_ALLOWED_PREFIXES;
delete process.env.IMAGE_PROXY_ALLOWED_HOSTS;
delete process.env.TRUSTED_CLIENT_IP_HEADER;
delete process.env.CAP_SECRET_KEY;
delete process.env.DEBUG_AUTH_ACCESS_KEY;
delete process.env.CACHE_ADMIN_TOKEN;

type FetchHandler = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

let fetchCalls = 0;
let fetchHandler: FetchHandler = async () => jsonResponse({ ok: true });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  fetchCalls += 1;
  return fetchHandler(input, init);
}) as typeof fetch;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

type MetricRow = { name: string; value: number };

const metrics: MetricRow[] = [];
const record = (name: string, value: number) => metrics.push({ name, value });

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function measureAsync(
  name: string,
  iterations: number,
  fn: (index: number) => Promise<void> | void,
  rounds = 7,
) {
  const warmups = Math.min(iterations, 100);
  for (let index = 0; index < warmups; index += 1) {
    await fn(index);
  }
  const samples: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    const start = performance.now();
    for (let index = 0; index < iterations; index += 1) {
      await fn(index);
    }
    samples.push(performance.now() - start);
  }
  record(name, median(samples));
}

// 路由模块导入期读取环境变量，需先设 env 再导入
const proxyRoute = await import('@/app/api/[...path]/route');
const unifiedRoute = await import('@/app/api/unified/[...path]/route');
const imageProxyRoute = await import('@/app/api/proxy/image/route');
const debugAuthRoute = await import('@/app/api/debug-auth/authorize/route');
const { middleware } = await import('../src/middleware');
const { resolveClientIpFromHeaders, slidingWindowAllow } = await import('@/app/lib/api/rateLimit');
const { createDedupedCache } = await import('@/app/lib/utils/cacheWithDedup');
const { computeWeakEtag, getCachedJsonPayload, isEtagFresh } = await import('@/app/lib/utils/httpCache');
const { createSemaphore, SemaphoreQueueFullError } = await import('@/app/lib/api/upstreamSemaphore');
const {
  filterOutSiteOwnedCookies,
  sanitizeUpstreamSetCookie,
} = await import('@/app/lib/utils/proxyCookies');
const { SITE_OWNED_COOKIE_NAMES } = await import('@/app/lib/constants/cookies');
const { isSameOrigin } = await import('@/app/lib/api/csrf');
const { buildContentSecurityPolicy } = await import('@/app/lib/security/csp');
const { safeJsonLdStringify } = await import('@/app/lib/security/safeJsonLdStringify');
const { verifyCapToken, resetCapCircuitForTest } = await import('@/app/lib/api/withCap');

const routeContext = (pathParts: string[]) => ({ params: Promise.resolve({ path: pathParts }) });

const makeReq = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
  new NextRequest(url, {
    method: init?.method ?? 'GET',
    headers: init?.headers ?? { accept: 'application/json' },
    body: init?.body,
  });

const consume = async (res: Response) => {
  await res.text();
};

// ---------------------------------------------------------------------------
// Performance workload
// ---------------------------------------------------------------------------

const middlewareReq = makeReq('https://example.com/', {
  headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'bench' },
});

await measureAsync('middleware_ms', 2500, () => {
  const res = middleware(middlewareReq);
  assert(res.headers.get('content-security-policy'), 'missing CSP');
});

const publicCachePath = ['leaderboard', 'rks', 'top'];
const publicCacheUrl = 'http://localhost/api/leaderboard/rks/top?limit=50';
const publicCacheCtx = routeContext(publicCachePath);
fetchHandler = async () =>
  jsonResponse({ items: Array.from({ length: 50 }, (_, i) => ({ rank: i + 1, id: `p${i}` })) });
{
  const prime = await proxyRoute.GET(makeReq(publicCacheUrl), publicCacheCtx);
  await consume(prime);
  const callsAfterPrime = fetchCalls;
  await measureAsync('proxy_cache_hit_ms', 2500, async () => {
    const res = await proxyRoute.GET(makeReq(publicCacheUrl), publicCacheCtx);
    assert(res.status === 200, `cache hit status ${res.status}`);
    await consume(res);
  });
  assert(fetchCalls === callsAfterPrime, 'public cache hit unexpectedly hit upstream');
}

const passthroughCtx = routeContext(['auth', 'session', 'ping']);
fetchHandler = async () => jsonResponse({ ok: true, user: 'bench' });
await measureAsync('proxy_passthrough_ms', 500, async () => {
  const res = await proxyRoute.GET(makeReq('http://localhost/api/auth/session/ping'), passthroughCtx);
  assert(res.status === 200, `passthrough status ${res.status}`);
  await consume(res);
});

const unifiedCtx = routeContext(['token']);
fetchHandler = async () => jsonResponse({ token: 'bench-token' });
await measureAsync('unified_proxy_ms', 500, async () => {
  const res = await unifiedRoute.GET(makeReq('http://localhost/api/unified/token'), unifiedCtx);
  assert(res.status === 200, `unified status ${res.status}`);
  await consume(res);
});

{
  const keys = Array.from({ length: 32 }, (_, i) => `bench:rl:${i}`);
  let now = 1_700_000_000_000;
  let checksum = 0;
  await measureAsync('rate_limit_ms', 20000, (index) => {
    if (slidingWindowAllow(keys[index & 31], 50, 60_000, now)) checksum += 1;
    now += 1;
  });
  assert(checksum > 0, 'rate limit allowed nothing');
}

{
  const headers = [
    new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 203.0.113.77' }),
    new Headers({ 'x-forwarded-for': '2001:db8::1, 10.0.0.1' }),
  ];
  let resolved = '';
  await measureAsync('ip_resolve_ms', 10000, (index) => {
    resolved = resolveClientIpFromHeaders(headers[index & 1]);
  });
  assert(resolved, 'ip resolution returned empty');
}

{
  const cache = createDedupedCache<number>({ ttlMs: 60_000, maxSize: 64 });
  const fetcher = () => Promise.resolve(-1);
  for (let i = 0; i < 32; i += 1) {
    await cache.get(`k${i}`, () => Promise.resolve(i));
  }
  await measureAsync('cache_dedup_hit_ms', 10000, async (index) => {
    const v = await cache.get(`k${index & 31}`, fetcher);
    assert(v >= 0, 'cache hit bad value');
  });
}

{
  const bigPayload = JSON.stringify({
    songs: Array.from({ length: 200 }, (_, i) => ({
      id: `song-${i}`,
      name: `Song ${i}`,
      levels: ['EZ 3', 'HD 8', 'IN 13', 'AT 15'],
      chart: { constant: '13.7', noteCount: 1000 + i },
    })),
  });
  let etag = '';
  await measureAsync('hash_etag_ms', 300, () => {
    etag = computeWeakEtag(bigPayload);
  });
  assert(etag.startsWith('W/"'), 'bad etag');

  const cachedObj = { version: 1, items: Array.from({ length: 50 }, (_, i) => ({ id: i })) };
  let fresh = false;
  await measureAsync('json_cache_hit_ms', 30000, () => {
    const payload = getCachedJsonPayload(cachedObj);
    fresh = isEtagFresh(`W/"other", ${payload.etag}`, payload.etag);
  });
  assert(fresh, 'etag freshness failed');
}

{
  const gate = createSemaphore(4, { maxQueue: 16 });
  await measureAsync('semaphore_ms', 3000, async () => {
    await gate.run(async () => 1);
  });
}

const perfTotal = metrics
  .filter((m) => m.name.endsWith('_ms'))
  .reduce((sum, m) => sum + m.value, 0);
record('perf_ms', perfTotal);

// ---------------------------------------------------------------------------
// Security checks (deterministic, no real network)
// ---------------------------------------------------------------------------

const securityResults: { name: string; ok: boolean; error?: string }[] = [];

async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    securityResults.push({ name, ok: true });
  } catch (error) {
    securityResults.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

const withEnv = async (patch: Record<string, string | undefined>, fn: () => Promise<void> | void) => {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

const capture = async (handler: FetchHandler, fn: (calls: { url: string; init?: RequestInit }[]) => Promise<void> | void) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  fetchHandler = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(input, init);
  };
  await fn(calls);
};

// -- Middleware / security headers
await check('middleware_csp_strict', async () => {
  const csp = middleware(middlewareReq).headers.get('content-security-policy');
  assert(csp, 'missing CSP');
  const directives = new Map(
    csp.split('; ').map((part) => {
      const [name, ...values] = part.split(' ');
      return [name, values.join(' ')];
    }),
  );
  assert(directives.get('default-src')?.includes("'self'"), 'default-src not self');
  assert(directives.get('object-src') === "'none'", 'object-src not none');
  assert(directives.get('base-uri') === "'self'", 'base-uri not self');
  assert(directives.get('frame-ancestors') === "'self'", 'frame-ancestors not self');
  assert(!directives.get('script-src')?.includes("'unsafe-eval'"), 'unsafe-eval allowed');
  assert(buildContentSecurityPolicy() === csp, 'csp unstable');
});

await check('middleware_headers_complete', async () => {
  const res = middleware(middlewareReq);
  assert(res.headers.get('cross-origin-opener-policy') === 'same-origin', 'COOP weak');
  assert(res.headers.get('cross-origin-resource-policy') === 'same-site', 'CORP weak');
  assert(res.headers.get('x-content-type-options') === 'nosniff', 'nosniff missing');
  assert(res.headers.get('x-frame-options') === 'SAMEORIGIN', 'x-frame-options weak');
  assert(res.headers.get('referrer-policy') === 'strict-origin-when-cross-origin', 'referrer-policy weak');
  const permissions = res.headers.get('permissions-policy') ?? '';
  assert(permissions.includes('camera=()') && permissions.includes('microphone=()'), 'permissions-policy weak');
});

await check('middleware_public_cache_crawler', async () => {
  const req = makeReq('https://example.com/', { headers: { accept: '*/*' } });
  const cc = middleware(req).headers.get('cache-control') ?? '';
  assert(cc.includes('public') && cc.includes('s-maxage=600'), `unexpected cache-control: ${cc}`);
});

await check('middleware_session_private_no_store', async () => {
  const req = makeReq('https://example.com/', {
    headers: { accept: 'text/html', cookie: 'phigros_auth_session=sealed' },
  });
  const cc = middleware(req).headers.get('cache-control') ?? '';
  assert(cc === 'private, no-store, max-age=0', `session cache-control: ${cc}`);
});

await check('middleware_dashboard_no_store', async () => {
  const req = makeReq('https://example.com/dashboard', { headers: { accept: 'text/html' } });
  const cc = middleware(req).headers.get('cache-control') ?? '';
  assert(cc === 'private, no-store, max-age=0', `dashboard cache-control: ${cc}`);
});

await check('middleware_prototype_key_safe', async () => {
  const req = makeReq('https://example.com/constructor', { headers: { accept: '*/*' } });
  const cc = middleware(req).headers.get('cache-control') ?? '';
  assert(!cc.includes('public'), `prototype key cached: ${cc}`);
});

await check('middleware_dotted_path_skip', async () => {
  const req = makeReq('https://example.com/favicon.ico', { headers: { accept: 'text/html' } });
  const cc = middleware(req).headers.get('cache-control') ?? '';
  assert(!cc.includes('public'), `dotted path cached: ${cc}`);
});

// -- Catch-all proxy
await check('proxy_disallowed_prefix_404', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const res = await proxyRoute.GET(makeReq('http://localhost/api/admin/secret'), routeContext(['admin', 'secret']));
      assert(res.status === 404, `status ${res.status}`);
      assert(calls.length === 0, 'upstream called');
    },
  );
});

await check('proxy_traversal_segments_404', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      for (const parts of [
        ['auth', '..', '..', 'admin'],
        ['public', 'profile', '..', 'secret'],
        ['auth', 'x/y'],
        ['auth', 'x\\y'],
        ['auth', 'x\0y'],
      ]) {
        const res = await proxyRoute.GET(makeReq('http://localhost/api/x'), routeContext(parts));
        assert(res.status === 404, `parts ${parts.join(',')} status ${res.status}`);
      }
      assert(calls.length === 0, 'upstream called on traversal');
    },
  );
});

await check('proxy_strips_site_cookies', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const req = makeReq('http://localhost/api/auth/session/ping', {
        headers: {
          accept: 'application/json',
          cookie: 'phigros_auth_session=secret; upstream_sid=keep-me; theme=dark',
        },
      });
      const res = await proxyRoute.GET(req, passthroughCtx);
      assert(res.status === 200, `status ${res.status}`);
      const headers = calls[0]?.init?.headers as Record<string, string>;
      assert(headers.Cookie === 'upstream_sid=keep-me; theme=dark', `cookie leaked: ${headers.Cookie}`);
    },
  );
});

await check('proxy_drops_cookie_header_when_only_site_cookies', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const req = makeReq('http://localhost/api/auth/session/ping', {
        headers: { accept: 'application/json', cookie: 'phigros_auth_session=secret' },
      });
      await proxyRoute.GET(req, passthroughCtx);
      const headers = calls[0]?.init?.headers as Record<string, string>;
      assert(headers.Cookie === undefined, `Cookie forwarded: ${headers.Cookie}`);
    },
  );
});

await check('proxy_sanitizes_upstream_set_cookie', async () => {
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.append('set-cookie', 'phigros_auth_session=evil; Path=/; HttpOnly');
  headers.append('set-cookie', 'upstream_sid=ok; Domain=.xtower.site; Path=/; HttpOnly; Secure; SameSite=Lax');
  headers.append('set-cookie', 'malformed');
  fetchHandler = async () => new Response('{"ok":true}', { status: 200, headers });
  const res = await proxyRoute.GET(makeReq('http://localhost/api/auth/session/ping'), passthroughCtx);
  const cookies = res.headers.getSetCookie();
  assert(cookies.length === 1, `set-cookie count ${cookies.length}: ${cookies.join(' | ')}`);
  assert(cookies[0].startsWith('upstream_sid=ok'), `wrong cookie: ${cookies[0]}`);
  assert(!/domain=/i.test(cookies[0]), `Domain not stripped: ${cookies[0]}`);
  assert(/HttpOnly/i.test(cookies[0]) && /Secure/i.test(cookies[0]) && /SameSite=Lax/i.test(cookies[0]), 'flags lost');
});

await check('proxy_upstream_error_no_store', async () => {
  fetchHandler = async () => jsonResponse({ message: 'boom' }, 500);
  const res = await proxyRoute.GET(makeReq('http://localhost/api/auth/session/ping'), passthroughCtx);
  assert(res.status === 500, `status ${res.status}`);
  const cc = res.headers.get('cache-control') ?? '';
  assert(cc.includes('no-store') && cc.includes('private'), `bad cache-control ${cc}`);
  await consume(res);
});

await check('proxy_public_get_skips_cookie_and_caches', async () => {
  const url = 'http://localhost/api/leaderboard/rks/top?bench=cookie';
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const req1 = makeReq(url, { headers: { accept: 'application/json', cookie: 'phigros_auth_session=secret' } });
      const res1 = await proxyRoute.GET(req1, publicCacheCtx);
      const body1 = await res1.text();
      const req2 = makeReq(url, { headers: { accept: 'application/json', cookie: 'other=1' } });
      const res2 = await proxyRoute.GET(req2, publicCacheCtx);
      const body2 = await res2.text();
      assert(calls.length === 1, `expected 1 upstream call, got ${calls.length}`);
      const headers = calls[0]?.init?.headers as Record<string, string>;
      assert(headers.Cookie === undefined, 'public cache forwarded cookie');
      assert(body1 === body2 && body1.includes('"ok":true'), 'public cache body mismatch');
    },
  );
});

await check('proxy_public_get_etag_304', async () => {
  const url = 'http://localhost/api/leaderboard/rks/top?bench=etag';
  await capture(
    async () => jsonResponse({ ok: true }),
    async () => {
      const first = await proxyRoute.GET(makeReq(url), publicCacheCtx);
      const etag = first.headers.get('etag');
      assert(etag?.startsWith('W/"'), `missing etag: ${etag}`);
      await first.text();
      const second = await proxyRoute.GET(
        makeReq(url, { headers: { accept: 'application/json', 'if-none-match': etag! } }),
        publicCacheCtx,
      );
      assert(second.status === 304, `expected 304, got ${second.status}`);
      assert(second.headers.get('etag') === etag, 'etag changed');
      assert((await second.text()) === '', '304 had body');
    },
  );
});

await check('proxy_public_get_error_not_cached', async () => {
  const url = 'http://localhost/api/leaderboard/rks/top?bench=error';
  let calls = 0;
  fetchHandler = async () => {
    calls += 1;
    return calls === 1 ? jsonResponse({ error: 'down' }, 503) : jsonResponse({ ok: true }, 200);
  };
  const first = await proxyRoute.GET(makeReq(url), publicCacheCtx);
  assert(first.status === 503, `first status ${first.status}`);
  await first.text();
  const second = await proxyRoute.GET(makeReq(url), publicCacheCtx);
  assert(second.status === 200, `second status ${second.status}`);
  await second.text();
  assert(calls === 2, `expected 2 upstream calls, got ${calls}`);
});

await check('proxy_public_cache_key_param_order', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const a = await proxyRoute.GET(
        makeReq('http://localhost/api/leaderboard/rks/top?bench=order&a=1&b=2'),
        publicCacheCtx,
      );
      await a.text();
      const b = await proxyRoute.GET(
        makeReq('http://localhost/api/leaderboard/rks/top?bench=order&b=2&a=1'),
        publicCacheCtx,
      );
      await b.text();
      assert(calls.length === 1, `param order missed cache: ${calls.length} calls`);
    },
  );
});

// -- Unified proxy
await check('unified_disallowed_prefix_404', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const res = await unifiedRoute.GET(makeReq('http://localhost/api/unified/evil'), routeContext(['evil']));
      assert(res.status === 404, `status ${res.status}`);
      assert(calls.length === 0, 'upstream called');
    },
  );
});

await check('unified_traversal_404', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const res = await unifiedRoute.GET(
        makeReq('http://localhost/api/unified/token/..'),
        routeContext(['token', '..', 'secret']),
      );
      assert(res.status === 404, `status ${res.status}`);
      assert(calls.length === 0, 'upstream called');
    },
  );
});

await check('unified_strips_sensitive_headers', async () => {
  await capture(
    async () => jsonResponse({ ok: true }),
    async (calls) => {
      const req = makeReq('http://localhost/api/unified/token', {
        headers: {
          accept: 'application/json',
          cookie: 'phigros_auth_session=secret',
          authorization: 'Bearer secret-token',
        },
      });
      const res = await unifiedRoute.GET(req, unifiedCtx);
      await res.text();
      const headers = calls[0]?.init?.headers as Record<string, string>;
      assert(headers.Cookie === undefined, 'unified forwarded Cookie');
      assert(headers.Authorization === undefined, 'unified forwarded Authorization');
      assert(headers['X-Forwarded-By'] === 'PhigrosQuery', 'missing marker');
    },
  );
});

await check('unified_blocks_redirect_follow', async () => {
  await capture(
    async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }),
    async (calls) => {
      const res = await unifiedRoute.GET(makeReq('http://localhost/api/unified/token'), unifiedCtx);
      assert(res.status === 302, `status ${res.status}`);
      assert(calls[0]?.init?.redirect === 'manual', 'redirect not manual');
      assert(res.headers.get('location') === null, 'redirect location leaked');
    },
  );
});

await check('unified_upstream_error_no_store', async () => {
  fetchHandler = async () => jsonResponse({ ok: false }, 500);
  const res = await unifiedRoute.GET(makeReq('http://localhost/api/unified/token'), unifiedCtx);
  assert(res.status === 500, `status ${res.status}`);
  assert((res.headers.get('cache-control') ?? '').includes('no-store'), 'missing no-store');
  await res.text();
});

// -- Image proxy
await check('image_proxy_rejects_http', async () => {
  await capture(
    async () => jsonResponse({}),
    async (calls) => {
      const res = await imageProxyRoute.GET(
        makeReq('http://localhost/api/proxy/image?url=http://somnia.xtower.site/a.png'),
      );
      assert(res.status === 400, `status ${res.status}`);
      assert(calls.length === 0, 'upstream called');
    },
  );
});

await check('image_proxy_rejects_unknown_host', async () => {
  await capture(
    async () => jsonResponse({}),
    async (calls) => {
      const res = await imageProxyRoute.GET(
        makeReq('http://localhost/api/proxy/image?url=https://evil.test/a.png'),
      );
      assert(res.status === 403, `status ${res.status}`);
      assert(calls.length === 0, 'upstream called');
    },
  );
});

await check('image_proxy_rejects_svg', async () => {
  let canceled = false;
  fetchHandler = async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/svg+xml; charset=utf-8' }),
      body: { cancel: async () => { canceled = true; } },
    }) as unknown as Response;
  const res = await imageProxyRoute.GET(
    makeReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/evil.svg'),
  );
  assert(res.status === 415, `status ${res.status}`);
  assert(canceled, 'upstream body not canceled');
  assert((res.headers.get('cache-control') ?? '').includes('no-store'), 'missing no-store');
});

await check('image_proxy_rejects_non_image', async () => {
  let canceled = false;
  fetchHandler = async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: { cancel: async () => { canceled = true; } },
    }) as unknown as Response;
  const res = await imageProxyRoute.GET(
    makeReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/page.html'),
  );
  assert(res.status === 415, `status ${res.status}`);
  assert(canceled, 'upstream body not canceled');
});

await check('image_proxy_ok_headers', async () => {
  await capture(
    async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'content-type': 'image/png', etag: '"abc"' },
      }),
    async (calls) => {
      const res = await imageProxyRoute.GET(
        makeReq('http://localhost/api/proxy/image?url=https://somnia.xtower.site/a.png'),
      );
      assert(res.status === 200, `status ${res.status}`);
      assert((res.headers.get('cache-control') ?? '').includes('public'), 'not public cache');
      assert(res.headers.get('x-content-type-options') === 'nosniff', 'nosniff missing');
      assert(res.headers.get('etag') === '"abc"', 'etag lost');
      assert(calls[0]?.init?.redirect === 'manual', 'redirect not manual');
      await res.arrayBuffer();
    },
  );
});

await check('image_proxy_rejects_long_url', async () => {
  await capture(
    async () => jsonResponse({}),
    async (calls) => {
      const longUrl = `https://somnia.xtower.site/${'a'.repeat(4100)}.png`;
      const res = await imageProxyRoute.GET(
        makeReq(`http://localhost/api/proxy/image?url=${encodeURIComponent(longUrl)}`),
      );
      assert(res.status === 414, `status ${res.status}`);
      assert(calls.length === 0, 'upstream called');
    },
  );
});

// -- CSRF / origin
await check('csrf_same_origin_accepts', async () => {
  const mk = (headers: Record<string, string>) =>
    makeReq('https://example.com/api/delegations/consent', { method: 'POST', headers }) as never;
  assert(isSameOrigin(mk({ host: 'example.com', origin: 'https://example.com' })), 'same origin rejected');
  assert(
    isSameOrigin(
      mk({ host: 'example.com', origin: 'https://example.com', 'sec-fetch-site': 'same-origin' }),
    ),
    'same-origin fetch rejected',
  );
  assert(
    isSameOrigin(mk({ host: 'example.com', referer: 'https://example.com/consent' })),
    'referer rejected',
  );
});

await check('csrf_cross_origin_rejects', async () => {
  const mk = (headers: Record<string, string>) =>
    makeReq('https://example.com/api/delegations/consent', { method: 'POST', headers }) as never;
  assert(!isSameOrigin(mk({ host: 'example.com', origin: 'https://evil.test' })), 'cross origin accepted');
  assert(!isSameOrigin(mk({ host: 'example.com' })), 'missing origin/referer accepted');
  assert(
    !isSameOrigin(
      mk({ host: 'example.com', origin: 'https://example.com', 'sec-fetch-site': 'cross-site' }),
    ),
    'cross-site fetch accepted',
  );
  assert(
    !isSameOrigin(mk({ host: 'example.com', referer: 'https://evil.test/x' })),
    'cross referer accepted',
  );
});

await check('csrf_respects_forwarded_host', async () => {
  const req = makeReq('http://localhost:3000/api/delegations/consent', {
    method: 'POST',
    headers: { host: 'localhost:3000', 'x-forwarded-host': 'example.com', origin: 'https://example.com' },
  }) as never;
  assert(isSameOrigin(req), 'forwarded host rejected');
  const spoof = makeReq('http://localhost:3000/api/delegations/consent', {
    method: 'POST',
    headers: { host: 'localhost:3000', 'x-forwarded-host': 'example.com', origin: 'https://evil.test' },
  }) as never;
  assert(!isSameOrigin(spoof), 'spoofed origin accepted');
});

// -- IP resolution / rate limit
await check('ip_xff_uses_last_public_hop', () => {
  const h = new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 203.0.113.77' });
  assert(resolveClientIpFromHeaders(h) === '203.0.113.77', 'wrong hop');
});

await check('ip_xff_skips_private_tail', () => {
  const h = new Headers({ 'x-forwarded-for': '1.2.3.4, 10.0.0.9' });
  assert(resolveClientIpFromHeaders(h) === '1.2.3.4', 'private tail not skipped');
});

await check('ip_ignores_spoofable_headers', () => {
  const h = new Headers({
    'cf-connecting-ip': '6.6.6.6',
    'x-real-ip': '7.7.7.7',
    'x-forwarded-for': '8.8.8.8, 203.0.113.99',
  });
  assert(resolveClientIpFromHeaders(h) === '203.0.113.99', 'spoof header trusted');
});

await check('ip_trusted_header_strict', async () => {
  await withEnv({ TRUSTED_CLIENT_IP_HEADER: 'ali-real-client-ip' }, () => {
    const h = new Headers({ 'ali-real-client-ip': '203.0.113.42', 'x-forwarded-for': '1.2.3.4' });
    assert(resolveClientIpFromHeaders(h) === '203.0.113.42', 'trusted header ignored');
    const missing = new Headers({ 'x-forwarded-for': '203.0.113.55' });
    assert(resolveClientIpFromHeaders(missing) === 'unknown', 'xff used despite trusted header');
  });
});

await check('rate_limit_enforces_window', () => {
  const key = `sec:rl:${process.pid}:window`;
  const start = 1_700_000_000_000;
  assert(slidingWindowAllow(key, 3, 60_000, start), '1st rejected');
  assert(slidingWindowAllow(key, 3, 60_000, start + 1), '2nd rejected');
  assert(slidingWindowAllow(key, 3, 60_000, start + 2), '3rd rejected');
  assert(!slidingWindowAllow(key, 3, 60_000, start + 3), '4th allowed');
  assert(slidingWindowAllow(key, 3, 60_000, start + 60_001), 'window did not slide');
});

await check('rate_limit_isolates_keys', () => {
  const base = `sec:rl:${process.pid}:iso`;
  assert(slidingWindowAllow(`${base}:a`, 1, 60_000, 0), 'a rejected');
  assert(slidingWindowAllow(`${base}:b`, 1, 60_000, 0), 'b rejected');
  assert(!slidingWindowAllow(`${base}:a`, 1, 60_000, 0), 'a exceeded limit');
});

await check('cookie_helpers_sanitize_direct', () => {
  assert(
    filterOutSiteOwnedCookies('phigros_auth_session=x; a=b; phigros_debug_auth=y', SITE_OWNED_COOKIE_NAMES) === 'a=b',
    'filter helper wrong',
  );
  assert(sanitizeUpstreamSetCookie('phigros_auth_session=x; Path=/', SITE_OWNED_COOKIE_NAMES) === null, 'site cookie kept');
  assert(sanitizeUpstreamSetCookie('noequals', SITE_OWNED_COOKIE_NAMES) === null, 'malformed kept');
  const sanitized = sanitizeUpstreamSetCookie('sid=1; Domain=.xtower.site; HttpOnly', SITE_OWNED_COOKIE_NAMES);
  assert(sanitized !== null && !/domain=/i.test(sanitized) && /HttpOnly/i.test(sanitized), 'domain not stripped');
});

// -- CAP verification
await check('cap_missing_token_rejected_offline', async () => {
  await withEnv({ CAP_SECRET_KEY: 'bench-cap-secret' }, async () => {
    resetCapCircuitForTest();
    await capture(
      async () => jsonResponse({ success: true }),
      async (calls) => {
        const res = await verifyCapToken(undefined);
        assert(!res.ok && res.reason === 'missing_token', `got ${JSON.stringify(res)}`);
        assert(calls.length === 0, 'missing token hit network');
      },
    );
  });
});

await check('cap_invalid_token_rejected', async () => {
  await withEnv({ CAP_SECRET_KEY: 'bench-cap-secret' }, async () => {
    resetCapCircuitForTest();
    fetchHandler = async () => jsonResponse({ success: false }, 400);
    const res = await verifyCapToken('bad-token');
    assert(!res.ok && res.reason === 'invalid_token', `got ${JSON.stringify(res)}`);
  });
});

await check('cap_circuit_breaker_degrades_safely', async () => {
  await withEnv({ CAP_SECRET_KEY: 'bench-cap-secret' }, async () => {
    resetCapCircuitForTest();
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const calls = { count: 0 };
      fetchHandler = async () => {
        calls.count += 1;
        return new Response('upstream down', { status: 503 });
      };
      for (let i = 0; i < 5; i += 1) {
        const res = await verifyCapToken('token');
        assert(!res.ok && res.reason === 'upstream_error', `failure ${i}: ${JSON.stringify(res)}`);
      }
      const openCallsBefore = calls.count;
      const degraded = await verifyCapToken('token');
      assert(degraded.ok, `circuit did not degrade: ${JSON.stringify(degraded)}`);
      assert(calls.count === openCallsBefore, 'call made while circuit open');
      const missing = await verifyCapToken('');
      assert(!missing.ok && missing.reason === 'missing_token', 'open circuit bypassed missing token');
    } finally {
      console.warn = originalWarn;
      resetCapCircuitForTest();
    }
  });
});

// -- Debug auth endpoint
await check('debug_auth_disabled_without_key', async () => {
  await withEnv({ DEBUG_AUTH_ACCESS_KEY: undefined }, async () => {
    const req = new Request('https://example.com/api/debug-auth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-forwarded-for': '198.51.100.11' },
      body: JSON.stringify({ key: 'x' }),
    });
    const res = await debugAuthRoute.POST(req as never);
    assert(res.status === 404, `status ${res.status}`);
    assert(res.headers.get('cache-control') === 'no-store', 'missing no-store');
  });
});

await check('debug_auth_rejects_wrong_key_and_sets_http_only', async () => {
  await withEnv({ DEBUG_AUTH_ACCESS_KEY: 'bench-debug-key' }, async () => {
    const bad = new Request('https://example.com/api/debug-auth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-forwarded-for': '198.51.100.12' },
      body: JSON.stringify({ key: 'wrong' }),
    });
    const badRes = await debugAuthRoute.POST(bad as never);
    assert(badRes.status === 401, `wrong key status ${badRes.status}`);

    const good = new Request('https://example.com/api/debug-auth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-forwarded-for': '198.51.100.13' },
      body: JSON.stringify({ key: 'bench-debug-key' }),
    });
    const goodRes = await debugAuthRoute.POST(good as never);
    assert(goodRes.status === 200, `good key status ${goodRes.status}`);
    assert(goodRes.headers.get('cache-control') === 'no-store', 'missing no-store');
    const cookie = goodRes.headers.get('set-cookie') ?? '';
    assert(cookie.includes('phigros_debug_auth='), 'missing debug cookie');
    assert(/HttpOnly/i.test(cookie), 'cookie not HttpOnly');
    assert(/SameSite=Lax/i.test(cookie), 'cookie SameSite weak');
    assert(/Path=\/debug-auth/i.test(cookie), 'cookie path too broad');
  });
});

// -- Misc primitives
await check('etag_matching_semantics', () => {
  assert(isEtagFresh('*', 'W/"abc"'), 'wildcard');
  assert(isEtagFresh('"abc"', 'W/"abc"'), 'strong/weak');
  assert(isEtagFresh('W/"x", W/"abc"', 'W/"abc"'), 'multi');
  assert(!isEtagFresh('W/"xyz"', 'W/"abc"'), 'mismatch accepted');
  assert(!isEtagFresh(null, 'W/"abc"'), 'null accepted');
});

await check('safe_json_ld_escapes_script', () => {
  const value = { name: '</script><script>alert(1)</script>' };
  const out = safeJsonLdStringify(value);
  assert(!out.includes('<'), 'raw < emitted');
  assert(JSON.parse(out).name === value.name, 'escape corrupted payload');
});

await check('semaphore_queue_bound', async () => {
  const gate = createSemaphore(1, { maxQueue: 1 });
  let releaseFirst!: () => void;
  const { promise: firstPending, resolve: release } = Promise.withResolvers<void>();
  const first = gate.run(() => firstPending);
  releaseFirst = release;
  await Promise.resolve();
  const second = gate.run(async () => 1);
  let rejected = false;
  try {
    await gate.run(async () => 2);
  } catch (error) {
    rejected = error instanceof SemaphoreQueueFullError;
  }
  assert(rejected, 'queue overflow not rejected');
  releaseFirst();
  await first;
  assert((await second) === 1, 'queued task did not run');
});

// ---------------------------------------------------------------------------

const passed = securityResults.filter((r) => r.ok).length;
const total = securityResults.length;
record('security_passed', passed);
record('security_total', total);

for (const result of securityResults) {
  if (!result.ok) {
    console.error(`SECURITY_FAIL ${result.name}: ${result.error ?? 'unknown'}`);
  }
}

const formatValue = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(3));
for (const metric of metrics) {
  console.log(`METRIC ${metric.name}=${formatValue(metric.value)}`);
}

if (passed !== total) {
  process.exitCode = 1;
}
