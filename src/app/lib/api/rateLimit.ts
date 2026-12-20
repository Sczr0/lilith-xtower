import type { NextRequest } from 'next/server';

/**
 * 轻量内存限流工具（单实例有效；多实例部署需替换为 Redis/KV）。
 *
 * 设计约束：
 * - 滑动窗口：按 key 记录时间戳数组，窗口内超过 limit 则拒绝。
 * - 内存自清理：每次写入时惰性修剪当前 key 的过期时间戳；
 *   每 SWEEP_INTERVAL 次写入触发一次全量清扫，避免 Map 无限增长。
 */

const SWEEP_INTERVAL = 256;
const SWEEP_MAX_WINDOW_MS = 60 * 60 * 1000; // 清扫兜底：超过该窗口的桶视为可回收
const MAX_BUCKETS = 10_000; // 防止伪造随机 key 撑爆单机内存

type Bucket = {
  key: string;
  windowMs: number;
  timestamps: number[];
  prev: Bucket | null;
  next: Bucket | null;
};

const buckets = new Map<string, Bucket>();
let oldestBucket: Bucket | null = null;
let newestBucket: Bucket | null = null;
let writeCount = 0;

export function slidingWindowAllow(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): boolean {
  const existing = buckets.get(key);
  if (!existing && limit <= 0) return false;

  if (existing) {
    const timestamps = existing.timestamps;
    const last = timestamps[timestamps.length - 1];
    let needsSort = false;

    if (last !== undefined && now >= last) {
      if (now - timestamps[0] >= windowMs) {
        let expired = 0;
        while (expired < timestamps.length && now - timestamps[expired] >= windowMs) expired += 1;
        timestamps.splice(0, expired);
      }
    } else if (last !== undefined) {
      const next = timestamps.filter((ts) => now - ts < windowMs).sort((a, b) => a - b);
      existing.timestamps = next;
      needsSort = true;
    }

    if (existing.timestamps.length >= limit) {
      if (existing !== newestBucket) {
        if (existing.prev) existing.prev.next = existing.next;
        else oldestBucket = existing.next;
        if (existing.next) existing.next.prev = existing.prev;
        existing.prev = newestBucket;
        existing.next = null;
        if (newestBucket) newestBucket.next = existing;
        else oldestBucket = existing;
        newestBucket = existing;
      }
      return false;
    }

    existing.timestamps.push(now);
    if (needsSort) existing.timestamps.sort((a, b) => a - b);
    existing.windowMs = windowMs;
    if (existing !== newestBucket) {
      if (existing.prev) existing.prev.next = existing.next;
      else oldestBucket = existing.next;
      if (existing.next) existing.next.prev = existing.prev;
      existing.prev = newestBucket;
      existing.next = null;
      if (newestBucket) newestBucket.next = existing;
      else oldestBucket = existing;
      newestBucket = existing;
    }
  } else {
    if (buckets.size >= MAX_BUCKETS && oldestBucket) {
      removeBucket(oldestBucket);
    }

    createBucket(key, windowMs, now);
  }

  writeCount += 1;
  if (writeCount >= SWEEP_INTERVAL) {
    writeCount = 0;
    sweepExpired(now);
  }
  return true;
}

function removeBucket(bucket: Bucket): void {
  if (bucket.prev) bucket.prev.next = bucket.next;
  else oldestBucket = bucket.next;
  if (bucket.next) bucket.next.prev = bucket.prev;
  else newestBucket = bucket.prev;
  bucket.prev = null;
  bucket.next = null;
  buckets.delete(bucket.key);
}

function createBucket(key: string, windowMs: number, now: number): Bucket {
  const bucket: Bucket = { key, windowMs, timestamps: [now], prev: newestBucket, next: null };
  if (newestBucket) newestBucket.next = bucket;
  else oldestBucket = bucket;
  newestBucket = bucket;
  buckets.set(key, bucket);
  return bucket;
}

/** 全量清扫：删除窗口内已无任何记录的桶（惰性触发，成本 O(桶数)）。 */
function sweepExpired(now: number): void {
  for (const bucket of buckets.values()) {
    const last = bucket.timestamps[bucket.timestamps.length - 1];
    if (last === undefined) {
      removeBucket(bucket);
      continue;
    }
    const effectiveWindow = Math.min(bucket.windowMs, SWEEP_MAX_WINDOW_MS);
    if (now - last >= effectiveWindow) {
      removeBucket(bucket);
    }
  }
}

