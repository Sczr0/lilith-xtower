/**
 * 带防击穿的缓存包装器
 *
 * - TTL 自动过期
 * - 缓存失效时，对同一 key 的并发调用共享同一个 Promise（防击穿）
 * - 请求失败时：并发调用共享同一个失败（不放大回源）；dedup 随即清除，后续串行调用可重试
 * - 可选 maxSize：LRU 淘汰，防止高基数 key（如用户输入的搜索词）无限增长
 */
export function createDedupedCache<T>(config: {
  ttlMs: number;
  maxSize?: number;
  onError?: (err: unknown) => void;
}) {
  type CacheEntry = {
    key: string;
    data: T;
    ts: number;
    prev: CacheEntry | null;
    next: CacheEntry | null;
  };

  const ttlMs = config.ttlMs;
  const maxSize = config.maxSize;
  const onError = config.onError;
  const valueCache = new Map<string, CacheEntry>();
  const pendingCache = new Map<string, Promise<T>>();
  let oldest: CacheEntry | null = null;
  let newest: CacheEntry | null = null;

  const detach = (entry: CacheEntry) => {
    if (entry.prev) entry.prev.next = entry.next;
    else oldest = entry.next;
    if (entry.next) entry.next.prev = entry.prev;
    else newest = entry.prev;
    entry.prev = null;
    entry.next = null;
  };

  const remove = (key: string) => {
    const entry = valueCache.get(key);
    if (!entry) return;
    detach(entry);
    valueCache.delete(key);
  };

  const store = (key: string, data: T) => {
    const existing = valueCache.get(key);
    if (existing) {
      detach(existing);
      valueCache.delete(key);
    }
    if (maxSize) {
      while (valueCache.size >= maxSize && oldest) {
        const victim = oldest;
        detach(victim);
        valueCache.delete(victim.key);
      }
    }
    const entry: CacheEntry = { key, data, ts: Date.now(), prev: newest, next: null };
    if (newest) newest.next = entry;
    else oldest = entry;
    newest = entry;
    valueCache.set(key, entry);
  };

  return {
    /** 同步命中检查，避免热路径为缓存命中分配 Promise；未命中返回 undefined */
    peek(key: string): T | undefined {
      const entry = valueCache.get(key);
      if (entry && Date.now() - entry.ts < ttlMs) {
        if (maxSize && entry !== newest) {
          detach(entry);
          entry.prev = newest;
          entry.next = null;
          if (newest) newest.next = entry;
          else oldest = entry;
          newest = entry;
        }
        return entry.data;
      }
      return undefined;
    },

    /**
     * 通过 key 获取数据，命中缓存直接返回，否则调用 fetcher 并防并发重复
     */
    get(key: string, fetcher: () => Promise<T>): Promise<T> {
      // 1. 有效缓存命中
      const valueEntry = valueCache.get(key);
      if (valueEntry && Date.now() - valueEntry.ts < ttlMs) {
        if (maxSize && valueEntry !== newest) {
          detach(valueEntry);
          valueEntry.prev = newest;
          valueEntry.next = null;
          if (newest) newest.next = valueEntry;
          else oldest = valueEntry;
          newest = valueEntry;
        }
        return Promise.resolve(valueEntry.data);
      }

      // 2. 已有相同 key 的进行中请求 → 共享 promise（防击穿核心）
      const pending = pendingCache.get(key);
      if (pending) {
        // 失败直接向上传播。pendingCache 已由下方 .finally 清理，
        // 后续（非并发）调用会自然重新触发 fetcher。
        //
        // 注意：此处不可递归重试 —— N 个并发调用共享同一个失败 promise 时，
        // 递归会退化成「一代一个 fetch」的串行重试，把上游一次故障放大成 N 次回源
        // （公开代理在 404/409 等确定性错误上也会抛错，故必然触发）。
        return pending;
      }

      // 3. 发起新请求
      let initial: Promise<T>;
      try {
        initial = fetcher();
      } catch (err) {
        return Promise.reject(err);
      }
      const promise = initial
        .then((data) => {
          store(key, data);
          return data;
        })
        .catch((err) => {
          onError?.(err);
          throw err;
        })
        .finally(() => {
          pendingCache.delete(key);
        });

      pendingCache.set(key, promise);
      return promise;
    },

    /** 主动清除指定 key */
    invalidate(key: string): void {
      remove(key);
    },

    /** 清除所有缓存（不中断正在进行的请求） */
    clear(): void {
      valueCache.clear();
      oldest = null;
      newest = null;
    },
  };
}
