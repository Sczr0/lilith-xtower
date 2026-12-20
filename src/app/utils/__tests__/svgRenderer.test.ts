import { describe, expect, it, vi } from 'vitest';
import {
  SVGRenderer,
  embedSvgExternalImagesAsObjectUrls,
  injectSvgStyle,
  injectSvgImageCrossOrigin,
  inlineSvgExternalImages,
  parseSvgDimensions,
  rewriteSvgImageUrlsToSameOriginProxy,
  rewriteCssRelativeUrls,
  sanitizeSvgXmlText,
} from '../svgRenderer';

describe('parseSvgDimensions', () => {
  it('parses width/height attributes', () => {
    const svg = '<svg width="1200" height="4812" viewBox="0 0 1200 4812"></svg>';
    expect(parseSvgDimensions(svg)).toEqual({ width: 1200, height: 4812 });
  });

  it('falls back to viewBox when width/height are not numeric', () => {
    const svg = '<svg width="100%" height="100%" viewBox="0 0 800 600"></svg>';
    expect(parseSvgDimensions(svg)).toEqual({ width: 800, height: 600 });
  });

  it('returns null when svg tag is missing', () => {
    expect(parseSvgDimensions('<div />')).toBeNull();
  });
});

describe('injectSvgImageCrossOrigin', () => {
  it('injects crossorigin for external image href', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://somnia.xtower.site/a.png" /></svg>';
    const patched = injectSvgImageCrossOrigin(svg);
    expect(patched).toContain('<image crossorigin="anonymous"');
  });

  it('injects crossorigin for protocol-relative href', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="//somnia.xtower.site/a.png" /></svg>';
    const patched = injectSvgImageCrossOrigin(svg);
    expect(patched).toContain('<image crossorigin="anonymous"');
  });

  it('does not touch data urls', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/png;base64,xxx" /></svg>';
    expect(injectSvgImageCrossOrigin(svg)).toEqual(svg);
  });

  it('does not overwrite existing crossorigin', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image crossorigin="use-credentials" href="https://somnia.xtower.site/a.png" /></svg>';
    expect(injectSvgImageCrossOrigin(svg)).toContain('crossorigin="use-credentials"');
  });
});

describe('rewriteSvgImageUrlsToSameOriginProxy', () => {
  it('rewrites somnia absolute webp url to same-origin proxy', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://somnia.xtower.site/lilith/ill/a.webp" /></svg>';
    const out = rewriteSvgImageUrlsToSameOriginProxy(svg);
    expect(out).toContain(
      'href="/api/proxy/image?url=https%3A%2F%2Fsomnia.xtower.site%2Flilith%2Fill%2Fa.webp"',
    );
  });

  it('does not rewrite non-allowed hosts', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/lilith/ill/a.webp" /></svg>';
    const out = rewriteSvgImageUrlsToSameOriginProxy(svg);
    expect(out).toContain('href="https://example.com/lilith/ill/a.webp"');
    expect(out).not.toContain('/api/proxy/image?url=');
  });

  it('rewrites root-relative href with baseUrl when host is allowed', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="/lilith/ill/a.webp" /></svg>';
    const out = rewriteSvgImageUrlsToSameOriginProxy(svg, {
      baseUrl: 'https://somnia.xtower.site/any/path',
    });
    expect(out).toContain(
      'href="/api/proxy/image?url=https%3A%2F%2Fsomnia.xtower.site%2Flilith%2Fill%2Fa.webp"',
    );
  });
});

describe('injectSvgStyle', () => {
  it('escapes ampersands in injected css for xml parser', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const out = injectSvgStyle(svg, 'svg{font-family:"A & B";}');
    expect(out).toContain('A &amp; B');
  });

  it('does not double-escape existing entities', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const out = injectSvgStyle(svg, 'svg{font-family:"A &amp; B";}');
    expect(out).toContain('A &amp; B');
    expect(out).not.toContain('&amp;amp;');
  });
});

