import 'server-only';

/**
 * 进程内并发闸（信号量）：限制同时在途的上游请求数，超出的排队等待而非直接失败。
 *
 * 用途：/api/image/bn 与 /api/image/song 把图片渲染委托给上游，此前没有任何并发上限，
 * 突发请求会同时打满上游（2H2G 源站与上游渲染进程都吃不消）。
 *
 * 实现要点：名额在 release 时**直接移交**给等待者，而不是先自减再让等待者自增。
 * 后者存在竞态——释放瞬间若有新调用抢先占用名额，等待者唤醒后又自增，会突破上限。
 */
export class SemaphoreQueueFullError extends Error {
  readonly code = 'QUEUE_FULL';
  constructor(message = '排队请求过多，请稍后重试') {
    super(message);
    this.name = 'SemaphoreQueueFullError';
  }
}

type Waiter = {
  resolve: () => void;
  reject: (reason?: unknown) => void;
  signal?: AbortSignal;
  cleanup?: () => void;
};

function createAbortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

export function createSemaphore(maxConcurrent: number, options?: { maxQueue?: number }) {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new Error('maxConcurrent must be a positive integer');
  }
  const maxQueue = options?.maxQueue;
  if (maxQueue !== undefined && (!Number.isInteger(maxQueue) || maxQueue < 0)) {
    throw new Error('maxQueue must be a non-negative integer');
  }

  let active = 0;
  const waiters: Waiter[] = [];

  async function acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    if (active < maxConcurrent) {
      active += 1;
      return;
    }
    if (maxQueue !== undefined && waiters.length >= maxQueue) {
      throw new SemaphoreQueueFullError();
    }

    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const idx = waiters.indexOf(waiter);
          if (idx !== -1) {
            waiters.splice(idx, 1);
            reject(createAbortError(signal));
          }
        };
        waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
        signal.addEventListener('abort', onAbort, { once: true });
      }
      waiters.push(waiter);
    });
    // 名额已由 release 移交，此处不再自增
  }

  function release(): void {
    while (waiters.length > 0) {
      const next = waiters.shift()!;
      next.cleanup?.();
      if (next.signal?.aborted) {
        next.reject(createAbortError(next.signal));
        continue;
      }
      next.resolve();
      return;
    }
    active -= 1;
  }

  function executeTask<T>(task: () => Promise<T>): Promise<T> {
    let result: Promise<T>;
    try {
      result = task();
    } catch (error) {
      release();
      return Promise.reject(error);
    }
    return result.then(
      (value) => {
        release();
        return value;
      },
      (error) => {
        release();
        throw error;
      },
    );
  }

  /** 在闸门内执行任务：无论成功或抛错都会释放名额。 */
  function run<T>(task: () => Promise<T>, runOptions?: { signal?: AbortSignal }): Promise<T> {
    const signal = runOptions?.signal;
    if (signal?.aborted) return Promise.reject(createAbortError(signal));
    if (active < maxConcurrent) {
      active += 1;
      return executeTask(task);
    }
    return acquire(signal).then(() => executeTask(task));
  }

  return { run };
}
