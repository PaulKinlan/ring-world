import { randomRingName } from '@arcward/address';
import { describe, expect, it } from 'vitest';
import { escapeHtml, injectOgMeta } from './html.ts';
import { buildOgMeta, isVerifiedPreviewRingName, normalizePreviewRingClass } from './moderate.ts';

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
    expect(meta.imageUrl.startsWith('https://arcward.app/_/og/card.png?')).toBe(true);
    expect(meta.imageWidth).toBe(1200);
    expect(meta.imageHeight).toBe(630);
    expect(meta.imageAlt).toContain('Ring');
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
    expect(bogusClass.imageUrl).toContain('c=tuned');

    for (const star of ['__proto__', 'toString', 'constructor']) {
      const protoStar = buildOgMeta(new URL(`https://arcward.app/r/amber-hollow?star=${star}`));
      expect(protoStar.imageUrl).toMatch(/star=[0-9a-f]{6}/);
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
    expect(opaque.imageUrl.startsWith('https://arcward.app/_/og/card.png?')).toBe(true);

    const nullUrlMeta = buildOgMeta(null as unknown as URL);
    expect(nullUrlMeta.canonicalUrl).toBe('https://arcward.app/');

    const res = new Response('<html><head><title>x</title></head></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    expect(await injectOgMeta(res, null as never)).toBe(res);
  });
});
