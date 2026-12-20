// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BnImageGenerator } from '../BnImageGenerator';

const { generateBestNImageMock, clearResultMock } = vi.hoisted(() => ({
  generateBestNImageMock: vi.fn(),
  clearResultMock: vi.fn(),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));

vi.mock('../../contexts/GenerationContext', () => ({
  useGenerationBusy: () => false,
  useGenerationManager: () => ({
    startTask: (_key: string, task: () => Promise<unknown>) => task(),
    clearResult: clearResultMock,
  }),
}));

vi.mock('../../lib/api/image', () => ({
  ImageAPI: { generateBestNImage: generateBestNImageMock },
  BestNTheme: undefined,
}));

describe('BnImageGenerator', () => {
  beforeEach(() => {
    generateBestNImageMock.mockReset();
    clearResultMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('re-enables the generate button after an upstream fetch rejection', async () => {
    generateBestNImageMock.mockRejectedValue(new Error('upstream render failed'));

    render(<BnImageGenerator showTitle={false} showDescription={false} />);
    const button = screen.getByRole('button', { name: '生成图片' }) as HTMLButtonElement;
    fireEvent.click(button);

    expect(await screen.findByText('upstream render failed')).toBeTruthy();
    const recoveredButton = screen.getByRole('button', { name: '生成图片' }) as HTMLButtonElement;
    expect(recoveredButton.disabled).toBe(false);

    fireEvent.click(recoveredButton);
    await waitFor(() => {
      expect(generateBestNImageMock).toHaveBeenCalledTimes(2);
    });
  });
});
