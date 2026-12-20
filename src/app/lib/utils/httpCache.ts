import crypto from 'crypto';

const cachedJsonPayloads = new WeakMap<object, { body: string; etag: string }>();

export function computeWeakEtag(payload: string | Buffer): string {
  const hash = crypto.hash('sha256', payload, 'base64url');
  return `W/"${hash}"`;
}

/**
 * 缓存同一内存对象引用对应的 JSON 序列化文本与弱 ETag，
 * 避免缓存命中与 304 响应时每次请求都重复执行 JSON.stringify + 哈希。
 */
export function getCachedJsonPayload(data: object): { body: string; etag: string } {
  const cached = cachedJsonPayloads.get(data);
  if (cached) return cached;
  const body = JSON.stringify(data);
  const entry = { body, etag: computeWeakEtag(body) };
  cachedJsonPayloads.set(data, entry);
  return entry;
}

/**
 * 检查 If-None-Match 是否与给定 ETag 匹配
 *
 * 按照 RFC 7232：
 * - `*` 通配符表示"资源存在即为 fresh"
 * - 多值以逗号分隔：`"abc", W/"def", "ghi"`
 * - 弱 ETag 前缀 W/ 在比较时忽略强弱差异（我们的所有 ETag 都使用 W/）
 */
export function isEtagFresh(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;

  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  if (trimmed === etag) return true;

  const at = trimmed.indexOf(etag);
  if (at !== -1) {
    let before = at - 1;
    while (before >= 0 && trimmed.charCodeAt(before) <= 32) before -= 1;
    if (before < 0 || trimmed.charCodeAt(before) === 44) {
      let after = at + etag.length;
      while (after < trimmed.length && trimmed.charCodeAt(after) <= 32) after += 1;
      if (after >= trimmed.length || trimmed.charCodeAt(after) === 44) return true;
    }
  }

  let normalizedEtag: string | null = null;
  for (const tag of trimmed.split(',')) {
    const normalizedTag = tag.trim();
    if (normalizedTag === etag) return true;
    if (normalizedEtag === null) normalizedEtag = normalizeEtagValue(etag);
    if (normalizeEtagValue(normalizedTag) === normalizedEtag) return true;
  }
  return false;
}

/** 规范化 ETag 值：去掉 W/ 前缀和引号，统一强弱比较 */
function normalizeEtagValue(s: string): string {
  let v = s.trim();
  // W/ 弱标记在前（W/"hash"）
  if (v.startsWith('W/')) v = v.slice(2);
  // 去掉外层引号
  if (v.startsWith('"')) v = v.slice(1);
  if (v.endsWith('"')) v = v.slice(0, -1);
  return v;
}
