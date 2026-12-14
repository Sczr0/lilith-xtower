// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import VerifyPage from '../page';

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => ({ isAuthenticated: false }),
}));

vi.mock('../../components/SiteHeader', () => ({
  SiteHeader: () => <header />,
}));

vi.mock('../../components/PageShell', () => ({
  PageShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));

vi.mock('../../utils/pngChunks', () => ({
  extractLilithSigFromPng: () => 'lilith-sig invalid',
}));

vi.mock('../../utils/svgRenderer', () => ({
  extractSvgSignature: () => ({ hmac: 'abcd', userId: 'u1', timestamp: '0', contentHash: '0' }),
}));

vi.mock('../../utils/stego/index', () => ({
  extractWatermark: () => ({ found: false, payload: null }),
}));

describe('VerifyPage PNG pipeline', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('skips file.text(), uses object URL lifecycle, reuses one canvas across fallback, and resets canvas size', async () => {
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:verify-png');
    const revokeObjectUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const createdCanvases: Array<{ width: number; height: number }> = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      if (tagName.toLowerCase() === 'canvas') {
        const fakeCanvas = {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: vi.fn(),
            getImageData: () => ({ data: new Uint8ClampedArray(64 * 64 * 4), width: 64, height: 64 }),
          }),
        };
        createdCanvases.push(fakeCanvas);
        return fakeCanvas as unknown as HTMLCanvasElement;
      }
      return origCreateElement(tagName);
    });

    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 64;
        naturalHeight = 64;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );

    const { container } = render(<VerifyPage />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;

    const textSpy = vi.fn(async () => '');
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'export.png', { type: 'image/png' });
    Object.defineProperty(pngFile, 'text', { value: textSpy });
    Object.defineProperty(pngFile, 'arrayBuffer', {
      value: async () => new Uint8Array([137, 80, 78, 71]).buffer,
    });

    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    await waitFor(() => {
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:verify-png');
    });

    expect(textSpy).not.toHaveBeenCalled();
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(createdCanvases).toHaveLength(1);
    expect(createdCanvases[0]!.width).toBe(0);
    expect(createdCanvases[0]!.height).toBe(0);
  });
});
