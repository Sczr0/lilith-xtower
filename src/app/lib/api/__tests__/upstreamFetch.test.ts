import { afterEach, describe, expect, it, vi } from 'vitest';
import { upstreamFetch } from '../upstreamFetch';

describe('upstreamFetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes an active AbortSignal that remains aborted only after timeoutMs (covers body reading)', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Response('ok', { status: 200 });
      }),
    );

    const res = await upstreamFetch('https://example.com/slow-body', {}, { timeoutMs: 80 });
    expect(res.status).toBe(200);
    // 拿到响应头后 signal 依然受 timeout 控制，不会在 fetch resolve 时立即失效
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal!.aborted).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 110));
    expect(capturedSignal!.aborted).toBe(true);
  });

  it('combines caller signal with timeout signal', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return new Response('ok', { status: 200 });
      }),
    );

    const caller = new AbortController();
    await upstreamFetch('https://example.com', { signal: caller.signal }, { timeoutMs: 5_000 });
    expect(capturedSignal!.aborted).toBe(false);
    caller.abort();
    expect(capturedSignal!.aborted).toBe(true);
  });
});
