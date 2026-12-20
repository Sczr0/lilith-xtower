// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OpenPlatformApiKeysPanel } from '../OpenPlatformApiKeysPanel';

describe('OpenPlatformApiKeysPanel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('parses application/problem+json errors and recovers button state when fetch rejects', async () => {
    const fetchMock = vi
      .fn()
      // Initial refreshKeys
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      // Create call returning application/problem+json
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ title: 'Bad Request', detail: 'key limit reached' }), {
          status: 400,
          headers: { 'Content-Type': 'application/problem+json' },
        }),
      )
      // Next create call rejecting due to network error
      .mockRejectedValueOnce(new Error('network down'));

    vi.stubGlobal('fetch', fetchMock);

    render(<OpenPlatformApiKeysPanel />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('正在加载 API Key 列表...')).toBeNull();
    });
    expect(screen.queryByText('API Key 列表响应格式不正确。')).toBeNull();

    const openFormButton = await screen.findByRole('button', { name: '创建 API key' });
    fireEvent.click(openFormButton);

    const nameInput = screen.getByLabelText('名称') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'dashboard-prod' } });

    fireEvent.click(screen.getByRole('button', { name: '提交创建' }));
    expect(await screen.findByText('key limit reached')).toBeTruthy();

    const submitButtonAfter400 = screen.getByRole('button', { name: '提交创建' }) as HTMLButtonElement;
    expect(submitButtonAfter400.disabled).toBe(false);

    fireEvent.click(submitButtonAfter400);
    expect(await screen.findByText('network down')).toBeTruthy();

    await waitFor(() => {
      const submitButtonAfterReject = screen.getByRole('button', { name: '提交创建' }) as HTMLButtonElement;
      expect(submitButtonAfterReject.disabled).toBe(false);
    });
  });
});
