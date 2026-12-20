// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PlayerScoreRenderer } from '../PlayerScoreRenderer';

const { generateUserBnSVGMock, generateUserBnImageMock, renderToImageMock } = vi.hoisted(() => ({
  generateUserBnSVGMock: vi.fn(),
  generateUserBnImageMock: vi.fn(),
  renderToImageMock: vi.fn(),
}));

vi.mock('../../lib/api/image', () => ({
  ImageAPI: {
    generateUserBnSVG: generateUserBnSVGMock,
    generateUserBnImage: generateUserBnImageMock,
  },
}));

vi.mock('../../lib/api/song', () => ({
  searchSong: vi.fn(),
}));

vi.mock('../../utils/svgRenderer', async () => {
  const actual = await vi.importActual<typeof import('../../utils/svgRenderer')>('../../utils/svgRenderer');
  return {
    ...actual,
    SVGRenderer: {
      ...actual.SVGRenderer,
      renderToImage: renderToImageMock,
    },
  };
});

describe('PlayerScoreRenderer', () => {
  beforeEach(() => {
    localStorage.setItem('playerScoreRender_playerName', 'Alice');
    localStorage.setItem(
      'playerScoreRender_scores',
      JSON.stringify([{ id: 's1', song_name: 'Chronostasis', score: 1000000, acc: 100, difficulty: 'IN' }]),
    );
    vi.stubGlobal('alert', vi.fn());
    const createObjectURLMock = vi.fn(() => 'blob:rendered-png');
    const revokeObjectURLMock = vi.fn();
    vi.stubGlobal(
      'URL',
      new Proxy(URL, {
        get(target, prop, receiver) {
          if (prop === 'createObjectURL') return createObjectURLMock;
          if (prop === 'revokeObjectURL') return revokeObjectURLMock;
          return Reflect.get(target, prop, receiver);
        },
      }),
    );
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('re-enables render button after successful render', async () => {
    generateUserBnSVGMock.mockResolvedValueOnce('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    renderToImageMock.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    render(<PlayerScoreRenderer />);
    const button = await screen.findByRole('button', { name: '渲染成绩' });
    expect((button as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.getByRole('img', { name: '渲染结果' })).toBeTruthy();
    });
    const doneButton = screen.getByRole('button', { name: '渲染成绩' }) as HTMLButtonElement;
    expect(doneButton.disabled).toBe(false);
  });

  it('re-enables render button when fetching SVG fails', async () => {
    generateUserBnSVGMock.mockRejectedValueOnce(new Error('svg fetch failed'));

    render(<PlayerScoreRenderer />);
    const button = await screen.findByRole('button', { name: '渲染成绩' });

    fireEvent.click(button);

    await waitFor(() => {
      expect(globalThis.alert).toHaveBeenCalledWith('错误: svg fetch failed');
    });
    const recoveredButton = screen.getByRole('button', { name: '渲染成绩' }) as HTMLButtonElement;
    expect(recoveredButton.disabled).toBe(false);
  });

  it('re-enables render button when rendering and fallback both fail', async () => {
    generateUserBnSVGMock.mockResolvedValueOnce('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    renderToImageMock
      .mockRejectedValueOnce(new Error('canvas failure'))
      .mockRejectedValueOnce(new Error('canvas failure'));
    generateUserBnImageMock.mockRejectedValueOnce(new Error('fallback failure'));

    render(<PlayerScoreRenderer />);
    const button = await screen.findByRole('button', { name: '渲染成绩' });

    fireEvent.click(button);

    await waitFor(() => {
      expect(globalThis.alert).toHaveBeenCalledWith('错误: canvas failure');
    });
    const recoveredButton = screen.getByRole('button', { name: '渲染成绩' }) as HTMLButtonElement;
    expect(recoveredButton.disabled).toBe(false);
  });
});