function parseIpv4Packed(ip: string, start = 0, end = ip.length): number {
  let packed = 0;
  let part = 0;
  let digits = 0;
  let partIndex = 0;

  for (let index = start; index < end; index += 1) {
    const code = ip.charCodeAt(index);
    if (code >= 48 && code <= 57) {
      digits += 1;
      if (digits > 3) return -1;
      part = part * 10 + (code - 48);
    } else if (code === 46) {
      if (digits === 0 || part > 255 || partIndex >= 3) return -1;
      packed = (packed << 8) | part;
      part = 0;
      digits = 0;
      partIndex += 1;
    } else {
      return -1;
    }
  }

  if (digits === 0 || part > 255 || partIndex !== 3) return -1;
  return ((packed << 8) | part) >>> 0;
}

const parsedHextets = new Uint16Array(8);
const HEX_DIGITS = new Int8Array(128).fill(-1);
for (let digit = 0; digit < 10; digit += 1) HEX_DIGITS[48 + digit] = digit;
for (let digit = 0; digit < 6; digit += 1) {
  HEX_DIGITS[97 + digit] = 10 + digit;
  HEX_DIGITS[65 + digit] = 10 + digit;
}

function parseIpv6Hextets(ip: string): boolean {
  // 处理末尾嵌入 IPv4 的混合写法（如 ::ffff:203.0.113.1）
  let normalized = ip;
  const originalLength = ip.length;
  const lastColon = ip.lastIndexOf(':');
  let tailHasDot = false;
  for (let index = lastColon + 1; index < originalLength; index += 1) {
    if (ip.charCodeAt(index) === 46) {
      tailHasDot = true;
      break;
    }
  }
  if (tailHasDot) {
    const packed = parseIpv4Packed(ip, lastColon + 1, originalLength);
    if (packed < 0) return false;
    normalized = `${ip.slice(0, lastColon + 1)}${(packed >>> 16).toString(16)}:${(packed & 0xffff).toString(16)}`;
  }

  const length = normalized.length;
  let index = 0;
  let groupIndex = 0;
  let compressionAt = -1;

  if (length >= 2 && normalized.charCodeAt(0) === 58) {
    if (normalized.charCodeAt(1) !== 58) return false;
    compressionAt = 0;
    index = 2;
  }

  while (index < length) {
    let value = 0;
    let digits = 0;

    while (index < length) {
      const code = normalized.charCodeAt(index);
      if (code === 58) break;
      const digit = code < 128 ? HEX_DIGITS[code]! : -1;
      if (digit < 0 || digits === 4) return false;
      value = (value << 4) | digit;
      digits += 1;
      index += 1;
    }

    if (digits === 0 || groupIndex >= 8) return false;
    parsedHextets[groupIndex] = value;
    groupIndex += 1;

    if (index === length) break;
    index += 1;
    if (index === length) return false;
    if (normalized.charCodeAt(index) === 58) {
      if (compressionAt !== -1) return false;
      compressionAt = groupIndex;
      index += 1;
      if (index === length) break;
    }
  }

  if (compressionAt === -1) return groupIndex === 8;
  if (groupIndex >= 8) return false;

  const zeros = 8 - groupIndex;
  for (let cursor = groupIndex - 1; cursor >= compressionAt; cursor -= 1) {
    parsedHextets[cursor + zeros] = parsedHextets[cursor]!;
  }
  for (let cursor = compressionAt; cursor < compressionAt + zeros; cursor += 1) {
    parsedHextets[cursor] = 0;
  }
  return true;
}

function isPubliclyRoutableIpv4(packed: number): boolean {
  const a = (packed >>> 24) & 0xff;
  const b = (packed >>> 16) & 0xff;
  if (a === 0 || a === 10 || a === 127) return false; // 本机/内网/回环
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // 内网
  if (a === 192 && b === 168) return false; // 内网
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  return true;
}

/**
 * 判断 IP 是否为可公网路由地址（用于从 XFF 中跳过私有/回环跳数）。
 * 覆盖常见 v4 私有段与 v6 回环/ULA/link-local/组播；解析不了的格式按不可路由处理。
 */