describe('inlineSvgExternalImages', () => {
  it('inlines external images as data urls', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://somnia.xtower.site/a.png" /></svg>';

    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as unknown as typeof fetch;

    const out = await inlineSvgExternalImages(svg, { maxCount: 10 });
    expect(out).toContain('href="data:image/png;base64,');
  });

  it('does not use proxy fallback when allowProxyFallback is false', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png" /></svg>';

    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => {
      void _url;
      throw new Error('network error');
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const out = await inlineSvgExternalImages(svg, { maxCount: 10, allowProxyFallback: false });
    expect(out).toContain('href="https://example.com/a.png"');

    const calledUrls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(calledUrls).toEqual(['https://example.com/a.png']);
  });

  it('decodes xml character references in href before fetching', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/a.png?x=1&amp;y=2" /></svg>';
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe('https://example.com/a.png?x=1&y=2');
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const out = await inlineSvgExternalImages(svg, { maxCount: 10 });
    expect(out).toContain('href="data:image/png;base64,');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('inlines root-relative href using baseUrl', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="/a.png" /></svg>';
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe('https://example.com/a.png');
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const out = await inlineSvgExternalImages(svg, { maxCount: 10, baseUrl: 'https://example.com/demo' });
    expect(out).toContain('href="data:image/png;base64,');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws when image count exceeds max', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<image href="https://somnia.xtower.site/1.png" />' +
      '<image href="https://somnia.xtower.site/2.png" />' +
      '</svg>';
    await expect(() => inlineSvgExternalImages(svg, { maxCount: 1 })).rejects.toThrow('外链图片过多');
  });

  it('skips failed fetch and continues exporting', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<image href="https://somnia.xtower.site/a.png" />' +
      '<image href="https://somnia.xtower.site/b.png" />' +
      '</svg>';

    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/b.png')) throw new Error('network error');
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const out = await inlineSvgExternalImages(svg, { maxCount: 10 });
    expect(out).toContain('href="data:image/png;base64,');
    expect(out).toContain('href="https://somnia.xtower.site/b.png"');
  });

  it('skips non-image responses and continues exporting', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<image href="https://somnia.xtower.site/a.png" />' +
      '<image href="https://somnia.xtower.site/b.png" />' +
      '</svg>';

    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/b.png')) {
        return new Response('<html>not an image</html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const out = await inlineSvgExternalImages(svg, { maxCount: 10 });
    expect(out).toContain('href="data:image/png;base64,');
    expect(out).toContain('href="https://somnia.xtower.site/b.png"');
  });
});

describe('embedSvgExternalImagesAsObjectUrls', () => {
  it('replaces external href with blob url and returns revoke', async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const created: string[] = [];
    URL.createObjectURL = ((_blob: Blob) => {
      void _blob;
      const u = `blob:mock-${created.length}`;
      created.push(u);
      return u;
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as unknown as typeof URL.revokeObjectURL;

    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })) as unknown as typeof fetch;

    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://somnia.xtower.site/a.png" /></svg>';
    const embedded = await embedSvgExternalImagesAsObjectUrls(svg, { maxCount: 10, concurrency: 2 });
    expect(embedded.svgText).toContain('href="blob:mock-0"');
    expect(Array.isArray(embedded.objectUrls)).toBe(true);
    expect(typeof embedded.revoke).toBe('function');

    embedded.revoke();

    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it('replaces root-relative href using baseUrl', async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = ((_blob: Blob) => {
      void _blob;
      return 'blob:mock-0';
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as unknown as typeof URL.revokeObjectURL;

    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      expect(String(url)).toBe('https://example.com/a.png');
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="/a.png" /></svg>';
    const embedded = await embedSvgExternalImagesAsObjectUrls(svg, { maxCount: 10, concurrency: 2, baseUrl: 'https://example.com/demo' });
    expect(embedded.svgText).toContain('href="blob:mock-0"');
    expect(Array.isArray(embedded.objectUrls)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    embedded.revoke();

    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  it('skips failed fetch and keeps original href', async () => {
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    const created: string[] = [];
    URL.createObjectURL = ((_blob: Blob) => {
      void _blob;
      const u = `blob:mock-${created.length}`;
      created.push(u);
      return u;
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = (() => {}) as unknown as typeof URL.revokeObjectURL;

    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.endsWith('/b.png')) throw new Error('network error');
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<image href="https://somnia.xtower.site/a.png" />' +
      '<image href="https://somnia.xtower.site/b.png" />' +
      '</svg>';
    const embedded = await embedSvgExternalImagesAsObjectUrls(svg, { maxCount: 10, concurrency: 2 });
    expect(embedded.svgText).toContain('href="blob:mock-0"');
    expect(embedded.svgText).toContain('href="https://somnia.xtower.site/b.png"');
    expect(embedded.objectUrls).toHaveLength(1);

    embedded.revoke();

    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });
});

describe('rewriteCssRelativeUrls', () => {
  it('rewrites ./ paths with quotes', () => {
    const css = '@font-face{src:url("./a.woff2") format("woff2");}';
    expect(rewriteCssRelativeUrls(css, 'https://example.com/fonts/pack/')).toContain(
      'url("https://example.com/fonts/pack/a.woff2")',
    );
  });

  it('rewrites ./ paths without quotes', () => {
    const css = '@font-face{src:url(./a.woff2) format("woff2");}';
    expect(rewriteCssRelativeUrls(css, 'https://example.com/fonts/pack')).toContain(
      'url("https://example.com/fonts/pack/a.woff2")',
    );
  });
});

describe('sanitizeSvgXmlText', () => {
  it('escapes bare ampersands', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>1 & 2</text></svg>';
    const out = sanitizeSvgXmlText(svg);
    expect(out.fixed).toBeGreaterThan(0);
    expect(out.text).toContain('1 &amp; 2');
  });

  it('escapes undefined named entities', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>&nbsp;</text></svg>';
    const out = sanitizeSvgXmlText(svg);
    expect(out.fixed).toBeGreaterThan(0);
    expect(out.text).toContain('&amp;nbsp;');
  });

  it('does not touch CDATA', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a&b]]></style></svg>';
    const out = sanitizeSvgXmlText(svg);
    expect(out.fixed).toBe(0);
    expect(out.text).toBe(svg);
  });
});

