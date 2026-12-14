// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useServiceReachability } from '../useServiceReachability';

describe('useServiceReachability', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('does not reschedule or invoke onReachable after unmount or shouldPoll=false while fetch is in flight', async () => {
    let resolveFetch!: (res: Response) => void;
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          resolveFetch = resolve;
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onReachable = vi.fn();

    const { rerender, unmount } = renderHook(
      ({ shouldPoll }: { shouldPoll: boolean }) =>
        useServiceReachability({ shouldPoll, onReachable }),
      { initialProps: { shouldPoll: true } },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Disable polling while request is in-flight
    rerender({ shouldPoll: false });

    await act(async () => {
      resolveFetch(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
      await vi.advanceTimersByTimeAsync(10000);
    });

    expect(onReachable).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    unmount();
  });

  it('does not poll on visibilitychange while document remains hidden', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'down' }), { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    renderHook(() => useServiceReachability({ shouldPoll: true }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
