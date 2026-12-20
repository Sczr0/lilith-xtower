// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import VerifyPage from '../page';

const { extractLilithSigMock, extractSvgSignatureMock, extractWatermarkMock } = vi.hoisted(() => ({
  extractLilithSigMock: vi.fn(),
  extractSvgSignatureMock: vi.fn(),
  extractWatermarkMock: vi.fn(),
}));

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
  extractLilithSigFromPng: extractLilithSigMock,
}));

vi.mock('../../utils/svgRenderer', () => ({
  extractSvgSignature: extractSvgSignatureMock,
}));

vi.mock('../../utils/stego/index', () => ({
  extractWatermark: extractWatermarkMock,
}));

function installPngEnvironment(imageError = false) {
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
        queueMicrotask(() => {
          if (imageError) this.onerror?.();
          else this.onload?.();
        });
      }
    },
  );

  return { createObjectUrlSpy, revokeObjectUrlSpy, createdCanvases };
}

function makePngFile() {
  const textSpy = vi.fn(async () => '');
  const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'export.png', { type: 'image/png' });
  Object.defineProperty(pngFile, 'text', { value: textSpy });
  Object.defineProperty(pngFile, 'arrayBuffer', {
    value: async () => new Uint8Array([137, 80, 78, 71]).buffer,
  });
  return { pngFile, textSpy };
}

describe('VerifyPage PNG pipeline', () => {
  beforeEach(() => {
    extractLilithSigMock.mockReset().mockReturnValue('lilith-sig invalid');
    extractSvgSignatureMock.mockReset().mockReturnValue({
      hmac: 'abcd',
      userId: 'u1',
      timestamp: '0',
      contentHash: '0',
    });
    extractWatermarkMock.mockReset().mockReturnValue({ found: false, payload: null });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('skips file.text(), uses object URL lifecycle, reuses one canvas across fallback, and resets canvas size', async () => {
    const { createObjectUrlSpy, revokeObjectUrlSpy, createdCanvases } = installPngEnvironment();
    const { container } = render(<VerifyPage />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const { pngFile, textSpy } = makePngFile();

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

  it('returns png-found from plan A without falling back to brute-force scanning', async () => {
    const { revokeObjectUrlSpy, createdCanvases } = installPngEnvironment();
    extractLilithSigMock.mockReturnValue('lilith-sig: signed');
    extractSvgSignatureMock.mockReturnValue({
      hmac: 'ab'.repeat(32),
      userId: 'u1',
      timestamp: '0',
      contentHash: '0',
    });
    extractWatermarkMock.mockReturnValue({
      found: true,
      payload: {
        magic: 0,
        version: 1,
        sigHash: new Uint8Array(32),
        timestamp: 1_700_000_000,
        userId: new TextEncoder().encode('user1234'),
        contentHash: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
      },
    });

    const { container } = render(<VerifyPage />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const { pngFile } = makePngFile();
    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    expect(await screen.findByText('检测到隐写溯源标识')).toBeTruthy();
    expect(screen.queryByText('未检测到隐写溯源标识')).toBeNull();
    expect(extractWatermarkMock).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('user1234')).toBeTruthy();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:verify-png');
    expect(createdCanvases).toHaveLength(1);
  });

  it('revokes the object URL and shows an error when the image fails to load', async () => {
    const { revokeObjectUrlSpy } = installPngEnvironment(true);
    const { container } = render(<VerifyPage />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const { pngFile } = makePngFile();

    fireEvent.change(fileInput, { target: { files: [pngFile] } });

    expect(await screen.findByText('图片加载失败')).toBeTruthy();
    expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:verify-png');
  });
});
