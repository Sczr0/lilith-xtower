// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { OfflineNotice } from '../OfflineNotice';

describe('OfflineNotice', () => {
  let serviceWorkerTarget: EventTarget;

  beforeEach(() => {
    serviceWorkerTarget = new EventTarget();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorkerTarget });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('在 navigator.onLine 为 false 时展示，触发 online 事件后隐藏', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    render(<OfflineNotice />);

    expect(await screen.findByRole('status')).toBeTruthy();

    act(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('收到 navigator.serviceWorker 的缓存回退消息时展示，收到恢复消息时隐藏', async () => {
    render(<OfflineNotice />);
    expect(screen.queryByRole('status')).toBeNull();

    act(() => {
      serviceWorkerTarget.dispatchEvent(new MessageEvent('message', { data: { type: 'OFFLINE_FALLBACK' } }));
    });
    expect(await screen.findByRole('status')).toBeTruthy();

    act(() => {
      serviceWorkerTarget.dispatchEvent(new MessageEvent('message', { data: { type: 'NETWORK_OK' } }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('忽略来自 window 的伪造 OFFLINE_FALLBACK 消息', async () => {
    render(<OfflineNotice />);

    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'OFFLINE_FALLBACK' } }));
    });

    expect(screen.queryByRole('status')).toBeNull();
  });
});