describe('SVGRenderer resource & font cache cleanup', () => {
  it('recovers font pack css cache after a failed fetch', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(
        new Response('@font-face{font-family:"Hybrid";src:url(./a.woff2);}', { status: 200 }),
      );
    const appendChildMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', {
      fonts: undefined,
      querySelector: vi.fn().mockReturnValue(null),
      createElement: vi.fn(() => ({ setAttribute: vi.fn(), textContent: '' })),
      head: { appendChild: appendChildMock },
    });
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString() {
          return {
            documentElement: {
              querySelector: () => ({ textContent: 'bad svg' }),
            },
          };
        }
      },
    );

    try {
      await expect(
        SVGRenderer.renderToImage('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          fontPackId: 'source-han-sans-saira-hybrid-5446',
          baseUrl: 'https://example.com',
        }),
      ).rejects.toThrow(/Failed to load font pack css/);

      await expect(
        SVGRenderer.renderToImage('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
          fontPackId: 'source-han-sans-saira-hybrid-5446',
          baseUrl: 'https://example.com',
        }),
      ).rejects.toThrow(/Invalid SVG/);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(appendChildMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('revokes embedded image object URLs when renderToImage throws after embedding', async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } }));
    const createObjectUrlMock = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-image-1');
    const revokeObjectUrlMock = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
      decode() {
        return Promise.resolve();
      }
    });
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString() {
          return {
            documentElement: {
              querySelector: () => null,
              getAttribute: () => '100',
            },
            querySelectorAll: () => [],
          };
        }
      },
    );
    vi.stubGlobal('document', {
      fonts: undefined,
      querySelector: vi.fn().mockReturnValue(null),
      createElement: vi.fn(() => ({ width: 0, height: 0, getContext: () => null })),
      head: { appendChild: vi.fn() },
    });

    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/cover.png" /></svg>';
    try {
      await expect(
        SVGRenderer.renderToImage(svg, { embedImages: 'object', embedFonts: 'none' }),
      ).rejects.toThrow(/Failed to get canvas context/);
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:mock-image-1');
    } finally {
      createObjectUrlMock.mockRestore();
      revokeObjectUrlMock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('replaces prefix-overlapping image URLs in a single pass and emits progress during fetches', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const byte = url.includes('v=2') ? 2 : 1;
      return new Response(new Uint8Array([byte]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const progressEvents: Array<[number, number]> = [];

    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<image href="https://a.com/x.png" />' +
      '<image href="https://a.com/x.png?v=2" />' +
      '</svg>';

    try {
      const out = await inlineSvgExternalImages(svg, {
        maxCount: 10,
        concurrency: 2,
        onProgress: (done, total) => progressEvents.push([done, total]),
      });

      expect(out).toContain('href="data:image/png;base64,AQ=="');
      expect(out).toContain('href="data:image/png;base64,Ag=="');
      expect(progressEvents).toEqual([
        [1, 2],
        [2, 2],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('parses SVG with DOMParser only once and subsets font faces using binary search + chunked base64 fallback', async () => {
    const css = [
      '@font-face{font-family:"Hybrid";src:url(./hit.woff2) format("woff2");unicode-range:U+0041,U+4E00-4E05;}',
      '@font-face{font-family:"Hybrid";src:url(./miss.woff2) format("woff2");unicode-range:U+9000-9005;}',
    ].join('');
    const bigFontBytes = new Uint8Array(20_000).fill(65);

    // 伪造响应对象，避免 Buffer 被置空后 undici 读取响应体时依赖全局 Buffer
    const cssResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/css' }),
      text: async () => css,
    } as unknown as Response;
    const fontResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'font/woff2' }),
      arrayBuffer: async () => bigFontBytes.buffer,
    } as unknown as Response;
    const imageBlob = new Blob([new Uint8Array([7, 8])], { type: 'image/png' });
    const imageResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => imageBlob,
    } as unknown as Response;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.css')) return cssResponse;
      if (url.endsWith('hit.woff2')) return fontResponse;
      return imageResponse;
    });

    const parseFromStringMock = vi.fn(() => ({
      documentElement: {
        querySelector: () => null,
        getAttribute: () => '100',
      },
      querySelectorAll: () => [{ textContent: 'A' }],
    }));

    const createdBlobs: Blob[] = [];
    const OriginalBuffer = globalThis.Buffer;
    const pngBlob = new Blob(['png'], { type: 'image/png' });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('Buffer', undefined);
    const createObjSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) createdBlobs.push(obj);
      return 'blob:mock-obj';
    });
    const revokeObjSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
      decode() {
        return Promise.resolve();
      }
    });
    vi.stubGlobal(
      'DOMParser',
      class {
        parseFromString = parseFromStringMock;
      },
    );
    vi.stubGlobal('document', {
      fonts: undefined,
      querySelector: vi.fn().mockReturnValue(null),
      createElement: vi.fn(() => ({
        setAttribute: vi.fn(),
        textContent: '',
        width: 0,
        height: 0,
        getContext: () => ({
          scale: vi.fn(),
          drawImage: vi.fn(),
          fillRect: vi.fn(),
          getImageData: vi.fn(),
          putImageData: vi.fn(),
        }),
        toBlob: (callback: (blob: Blob | null) => void) => {
          callback(pngBlob);
        },
      })),
      head: { appendChild: vi.fn() },
    });

    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg">' +
      '<text>A</text>' +
      '<image href="https://cdn-font-test.example.com/cover.png" />' +
      '</svg>';

    try {
      const resultBlob = await SVGRenderer.renderToImage(svg, {
        fontPackId: 'source-han-sans-saira-hybrid-5446',
        baseUrl: 'https://cdn-font-test.example.com',
        embedFonts: 'data',
        embedImages: 'object',
      });
      expect(resultBlob.type).toBe('image/png');

      const svgBlob = createdBlobs.find((blob) => blob.type.includes('image/svg+xml'));
      expect(svgBlob).toBeTruthy();
      const renderedSvg = await svgBlob!.text();
      const base64Match = /data:font\/woff2;base64,([A-Za-z0-9+/=]+)/.exec(renderedSvg);
      expect(base64Match).toBeTruthy();
      const decodedFont = OriginalBuffer!.from(base64Match![1]!, 'base64');
      expect(decodedFont.length).toBe(bigFontBytes.length);
      expect(decodedFont.every((byte) => byte === 65)).toBe(true);

      expect(parseFromStringMock).toHaveBeenCalledTimes(1);
      const requestedUrls = fetchMock.mock.calls.map(([u]) => String(u));
      expect(requestedUrls.some((u) => u.endsWith('hit.woff2'))).toBe(true);
      expect(requestedUrls.some((u) => u.endsWith('miss.woff2'))).toBe(false);
    } finally {
      createObjSpy.mockRestore();
      revokeObjSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
