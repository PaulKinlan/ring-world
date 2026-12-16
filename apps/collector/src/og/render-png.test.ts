import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { buildOgMeta } from './moderate.ts';
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  type OgRenderParams,
  parseCardParams,
  renderOgCardPng,
} from './render-png.ts';
import { canonicalOgCardUrl, handleOgCard } from './route.ts';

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
    const params = parseCardParams(new URL(meta.fallbackImageUrl).searchParams);

    const png = await renderOgCardPng(params);
    const m = await measureBudget(() => renderOgCardPng(params), {
      rounds: 3,
      warmups: 1,
      pauseMs: 5,
    });
    console.info(
      `og card png render: best ${m.ms.toFixed(2)} ms, ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)} (${png.byteLength} B)`,
    );

    // Budget: < 15 ms Worker CPU; fail at 10x (AGENTS.md rule 9), corrected for a busy runner.
    expect(m.normalisedMs).toBeLessThan(150);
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
      buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=great&t=0.5')).fallbackImageUrl,
    );
    const nightGreatUrl = new URL(
      buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=great&t=0.0')).fallbackImageUrl,
    );
    const dayBishopUrl = new URL(
      buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=bishop&t=0.5'))
        .fallbackImageUrl,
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

  it('falls back cleanly on empty query params, direct non-finite/negative OgRenderParams, and invalid route requests', async () => {
    // Empty/whitespace query params must use defaults rather than coercing "" -> 0.
    const emptyParams = parseCardParams(
      new URLSearchParams({ t: '', rad: '   ', w: '', atmo: '', ocean: '' }),
    );
    expect(emptyParams.t).toBe(0.5);
    expect(emptyParams.radiusKm).toBe(347_000);
    expect(emptyParams.widthKm).toBe(14_400);
    expect(emptyParams.atmosphereDensity).toBe(1);
    expect(emptyParams.oceanFraction).toBe(0.45);

    const nullParams = parseCardParams(null as unknown as URLSearchParams);
    expect(nullParams.ringClass).toBe('tuned');

    // Direct renderOgCardPng calls with NaN / negative / nullish fields stay valid & deterministic.
    const baseline = await renderOgCardPng(nullParams);
    const corrupted = await renderOgCardPng({
      ringClass: 'invalid',
      t: Number.NaN,
      radiusKm: -100,
      widthKm: -50,
      starRgb: [Number.NaN, 240, 210],
      atmosphereDensity: Number.NaN,
      oceanFraction: Number.NaN,
      seed: Number.NaN,
      verifiedTitle: 123 as unknown as string,
    });
    expect(corrupted).toEqual(baseline);

    const negativeT = await renderOgCardPng({
      ...nullParams,
      t: -0.25,
    });
    const wrappedT = await renderOgCardPng({
      ...nullParams,
      t: 0.75,
    });
    expect(negativeT).toEqual(wrappedT);

    const fromNull = await renderOgCardPng(null as unknown as OgRenderParams);
    expect(fromNull).toEqual(baseline);

    const badReqRes = await handleOgCard(null as unknown as Request);
    expect(badReqRes.status).toBe(400);
    const badUrlRes = await handleOgCard({ method: 'GET', url: 'not a valid url' } as Request);
    expect(badUrlRes.status).toBe(400);
  });

  it('canonicalizes cache keys (ignoring query order/UTM) and serves HEAD from caches.default (#6423)', async () => {
    const store = new Map<string, { body: ArrayBuffer; init: ResponseInit }>();
    const matchSpy = vi.fn(async (req: RequestInfo | URL) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      const entry = store.get(key);
      return entry ? new Response(entry.body.slice(0), entry.init) : undefined;
    });
    const putSpy = vi.fn(async (req: RequestInfo | URL, res: Response) => {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
      const body = await res.arrayBuffer();
      store.set(key, { body, init: { status: res.status, headers: new Headers(res.headers) } });
    });

    const g = globalThis as { caches?: CacheStorage & { default?: Cache } };
    const origCaches = g.caches;
    Object.defineProperty(g, 'caches', {
      configurable: true,
      writable: true,
      value: { default: { match: matchSpy, put: putSpy } },
    });
    try {
      const first = await handleOgCard(
        new Request('https://arcward.app/_/og/card.png?t=0.50&class=great&utm_source=test'),
      );
      expect(first.status).toBe(200);
      expect(putSpy).toHaveBeenCalledTimes(1);
      const expectedKey = canonicalOgCardUrl(
        'https://arcward.app',
        parseCardParams(new URLSearchParams('c=great&t=0.5')),
      );
      expect(store.has(expectedKey)).toBe(true);
      const bytes1 = new Uint8Array(await first.arrayBuffer());

      // Reordered query params + alias + tracking params hit the canonical key without re-putting.
      const second = await handleOgCard(
        new Request('https://arcward.app/_/og/card.png?c=great&t=0.5&fbclid=xyz'),
      );
      expect(second.status).toBe(200);
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect(new Uint8Array(await second.arrayBuffer())).toEqual(bytes1);

      // HEAD hits the same canonical cache entry with empty body and matching Content-Length.
      const head = await handleOgCard(
        new Request('https://arcward.app/_/og/card.png?class=great&t=0.50', { method: 'HEAD' }),
      );
      expect(head.status).toBe(200);
      expect(head.headers.get('Content-Length')).toBe(String(bytes1.byteLength));
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect((await head.arrayBuffer()).byteLength).toBe(0);
    } finally {
      Object.defineProperty(g, 'caches', {
        configurable: true,
        writable: true,
        value: origCaches,
      });
    }
  });

  it('normalizes mixed-case glyphs via GLYPH_LUT and validates unrolled chunk CRCs across themes', async () => {
    const base = parseCardParams(new URLSearchParams('class=great&t=0.88'));
    const lowerPng = await renderOgCardPng({
      ...base,
      title: 'amber hollow',
      subtitle: 'a-z 0..9 ?',
    });
    const upperPng = await renderOgCardPng({
      ...base,
      title: 'AMBER HOLLOW',
      subtitle: 'A-Z 0..9 ?',
    });
    expect(lowerPng).toEqual(upperPng);

    // Verify every PNG chunk CRC against the reference bit-by-bit crc32 (including tail lengths % 4 !== 0).
    const dv = new DataView(lowerPng.buffer, lowerPng.byteOffset, lowerPng.byteLength);
    let off = 8;
    const types: string[] = [];
    while (off < lowerPng.byteLength) {
      const len = dv.getUint32(off);
      const type = String.fromCharCode(
        lowerPng[off + 4] ?? 0,
        lowerPng[off + 5] ?? 0,
        lowerPng[off + 6] ?? 0,
        lowerPng[off + 7] ?? 0,
      );
      types.push(type);
      const expectedCrc = dv.getUint32(off + 8 + len);
      expect(crc32(lowerPng.subarray(off + 4, off + 8 + len))).toBe(expectedCrc);
      off += 12 + len;
    }
    expect(off).toBe(lowerPng.byteLength);
    expect(types).toEqual(['IHDR', 'PLTE', 'IDAT', 'IEND']);
  });
});