function isPubliclyRoutableIpv6Parsed(): boolean {
  const hextets = parsedHextets;

  let firstFiveZero = true;
  for (let index = 0; index < 5; index += 1) {
    if (hextets[index] !== 0) {
      firstFiveZero = false;
      break;
    }
  }

  // ::ffff:0:0/96 IPv4-mapped
  if (firstFiveZero && hextets[5] === 0xffff) {
    return isPubliclyRoutableIpv4((hextets[6]! << 16) | hextets[7]!);
  }
  // ::/96 IPv4-compatible（含未指定 :: 与回环 ::1）
  if (firstFiveZero && hextets[5] === 0) {
    return isPubliclyRoutableIpv4((hextets[6]! << 16) | hextets[7]!);
  }

  const first = hextets[0]!;
  if ((first & 0xfe00) === 0xfc00) return false; // ULA fc00::/7
  if ((first & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((first & 0xff00) === 0xff00) return false; // multicast ff00::/8
  return true;
}

export function isPubliclyRoutableIp(ip: string): boolean {
  const packed = parseIpv4Packed(ip);
  if (packed >= 0) return isPubliclyRoutableIpv4(packed);
  if (!parseIpv6Hextets(ip)) return false;
  return isPubliclyRoutableIpv6Parsed();
}

/**
 * 从请求头解析客户端 IP：仅作为限流等安全控制的 key 使用。
 *
 * 抽出为接受纯 Headers（只读即可），使 Server Action（只有 headers() 可用）能复用同一套信任模型，
 * 避免各调用方各自实现一套解析逻辑。
 *
 * 信任模型（部署平台：阿里云 ESA）：
 * - 推荐姿势：在 ESA 控制台「规则 → 转换规则 → 托管转换」开启「回源自动注入
 *   客户端真实 IP」，并设置 TRUSTED_CLIENT_IP_HEADER=ali-real-client-ip。
 *   该头由 ESA 边缘节点写入「建立 TCP 连接的客户端真实 IP」，不受客户端伪造
 *   影响，是最可信来源；配置后只信任该单一头、不再回退 XFF。
 * - 未配置时的兜底：解析 X-Forwarded-For，取「从尾向前第一个可公网路由的 IP」。
 *   XFF 链路中客户端自带的前缀可被任意伪造（首跳绝不可信）；取尾部对 CDN
 *   「覆盖」与「追加」两种回源语义均成立（覆盖时仅剩真实 IP 单值；追加时
 *   真实 IP 位于客户端自带前缀之后）。从尾跳过私有/回环地址可兼容边缘内部
 *   多跳追加内网 IP 的情况。
 * - 前提：源站应仅接受来自 ESA 回源网段的请求（ESA「源站防护」/防火墙白名单）。
 *   若源站端口可被直连，攻击者仍可伪造整个 XFF —— 属于部署层必须收口的面。
 * - 拿不到可信 IP 时返回 'unknown'：限流退化为全局共享桶（宁可全站共享限额，
 *   不可放任伪造头绕过）。
 */
function isPubliclyRoutableRange(value: string, start: number, end: number): boolean {
  const packed = parseIpv4Packed(value, start, end);
  if (packed >= 0) return isPubliclyRoutableIpv4(packed);
  for (let index = start; index < end; index += 1) {
    if (value.charCodeAt(index) === 58) {
      if (!parseIpv6Hextets(value.slice(start, end))) return false;
      return isPubliclyRoutableIpv6Parsed();
    }
  }
  return false;
}

export function resolveClientIpFromHeaders(headers: Pick<Headers, 'get'>): string {
  const configured = process.env.TRUSTED_CLIENT_IP_HEADER;
  if (configured) {
    const trustedHeader = configured.trim();
    if (trustedHeader) return headers.get(trustedHeader)?.trim() || 'unknown';
  }

  const xff = headers.get('x-forwarded-for');
  if (xff) {
    let end = xff.length;
    let lastStart = -1;
    let lastEnd = -1;

    while (end > 0) {
      const comma = xff.lastIndexOf(',', end - 1);
      let hopStart = comma + 1;
      let hopEnd = end;
      while (hopStart < hopEnd && xff.charCodeAt(hopStart) <= 32) hopStart += 1;
      while (hopEnd > hopStart && xff.charCodeAt(hopEnd - 1) <= 32) hopEnd -= 1;
      if (hopEnd > hopStart) {
        if (lastStart === -1) {
          lastStart = hopStart;
          lastEnd = hopEnd;
        }
        if (isPubliclyRoutableRange(xff, hopStart, hopEnd)) return xff.slice(hopStart, hopEnd);
      }
      end = comma;
    }

    // 全部为私有/非法地址时退回最后一跳，保证仍有稳定的限流 key（如本机调试）
    return lastStart === -1 ? 'unknown' : xff.slice(lastStart, lastEnd);
  }

  return 'unknown';
}

/** Route Handler 入口：从 NextRequest 解析客户端 IP（委托给 resolveClientIpFromHeaders）。 */
export function resolveClientIp(req: NextRequest): string {
  return resolveClientIpFromHeaders(req.headers);
}

/** 仅用于测试：清空全局限流状态。 */
export function resetRateLimitForTest(): void {
  buckets.clear();
  oldestBucket = null;
  newestBucket = null;
  writeCount = 0;
}
