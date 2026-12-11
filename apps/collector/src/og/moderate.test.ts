import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  dateOfDay,
  dayNumber,
  formatAddress,
  randomRingName,
  ringOfTheDay,
} from '@arcward/address';
import { describe, expect, it } from 'vitest';
import { escapeHtml, injectOgMeta } from './html.ts';
import {
  buildDayOgMeta,
  buildHomeOgMeta,
  buildOgMeta,
  isDayPath,
  isVerifiedPreviewRingName,
  normalizePreviewRingClass,
} from './moderate.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_INDEX_HTML_PATH = resolve(HERE, '../../../../apps/web/index.html');

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('OG ring name moderation & metadata (#175)', () => {
  it('accepts curated reference rings and @arcward/address generated names while rejecting typed text', () => {
    expect(isVerifiedPreviewRingName('amber-hollow')).toBe(true);
    expect(isVerifiedPreviewRingName('bishop-vista')).toBe(true);
    expect(isVerifiedPreviewRingName('quiet-band')).toBe(true);

    const rand = mulberry32(42);
    for (let i = 0; i < 40; i += 1) {
      const name = randomRingName(rand);
      expect(isVerifiedPreviewRingName(name), name).toBe(true);
    }

    expect(isVerifiedPreviewRingName('')).toBe(false);
    expect(isVerifiedPreviewRingName('my-custom-ring')).toBe(false);
    expect(isVerifiedPreviewRingName('hello-world')).toBe(false);
    expect(isVerifiedPreviewRingName('fuck-test')).toBe(false);
    expect(isVerifiedPreviewRingName('bar-shit')).toBe(false);
    expect(isVerifiedPreviewRingName('a'.repeat(80))).toBe(false);
  });

  it('includes verified names and omits ?flags= from canonicalUrl', () => {
    const meta = buildOgMeta(
      new URL(
        'https://arcward.app/r/amber-hollow/tavu-mirel?t=0.5&class=great&flags=postcard,craft',
      ),
    );
    expect(meta.title).toBe('amber-hollow — Great Ring · Arcward');
    expect(meta.description).toContain('Untouched ring');
    expect(meta.description).toContain('Great Ring');
    expect(meta.description).toContain('tavu-mirel');
    expect(meta.description).toContain('12:00');
    expect(meta.canonicalUrl).toBe(
      'https://arcward.app/r/amber-hollow/tavu-mirel?t=0.5&class=great',
    );
    expect(meta.imageUrl).toBe('https://arcward.app/og/world-great.jpg');
    expect(meta.imageType).toBe('image/jpeg');
    expect(meta.fallbackImageUrl.startsWith('https://arcward.app/_/og/card.png?')).toBe(true);
    expect(meta.fallbackImageType).toBe('image/png');
    expect(meta.imageWidth).toBe(1200);
    expect(meta.imageHeight).toBe(630);
    expect(meta.imageAlt).toContain('Ring');
  });

  it('resolves root / home.jpg metadata and all world OG card variants cleanly (#4823)', () => {
    const home = buildHomeOgMeta(new URL('https://preview.arcward.app/'));
    expect(home.title).toContain('Arcward');
    expect(home.canonicalUrl).toBe('https://preview.arcward.app/');
    expect(home.imageUrl).toBe('https://preview.arcward.app/og/home.jpg');
    expect(home.imageType).toBe('image/jpeg');
    expect(home.imageWidth).toBe(1200);
    expect(home.imageHeight).toBe(630);
    expect(home.fallbackImageUrl).toContain('https://preview.arcward.app/_/og/card.png?');

    const cases = [
      ['https://arcward.app/r/amber-hollow?class=small&t=0.5', '/og/world-small.jpg'],
      ['https://arcward.app/r/amber-hollow?class=tuned&t=0.5', '/og/world-tuned.jpg'],
      ['https://arcward.app/r/amber-hollow?class=bishop&t=0.5', '/og/world-bishop.jpg'],
      ['https://arcward.app/r/amber-hollow?class=orbital&t=0.5', '/og/world-orbital.jpg'],
      ['https://arcward.app/r/amber-hollow?class=great&t=0.5', '/og/world-great.jpg'],
      ['https://arcward.app/r/island-three', '/og/world-island-three.jpg'],
      ['https://arcward.app/w/island-three-banded', '/og/world-island-three-banded.jpg'],
      ['https://arcward.app/r/amber-hollow?ends=caps&bands=6', '/og/world-island-three-banded.jpg'],
      ['https://arcward.app/r/tavu-mirel?gen=topopolis-v1', '/og/world-topopolis.jpg'],
      ['https://arcward.app/w/heavens-river', '/og/world-topopolis.jpg'],
      ['https://arcward.app/r/amber-hollow?class=great&t=0.1', '/og/world-dusk.jpg'],
      ['https://arcward.app/r/amber-hollow?class=great&t=0.85', '/og/world-dusk.jpg'],
    ] as const;

    for (const [href, expectedPath] of cases) {
      const m = buildOgMeta(new URL(href));
      expect(m.imagePath, href).toBe(expectedPath);
      expect(m.imageUrl, href).toBe(`https://arcward.app${expectedPath}`);
      expect(m.imageType, href).toBe('image/jpeg');
    }
  });

  it('never leaks unverified typed ring names or XSS payloads into public OG fields', () => {
    const payload = `"'<script>alert(1)</script>-custom-ring`;
    const meta = buildOgMeta(
      new URL(
        `https://arcward.app/r/${encodeURIComponent(payload)}?class=bishop&t=0.25&flags=craft`,
      ),
    );
    expect(meta.title).toBe('Bishop Ring · Arcward');
    expect(meta.title.toLowerCase()).not.toContain('script');
    expect(meta.title.toLowerCase()).not.toContain('custom');
    expect(meta.description.toLowerCase()).not.toContain('script');
    expect(meta.description.toLowerCase()).not.toContain('custom');
    expect(meta.imageAlt.toLowerCase()).not.toContain('script');
    expect(meta.imageUrl.toLowerCase()).not.toContain('script');
    expect(meta.imageUrl.toLowerCase()).not.toContain('custom');
    expect(meta.canonicalUrl).toBe('https://arcward.app/');
    expect(meta.description).toContain('Bishop Ring');
    expect(meta.description).toContain('06:00');
  });

  it('handles shared /w/ links with verified and unverified names', () => {
    const verified = buildOgMeta(new URL('https://arcward.app/w/amber-hollow?t=0.75'));
    expect(verified.title).toBe('amber-hollow — Tuned Ring · Arcward');
    expect(verified.description).toContain('Shared world');
    expect(verified.canonicalUrl).toBe('https://arcward.app/w/amber-hollow?t=0.75');

    const unverified = buildOgMeta(new URL('https://arcward.app/w/secret-clubhouse/1,2'));
    expect(unverified.title).not.toContain('secret');
    expect(unverified.description).toContain('Shared world');
    expect(unverified.description).not.toContain('secret');
    expect(unverified.canonicalUrl).toBe('https://arcward.app/');

    const bogusClass = buildOgMeta(new URL('https://arcward.app/r/amber-hollow?class=nonexistent'));
    expect(bogusClass.title).toBe('amber-hollow — Tuned Ring · Arcward');
    expect(bogusClass.description).toContain('Tuned Ring');
    expect(bogusClass.imageUrl).toBe('https://arcward.app/og/world-tuned.jpg');
    expect(bogusClass.fallbackImageUrl).toContain('c=tuned');

    for (const star of ['__proto__', 'toString', 'constructor']) {
      const protoStar = buildOgMeta(new URL(`https://arcward.app/r/amber-hollow?star=${star}`));
      expect(protoStar.imageUrl).toBe('https://arcward.app/og/world-tuned.jpg');
      expect(protoStar.fallbackImageUrl).toMatch(/star=[0-9a-f]{6}/);
    }
  });

  it('prevents String.prototype.replace $ pattern injection, strips static ETag, and preserves null-body HEAD (#932)', async () => {
    const base = buildOgMeta(new URL('https://arcward.app/r/amber-hollow'));
    const trickyMeta = {
      ...base,
      title: `amber-hollow $& $' $\` $$`,
      canonicalUrl: `https://arcward.app/r/amber-hollow/deep/$'$$$&$\``,
    };
    const template =
      '<!doctype html><html><head><title>Arcward</title></head><body><script>boot()</script></body></html>';
    const injected = await injectOgMeta(
      new Response(template, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', etag: '"static-etag"' },
      }),
      trickyMeta,
    );
    expect(injected.headers.get('etag')).toBeNull();
    expect(injected.headers.get('content-length')).toBeNull();
    const out = await injected.text();
    // Exact single <title> tag — never duplicated or expanded inside href/content attributes.
    expect(out.match(/<title>/g)).toHaveLength(1);
    expect(out.match(/<script>/g)).toHaveLength(1);
    expect(out).toContain(
      '<link rel="canonical" href="https://arcward.app/r/amber-hollow/deep/$&#39;$$$&amp;$`">',
    );

    const headRes = await injectOgMeta(
      new Response(null, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-length': '123',
          etag: '"static-etag"',
        },
      }),
      base,
    );
    expect(headRes.body).toBeNull();
    expect(headRes.headers.get('etag')).toBeNull();
    expect(headRes.headers.get('content-length')).toBeNull();
    expect(await headRes.text()).toBe('');
  });

  it('guards non-string inputs, opaque URL origins, and nullish injectOgMeta args', async () => {
    expect(escapeHtml(null as unknown as string)).toBe('');
    expect(normalizePreviewRingClass(123 as unknown as string)).toBe('tuned');
    expect(isVerifiedPreviewRingName(null as unknown as string)).toBe(false);

    const opaque = buildOgMeta(new URL('data:text/plain,hello'));
    expect(opaque.canonicalUrl).toBe('https://arcward.app/');
    expect(opaque.imageUrl).toBe('https://arcward.app/og/world-tuned.jpg');
    expect(opaque.fallbackImageUrl.startsWith('https://arcward.app/_/og/card.png?')).toBe(true);

    const nullUrlMeta = buildOgMeta(null as unknown as URL);
    expect(nullUrlMeta.canonicalUrl).toBe('https://arcward.app/');

    const res = new Response('<html><head><title>x</title></head></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    expect(await injectOgMeta(res, null as never)).toBe(res);
  });

  it('replaces static fallback social tags in apps/web/index.html cleanly without duplicates (#4823)', async () => {
    const rawIndex = readFileSync(WEB_INDEX_HTML_PATH, 'utf8');
    expect(rawIndex).toContain('<link rel="icon" href="/favicon-32.png"');
    expect(rawIndex).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png"');
    expect(rawIndex).toContain(
      '<meta property="og:image" content="https://arcward.app/og/home.jpg"',
    );
    expect(rawIndex).toContain('<meta property="og:image:type" content="image/jpeg"');
    expect(rawIndex).toContain('<meta name="twitter:image:alt"');

    const previewHome = buildHomeOgMeta(new URL('https://preview.arcward.app/'));
    const injected = await injectOgMeta(
      new Response(rawIndex, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
      previewHome,
    );
    const out = await injected.text();
    expect(out.match(/<title>/g)).toHaveLength(1);
    expect(out.match(/rel="canonical"/g)).toHaveLength(1);
    expect(out.match(/name="description"/g)).toHaveLength(1);
    expect(out.match(/property="og:image"/g)).toHaveLength(1);
    expect(out.match(/property="og:image:type"/g)).toHaveLength(1);
    expect(out.match(/name="twitter:image"/g)).toHaveLength(1);
    expect(out.match(/name="twitter:image:alt"/g)).toHaveLength(1);
    expect(out).toContain('content="https://preview.arcward.app/og/home.jpg"');
    expect(out).not.toContain('https://arcward.app/og/home.jpg');

    const publicDir = resolve(HERE, '../../../../apps/web/public');
    const manifest = JSON.parse(
      readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8'),
    ) as {
      icons: { src: string; sizes: string; type: string }[];
    };
    expect(manifest.icons.some((i) => i.src === '/icon-192.png' && i.sizes === '192x192')).toBe(
      true,
    );
    expect(manifest.icons.some((i) => i.src === '/icon-512.png' && i.sizes === '512x512')).toBe(
      true,
    );
    for (const [name, size] of [
      ['favicon-32.png', 32],
      ['apple-touch-icon.png', 180],
      ['icon-192.png', 192],
      ['icon-512.png', 512],
    ] as const) {
      const bytes = new Uint8Array(readFileSync(resolve(publicDir, name)));
      expect([...bytes.subarray(0, 8)], name).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(dv.getUint32(16, false), name).toBe(size);
      expect(dv.getUint32(20, false), name).toBe(size);
    }
  });

  it('resolves /day/<date> & /day/today OG metadata, clamps future dates, and injects flag-free preboot script (#4979)', async () => {
    expect(isDayPath('/day')).toBe(true);
    expect(isDayPath('/day/')).toBe(true);
    expect(isDayPath('/day/today')).toBe(true);
    expect(isDayPath('/day/2026-12-11')).toBe(true);
    expect(isDayPath('/day/2026-12-11/')).toBe(true);
    expect(isDayPath('/day/2026-12-11/extra')).toBe(false);
    expect(isDayPath('/days')).toBe(false);
    expect(isDayPath('/r/amber-hollow')).toBe(false);

    const beforeMidnight = Date.UTC(2026, 11, 11, 23, 59, 59);
    const afterMidnight = Date.UTC(2026, 11, 12, 0, 0, 0);

    // Explicit fixed past/present date is deterministic and does not depend on "today".
    const pinnedDaily = ringOfTheDay('2026-12-11');
    const explicit = buildDayOgMeta(new URL('https://arcward.app/day/2026-12-11'), beforeMidnight);
    expect(explicit.date).toBe('2026-12-11');
    expect(explicit.dependsOnToday).toBe(false);
    expect(explicit.targetPathAndSearch).toBe(formatAddress(pinnedDaily.address));
    expect(explicit.meta.title).toContain(pinnedDaily.ring);
    expect(explicit.meta.title).toContain('Ring of 2026-12-11');
    expect(explicit.meta.description).toContain('Ring of the day (2026-12-11)');
    expect(explicit.meta.canonicalUrl).toBe('https://arcward.app/day/2026-12-11');

    // /day/today turns cleanly at 00:00 UTC and flags dependsOnToday=true for no-store caching.
    const todayBefore = buildDayOgMeta(new URL('https://arcward.app/day/today'), beforeMidnight);
    const todayAfter = buildDayOgMeta(new URL('https://arcward.app/day/today'), afterMidnight);
    expect(todayBefore.date).toBe('2026-12-11');
    expect(todayBefore.dependsOnToday).toBe(true);
    expect(todayAfter.date).toBe('2026-12-12');
    expect(todayAfter.dependsOnToday).toBe(true);
    expect(todayAfter.targetPathAndSearch).not.toBe(todayBefore.targetPathAndSearch);

    // Future and invalid dates clamp strictly to UTC today and never leak tomorrow's ring or XSS.
    for (const badHref of [
      'https://arcward.app/day/2099-01-01',
      'https://arcward.app/day/2026-12-12',
      'https://arcward.app/day/2026-02-30',
      'https://arcward.app/day/%22%3Cscript%3Ealert(1)%3C%2Fscript%3E',
    ]) {
      const clamped = buildDayOgMeta(new URL(badHref), beforeMidnight);
      expect(clamped.date, badHref).toBe('2026-12-11');
      expect(clamped.dependsOnToday, badHref).toBe(true);
      expect(clamped.targetPathAndSearch, badHref).toBe(explicit.targetPathAndSearch);
      expect(clamped.meta.title, badHref).toBe(explicit.meta.title);
      expect(clamped.meta.title.toLowerCase(), badHref).not.toContain('script');
      expect(clamped.meta.canonicalUrl, badHref).toBe('https://arcward.app/day/2026-12-11');
    }

    // Visual ?t= dusk override carries to OG image variant without allowing ?class=great spoofing.
    const duskDay = buildDayOgMeta(
      new URL('https://arcward.app/day/2026-12-11?t=0.85&class=great'),
      beforeMidnight,
    );
    expect(duskDay.meta.imagePath).toBe('/og/world-dusk.jpg');
    expect(duskDay.targetPathAndSearch).toBe(explicit.targetPathAndSearch);

    // Cylinder day in the 10-day deck resolves to world-island-three.jpg.
    let cylinderDate = '';
    const startDay = dayNumber('2026-12-11') as number;
    for (let offset = 0; offset < 10; offset += 1) {
      const candidate = dateOfDay(startDay + offset);
      if (ringOfTheDay(candidate).kind === 'cylinder') {
        cylinderDate = candidate;
        break;
      }
    }
    expect(cylinderDate).toBeTruthy();
    const cylDay = buildDayOgMeta(
      new URL(`https://arcward.app/day/${cylinderDate}`),
      afterMidnight + 20 * 86_400_000,
    );
    expect(cylDay.meta.imagePath).toBe('/og/world-island-three.jpg');

    // Synchronous preboot script rewrites location cleanly without ?flags=ring-of-the-day,
    // yields when ?flags=ring-of-the-day is present, and still runs for ?flags=no-ring-of-the-day.
    const rawHtml =
      '<!doctype html><html><head><title>Arcward</title></head><body><script type="module" src="/src/main.ts"></script></body></html>';
    const injected = await injectOgMeta(
      new Response(rawHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
      explicit.meta,
      { targetPathAndSearch: explicit.targetPathAndSearch, date: explicit.date },
    );
    const out = await injected.text();
    const scriptMatch = out.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();

    const runPreboot = (search: string, hash = '') => {
      let replacedUrl: string | null = null;
      runInNewContext(scriptMatch?.[1] ?? '', {
        URL,
        URLSearchParams,
        location: { origin: 'https://arcward.app', pathname: '/day/2026-12-11', search, hash },
        history: {
          state: null,
          replaceState: (_state: unknown, _title: string, nextUrl: string) => {
            replacedUrl = nextUrl;
          },
        },
      });
      return replacedUrl;
    };

    expect(runPreboot('')).toBe(`${explicit.targetPathAndSearch}#day=2026-12-11`);
    expect(runPreboot('?flags=postcard,telemetry', '#spot=1')).toBe(
      `${explicit.targetPathAndSearch}&flags=postcard,telemetry#spot=1&day=2026-12-11`,
    );
    expect(runPreboot('?flags=no-ring-of-the-day')).toBe(
      `${explicit.targetPathAndSearch}&flags=no-ring-of-the-day#day=2026-12-11`,
    );
    expect(runPreboot('?flags=ring-of-the-day')).toBeNull();
    expect(runPreboot('?flags=postcard,ring-of-the-day')).toBeNull();
  });
});
