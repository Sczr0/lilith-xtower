import { describe, expect, it } from 'vitest';
import { extractLilithSigFromPng, extractPngTextChunk, injectPngTextChunkSync } from '../pngChunks';

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];

function makeMinimalPng(): ArrayBuffer {
  // 8B sig + 25B IHDR (13B data) + 12B IDAT (0B data) + 12B IEND
  const buf = new Uint8Array(8 + 25 + 12 + 12);
  buf.set(PNG_SIG, 0);
  // IHDR: len=13
  buf.set([0, 0, 0, 13, 73, 72, 68, 82], 8);
  // IDAT: len=0
  buf.set([0, 0, 0, 0, 73, 68, 65, 84], 8 + 25);
  // IEND: len=0
  buf.set([0, 0, 0, 0, 73, 69, 78, 68], 8 + 25 + 12);
  return buf.buffer;
}

describe('pngChunks', () => {
  it('injects and extracts lilith-sig tEXt chunk round-trip', () => {
    const base = makeMinimalPng();
    const injected = injectPngTextChunkSync(base, 'lilith-sig', 'lilith-sig:v3:hmac=abc:t=123');
    expect(extractLilithSigFromPng(injected)).toBe('lilith-sig:v3:hmac=abc:t=123');
  });

  it('does not hang on crafted chunk length 0xFFFFFFF4 (-12 signed)', () => {
    // 8B sig + 12B crafted chunk with len = 0xFFFFFFF4 (which signed << 24 gives -12)
    const malicious = new Uint8Array(20);
    malicious.set(PNG_SIG, 0);
    malicious.set([0xff, 0xff, 0xff, 0xf4, 0x74, 0x45, 0x58, 0x74, 0, 0, 0, 0], 8);

    expect(extractPngTextChunk(malicious.buffer, 'lilith-sig')).toBeNull();
    expect(() => injectPngTextChunkSync(malicious.buffer, 'lilith-sig', 'x')).toThrow('PNG 数据块损坏');
  });
});
