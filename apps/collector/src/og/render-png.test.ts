import { describe, expect, it } from 'vitest';
import { buildOgMeta } from './moderate.ts';
import { CARD_HEIGHT, CARD_WIDTH, parseCardParams, renderOgCardPng } from './render-png.ts';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

describe('OG deterministic 1200x630 PNG card renderer (#175)', () => {
  it('renders a valid, CRC-verified 1200x630 PNG under 40 KiB and within CPU budget', async () => {
    const meta = buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=great&t=0.5'));
    const params = parseCardParams(new URL(meta.imageUrl).searchParams);

    const t0 = performance.now();
    const png = await renderOgCardPng(params);
    const coldMs = performance.now() - t0;
    const t1 = performance.now();
    await renderOgCardPng(params);
    const warmMs = performance.now() - t1;
    console.info(
      `og card png render: cold ${coldMs.toFixed(2)} ms, warm ${warmMs.toFixed(2)} ms (${png.byteLength} B)`,
    );

    // Budget: < 15 ms Worker CPU (10x CI threshold = 150 ms per AGENTS.md Rule 9), < 40 KiB.
    expect(warmMs).toBeLessThan(150);
    expect(png.byteLength).toBeLessThan(40 * 1024);

    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
    let off = 8;
    const types: string[] = [];
    let ihdrW = 0;
    let ihdrH = 0;
    while (off < png.length) {
      const len = dv.getUint32(off, false);
      const type = String.fromCharCode(...png.subarray(off + 4, off + 8));
      types.push(type);
      if (type === 'IHDR') {
        ihdrW = dv.getUint32(off + 8, false);
        ihdrH = dv.getUint32(off + 12, false);
      }
      expect(dv.getUint32(off + 8 + len, false)).toBe(crc32(png.subarray(off + 4, off + 8 + len)));
      off += 12 + len;
    }
    expect(off).toBe(png.length);
    expect(ihdrW).toBe(CARD_WIDTH);
    expect(ihdrH).toBe(CARD_HEIGHT);
    expect(types[0]).toBe('IHDR');
    expect(types).toContain('IDAT');
    expect(types[types.length - 1]).toBe('IEND');
  });

  it('produces identical bytes for identical inputs and distinct images for day/night and ring classes', async () => {
    const dayGreatUrl = new URL(
      buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=great&t=0.5')).imageUrl,
    );
    const nightGreatUrl = new URL(
      buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=great&t=0.0')).imageUrl,
    );
    const dayBishopUrl = new URL(
      buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=bishop&t=0.5')).imageUrl,
    );

    const dayA = await renderOgCardPng(parseCardParams(dayGreatUrl.searchParams));
    const dayB = await renderOgCardPng(parseCardParams(dayGreatUrl.searchParams));
    const night = await renderOgCardPng(parseCardParams(nightGreatUrl.searchParams));
    const bishop = await renderOgCardPng(parseCardParams(dayBishopUrl.searchParams));

    expect(dayA).toEqual(dayB);
    expect(dayA).not.toEqual(night);
    expect(dayA).not.toEqual(bishop);
  });

  it('sanitizes malformed/XSS query inputs cleanly without throwing or echoing user strings', async () => {
    const params = parseCardParams(
      new URLSearchParams({
        c: '<script>evil</script>',
        t: 'NaN',
        rad: '-99999999999999',
        star: 'zz9999',
        atmo: '999',
        name: 'my-secret-xss-ring',
      }),
    );
    expect(params.ringClass).toBe('tuned');
    expect(parseCardParams(new URLSearchParams({ class: 'nonexistent' })).ringClass).toBe('tuned');
    const png = await renderOgCardPng(params);
    expect(png.byteLength).toBeGreaterThan(200);
    expect(Buffer.from(png).includes('script')).toBe(false);
    expect(Buffer.from(png).includes('secret')).toBe(false);
  });
});
