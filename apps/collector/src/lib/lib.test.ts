import { describe, expect, it, vi } from 'vitest';
import { batch } from '../test/samples.ts';
import { parseRequestUrl, readLimited, readLimitedBytes, TooLarge } from './body.ts';
import { fingerprint, normaliseMessage, topFrames } from './fingerprint.ts';
import {
  scrubAddress,
  scrubFreeText,
  scrubJsonValue,
  scrubPageUrl,
  scrubText,
  shortHash,
  userAgentClass,
} from './privacy.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  extractClientIp,
  HourlyQuotaLimiter,
  hourlyQuota,
  RateLimiter,
  sanitizeRateLimitKey,
  tokenBucketQuota,
} from './rate-limit.ts';
import { checkBatch, checkReports } from './validate.ts';

describe('userAgentClass', () => {
  it('keeps browser and major version only', () => {
    expect(
      userAgentClass(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.7000.1 Safari/537.36',
      ),
    ).toBe('Chrome 143');
    expect(userAgentClass('Mozilla/5.0 (X11; Linux) Gecko/20100101 Firefox/146.0')).toBe(
      'Firefox 146',
    );
    expect(
      userAgentClass(
        'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
      ),
    ).toBe('Safari 26');
    expect(userAgentClass('Mozilla/5.0 Chrome/143.0 Safari/537.36 Edg/143.0')).toBe('Edge 143');
    expect(
      userAgentClass('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/143.0.0.0 Safari/537.36'),
    ).toBe('Chrome 143');
    expect(userAgentClass(null)).toBe('unknown');
    expect(userAgentClass({ toString: 1, valueOf: 1 } as unknown as string)).toBe('unknown');
  });
});

describe('scrubbing', () => {
  it('preserves shareable world paths and canonical world params while dropping secrets and fragments', async () => {
    expect(
      await scrubPageUrl(
        'https://x.test/r/amber-hollow/tavu-mirel/1,2?t=0.5&class=great&token=secret#frag',
      ),
    ).toBe('https://x.test/r/amber-hollow/tavu-mirel/1,2?t=0.5&class=great');
    expect(await scrubPageUrl('https://x.test/r/Pauls%20Ring/s3?x=1#f')).toBe(
      'https://x.test/r/Pauls%20Ring/s3',
    );
    expect(await scrubPageUrl('https://x.test/assets/a.js?v=1')).toBe('https://x.test/assets/a.js');
    expect(await scrubPageUrl('not a url')).toBeNull();
  });
  it('removes emails and query strings from text', () => {
    expect(scrubText('mail me@example.com at https://a/b?token=1', 100)).toBe(
      'mail <email> at https://a/b?<query>',
    );
    expect(scrubText('abcdef', 3)).toBe('abc…');
  });
});

describe('scrubFreeText and scrubAddress', () => {
  it('preserves world links in URLs inside stacks while stripping secrets and emails', async () => {
    const out = await scrubFreeText(
      'at loop (https://h.test/r/amber-hollow?t=0.5&token=s:1:20)',
      1000,
    );
    expect(out).toBe('at loop (https://h.test/r/amber-hollow?t=0.5:1:20)');
    expect(await scrubFreeText('see https://h.test/a.js?token=s for me@x.org', 1000)).toBe(
      'see https://h.test/a.js for <email>',
    );
    expect(await scrubFreeText('at f (https://h.test/assets/alice@example.com.js:1:2)', 1000)).toBe(
      'at f (https://h.test/assets/<email>:1:2)',
    );
    // Literal NUL-delimited sentinel text must never collide with or spoof scrubbed URLs (#1167).
    expect(
      await scrubFreeText(
        'marker \0URL0\0 and \0URL99\0 around https://h.test/r/amber-hollow?t=0.5&token=s',
        1000,
      ),
    ).toBe('marker \0URL0\0 and \0URL99\0 around https://h.test/r/amber-hollow?t=0.5');
    expect(await scrubFreeText('bare \0URL0\0 with me@example.com and /a?secret=1', 1000)).toBe(
      'bare \0URL0\0 with <email> and /a?<query>',
    );
  });
  it('re-encodes world query parameter values without breaking canonical commas', async () => {
    expect(
      await scrubAddress('/r/amber-hollow?flags=debug%26token%3Dsecret&look=180,10&token=drop'),
    ).toBe('/r/amber-hollow?flags=debug%26token%3Dsecret&look=180,10');
    expect(
      await scrubPageUrl('https://x.test/r/amber-hollow?flags=a%26b%3Dc&look=270,15#frag'),
    ).toBe('https://x.test/r/amber-hollow?flags=a%26b%3Dc&look=270,15');
  });
  it('preserves exact shareable world links and legacy seed addresses, hashing unrecognised strings', async () => {
    expect(await scrubAddress('seed:9f3a/s3/1.5,2')).toBe('seed:9f3a/s3/1.5,2');
    expect(await scrubAddress('seed:9f3a/s3?token=x')).toBe('seed:9f3a/s3');
    expect(
      await scrubAddress(
        '/r/amber-hollow/tavu-mirel/1.5,-2?t=0.82&look=270,15&class=orbital&token=secret#here',
      ),
    ).toBe('/r/amber-hollow/tavu-mirel/1.5,-2?t=0.82&look=270,15&class=orbital');
    expect(await scrubAddress('/r/Pauls%20Ring/s3?token=secret')).toBe('/r/Pauls%20Ring/s3');
    expect(await scrubAddress('/r/alice%40example.com/s3?t=0.5')).toBe('/r/<email>/s3?t=0.5');
    expect(await scrubAddress('/r/alice%40example.com%2F..%2Fadmin/s3')).toBe(
      '/r/<email>%2F..%2Fadmin/s3',
    );
    expect(await scrubAddress('/r/prefix%20alice%40example.com/s3')).toBe('/r/prefix%20<email>/s3');
    expect(await scrubAddress('Pauls Ring')).toMatch(/^~[0-9a-f]{16}$/);
  });

  it('scrubJsonValue does not mutate prototype on __proto__ keys (#901)', async () => {
    const raw = JSON.parse('{"__proto__":{"polluted":"yes","email":"alice@example.com"},"ok":1}');
    const scrubbed = (await scrubJsonValue(raw)) as Record<string, unknown>;
    expect(Object.getPrototypeOf(scrubbed)).toBeNull();
    expect(Object.hasOwn(scrubbed, '__proto__')).toBe(true);
    expect(JSON.stringify(scrubbed)).toBe(
      '{"__proto__":{"polluted":"yes","email":"<email>"},"ok":1}',
    );
  });
});

describe('fingerprint', () => {
  const stackA =
    'TypeError: x is undefined\n    at step (https://a.test/assets/sim-11aa22bb.js:10:5)\n    at tick (https://a.test/assets/sim-11aa22bb.js:20:1)';
  const stackB =
    'TypeError: x is undefined\n    at step (https://a.test/assets/sim-99ff88ee.js:11:9)\n    at tick (https://a.test/assets/sim-99ff88ee.js:21:3)';
  it('groups the same error across builds and line numbers', async () => {
    expect(await fingerprint('x is undefined at 12', stackA)).toBe(
      await fingerprint('x is undefined at 99', stackB),
    );
  });
  it('separates different errors', async () => {
    expect(await fingerprint('x is undefined', stackA)).not.toBe(
      await fingerprint('y is null', stackA),
    );
    expect(await fingerprint('x', 'at a (f.js:1:1)')).not.toBe(
      await fingerprint('x', 'at b (f.js:1:1)'),
    );
  });
  it('parses V8 and Firefox frames', () => {
    expect(topFrames('Error\n at f (https://a/x.js:1:2)\n g@https://a/y.js:3:4', 3)).toEqual([
      'f@/x.js',
      'g@/y.js',
    ]);
  });
});

describe('checkBatch', () => {
  it('accepts every record kind', () => {
    const r = checkBatch(
      batch([
        { k: 'span', n: 'frame', th: 'render', t0: 1, d: 2 },
        { k: 'hist', n: 'frame', th: 'render', t: 1, count: 3, p50: 1, p95: 2, p99: 3, max: 4 },
        { k: 'count', n: 'chunks', th: 'gen2', t: 1, v: 5 },
        { k: 'event', n: 'boot', th: 'main', t: 1, d: { a: 1 } },
        { k: 'error', th: 'sim', t: 1, msg: 'boom', stack: 'at f (x.js:1:1)' },
      ]),
    );
    expect(r.ok).toBe(true);
  });
  it('accepts long world addresses up to 2048 chars while still rejecting >2048 (#504)', () => {
    const longFlags = Array.from({ length: 24 }, (_, i) => `feature-flag-${i}`).join(',');
    const longAddress = `/r/amber-hollow/tavu-mirel/12.345,-6.789?t=0.5&look=270,15&flags=${longFlags}`;
    expect(longAddress.length).toBeGreaterThan(256);
    expect(longAddress.length).toBeLessThanOrEqual(2048);
    expect(checkBatch({ ...batch([]), ctx: { ...batch([]).ctx, address: longAddress } }).ok).toBe(
      true,
    );
    expect(
      checkBatch({
        ...batch([]),
        ctx: { ...batch([]).ctx, address: `/r/${'a'.repeat(2046)}` },
      }).ok,
    ).toBe(false);
  });
  it.each([
    ['not an object', 'x'],
    ['wrong version', { ...batch([]), v: 2 }],
    ['no session', { ...batch([]), ctx: { ...batch([]).ctx, session: '' } }],
    ['bad thread', batch([{ k: 'span', n: 'a', th: 'gpu' as 'main', t0: 1, d: 1 }])],
    ['bad kind', batch([{ k: 'nope', th: 'main' } as never])],
    ['NaN number', batch([{ k: 'count', n: 'a', th: 'main', t: 1, v: Number.NaN }])],
    ['negative span duration', batch([{ k: 'span', n: 'frame', th: 'render', t0: 1, d: -1 }])],
    [
      'negative hist count',
      batch([
        { k: 'hist', n: 'frame', th: 'render', t: 1, count: -5, p50: 1, p95: 2, p99: 3, max: 4 },
      ]),
    ],
    [
      'fractional hist count',
      batch([
        { k: 'hist', n: 'frame', th: 'render', t: 1, count: 1.5, p50: 1, p95: 2, p99: 3, max: 4 },
      ]),
    ],
    [
      'negative hist percentile',
      batch([
        { k: 'hist', n: 'frame', th: 'render', t: 1, count: 5, p50: -1, p95: 2, p99: 3, max: 4 },
      ]),
    ],
  ])('rejects %s', (_name, data) => {
    expect(checkBatch(JSON.parse(JSON.stringify(data) ?? 'null')).ok).toBe(false);
  });
  it('allows signed count values and zero durations (#901)', () => {
    expect(
      checkBatch(
        batch([
          { k: 'count', n: 'delta', th: 'main', t: 1, v: -3 },
          { k: 'span', n: 'noop', th: 'render', t0: 1, d: 0 },
          { k: 'hist', n: 'frame', th: 'render', t: 1, count: 0, p50: 0, p95: 0, p99: 0, max: 0 },
        ]),
      ).ok,
    ).toBe(true);
  });
  it('rejects a report delivery that is not an array of reports', () => {
    expect(checkReports({}).ok).toBe(false);
    expect(checkReports([{ type: '', url: 'x' }]).ok).toBe(false);
    expect(checkReports([{ type: 'crash', url: 'x', body: {} }]).ok).toBe(true);
    expect(
      checkReports([
        {
          type: 'crash',
          url: 'https://arcward.app/',
          user_agent: { toString: 1, valueOf: 1 },
          body: null,
        },
      ]).ok,
    ).toBe(false);
    expect(
      checkReports([
        { type: 'crash', url: 'https://arcward.app/', user_agent: 'x'.repeat(1025), body: null },
      ]).ok,
    ).toBe(false);
    expect(
      checkReports([{ type: 'crash', url: 'https://arcward.app/', age: -1, body: null }]).ok,
    ).toBe(false);
    expect(
      checkReports([
        {
          type: 'crash',
          url: 'https://arcward.app/',
          user_agent: 'Chrome/143.0',
          age: 0,
          body: null,
        },
      ]).ok,
    ).toBe(true);
  });
});

describe('RateLimiter', () => {
  it('allows a burst then refills', () => {
    const rl = new RateLimiter(3, 1);
    expect([1, 2, 3, 4].map(() => rl.take('s', 0))).toEqual([true, true, true, false]);
    expect(rl.take('other', 0)).toBe(true);
    expect(rl.take('s', 1000)).toBe(true);
    expect(rl.take('s', 1000)).toBe(false);
  });

  it('ignores backward clock skew and non-finite timestamps without poisoning the bucket (#1167)', () => {
    const rl = new RateLimiter(3, 1);
    expect(rl.take('s', 5000)).toBe(true); // 2 left
    // Clock jumps backwards by 10 seconds: must NOT subtract tokens or reset high-water timestamp.
    expect(rl.take('s', 0)).toBe(true); // 1 left
    expect(rl.take('s', Number.NaN)).toBe(true); // 0 left
    expect(rl.take('s', 5000)).toBe(false); // must NOT have gained free refill from 0 -> 5000
    expect(rl.take('s', 6000)).toBe(true); // 1 s past high-water mark refills 1 token
  });

  it('handles non-positive or zero refill limiter parameters without NaN eviction poison', () => {
    const fixed = new RateLimiter(1, 0, 2);
    expect(fixed.take('a', 0)).toBe(true);
    expect(fixed.take('b', 0)).toBe(true);
    // Triggers eviction with refillPerSecond === 0; must clear cleanly without NaN poison.
    expect(fixed.take('c', 1000)).toBe(true);
    expect(fixed.take('c', 2000)).toBe(false);
  });
});

describe('hardening guards across body, privacy, and validation', () => {
  it('readLimited cancels oversize streams, releases the reader lock, and rejects invalid limits', async () => {
    await expect(readLimited(new Request('https://x/'), -1)).rejects.toBeInstanceOf(TooLarge);
    await expect(readLimited(new Request('https://x/'), Number.NaN)).rejects.toBeInstanceOf(
      TooLarge,
    );

    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request('https://x/', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit);
    await expect(readLimited(req, 32)).rejects.toBeInstanceOf(TooLarge);
    expect(cancelled).toBe(true);
    expect(req.body?.locked).toBe(false);
  });

  it('rejects non-HTTP(S) schemes in scrubPageUrl/scrubJsonValue URL keys, strips control chars in scrubAddress, and bounds scrubJsonValue', async () => {
    expect(await scrubPageUrl('javascript:alert(1)')).toBeNull();
    expect(await scrubPageUrl('data:text/html,secret@evil.example')).toBeNull();
    expect(await scrubPageUrl('blob:https://user:pass@arcward.app/123')).toBeNull();
    expect(
      await scrubPageUrl('https://user:secret@arcward.app/r/amber-hollow?t=0.5&token=leak'),
    ).toBe('https://arcward.app/r/amber-hollow?t=0.5');

    // Non-HTTP(S) URL-shaped JSON keys must redact to `<url>`, never leak credentials/paths.
    expect(
      await scrubJsonValue({
        url: 'wss://user:tok@host.example/x#k=v',
        sourceFile: 'file:///Users/alice/secret.js',
        referrer: 'javascript:alert(1)',
        emptyUrl: '',
      }),
    ).toEqual({
      url: '<url>',
      sourceFile: '<url>',
      referrer: '<url>',
      emptyUrl: '',
    });

    expect(await scrubAddress('/r/amber-hollow\r\n?token=secret')).toBe('/r/amber-hollow');

    const wideArray = Array.from({ length: 300 }, (_, i) => i);
    const wideObj: Record<string, number> = {};
    for (let i = 0; i < 300; i++) wideObj[`k${i}`] = i;
    wideObj['x'.repeat(200)] = 1;
    const scrubbed = (await scrubJsonValue({ arr: wideArray, obj: wideObj })) as {
      arr: unknown[];
      obj: Record<string, unknown>;
    };
    expect(scrubbed.arr).toHaveLength(256);
    expect(Object.keys(scrubbed.obj)).toHaveLength(256);
  });

  it('rejects NUL bytes, control-char report types, and oversized error record strings', () => {
    const nulBatch = batch([]);
    nulBatch.ctx.session = 'sess\0evil';
    expect(checkBatch(nulBatch).ok).toBe(false);

    expect(checkBatch(batch([{ k: 'error', th: 'main', t: 1, msg: 'm'.repeat(16_385) }])).ok).toBe(
      false,
    );
    expect(
      checkBatch(batch([{ k: 'error', th: 'main', t: 1, msg: 'ok', stack: 's'.repeat(32_769) }]))
        .ok,
    ).toBe(false);
    expect(
      checkBatch(batch([{ k: 'error', th: 'main', t: 1, msg: 'ok', src: 'u'.repeat(4097) }])).ok,
    ).toBe(false);

    expect(checkReports([{ type: '   ', url: 'https://arcward.app/', body: null }]).ok).toBe(false);
    expect(
      checkReports([{ type: 'crash\nforged', url: 'https://arcward.app/', body: null }]).ok,
    ).toBe(false);
    expect(checkReports([{ type: 'crash', url: 'https://arcward.app/\0x', body: null }]).ok).toBe(
      false,
    );
  });

  it('guards NaN/negative limiter config, non-string privacy/fingerprint inputs, and readLimited limits', async () => {
    const nanLimiter = new RateLimiter(Number.NaN, Number.NaN, 0);
    expect(nanLimiter.take('s', 0)).toBe(false);
    const zeroRefill = new RateLimiter(1, 0, 1);
    expect(zeroRefill.take('a', 0)).toBe(true);
    expect(zeroRefill.take('a', 10_000)).toBe(false);
    expect(zeroRefill.take('b', 10_000)).toBe(true);
    expect(zeroRefill.take(null as unknown as string, 0)).toBe(false);

    expect(normaliseMessage(null as unknown as string)).toBe('');
    expect(topFrames('at f (a.js:1:1)\nat g (b.js:2:2)', 0)).toEqual([]);
    expect(topFrames('at f (a.js:1:1)\nat g (b.js:2:2)', Number.NaN)).toEqual([]);
    expect(topFrames(null as unknown as string, 3)).toEqual([]);

    expect(scrubText(null as unknown as string, 10)).toBe('');
    expect(scrubText('hello', Number.NaN)).toBe('…');
    expect(await scrubFreeText(null as unknown as string, 10)).toBe('');
    expect(await scrubAddress(null as unknown as string)).toBe('');
    expect(await shortHash(null as unknown as string, Number.NaN)).toHaveLength(16);

    const req = new Request('https://arcward.app/obs', {
      method: 'POST',
      headers: { 'Content-Length': '5' },
      body: 'hello',
    });
    await expect(readLimited(req, Number.NaN)).rejects.toBeInstanceOf(TooLarge);
  });

  it('evicts only the least-recently-used keys at maxKeys without wiping active rate limits (#4763)', () => {
    const lru = new RateLimiter(1, 0, 2);
    expect(lru.take('attacker', 0)).toBe(true); // exhausted
    expect(lru.take('victim-oldest', 0)).toBe(true); // idle oldest
    // Touching 'attacker' keeps it hot (MRU), so 'victim-oldest' is evicted when 'newcomer' arrives.
    expect(lru.take('attacker', 100)).toBe(false);
    expect(lru.take('newcomer', 100)).toBe(true);
    expect(lru.take('attacker', 200)).toBe(false); // must remain throttled (no global .clear() reset!)

    const hourly = new HourlyQuotaLimiter(1, 1, 2);
    expect(hourly.allow('hot', 'human', 10_000)).toBe(true);
    expect(hourly.allow('cold', 'human', 10_000)).toBe(true);
    expect(hourly.allow('hot', 'human', 20_000)).toBe(false); // refreshes 'hot' to MRU
    expect(hourly.allow('fresh', 'human', 20_000)).toBe(true); // evicts 'cold', preserves 'hot'
    expect(hourly.allow('hot', 'human', 30_000)).toBe(false);
  });

  it('keys public limits by canonical IPv4 address or IPv6 /48', () => {
    const key = (ip: string) =>
      clientIpRateKey(new Request('https://arcward.app', { headers: { 'CF-Connecting-IP': ip } }));
    const v4 = key('192.0.2.1');
    expect(v4).toBe('ip:192.0.2.1');
    expect(key('192.000.002.001')).toBe(v4);
    expect(key('::ffff:192.0.2.1')).toBe(v4);
    expect(key('::FFFF:c000:201')).toBe(v4);
    expect(key('::ffff:192.0.2.2')).not.toBe(v4);
    expect(key('192.0.2.2')).not.toBe(v4);

    const v6 = key('2001:db8::1');
    expect(v6).not.toBe('ip:anonymous');
    expect(key('2001:0DB8:0000:0:0:0:0:1')).toBe(v6);
    expect(key('2001:db8:0:ffff::2')).toBe(v6);
    expect(key('2001:db8:1::1')).not.toBe(v6);
    for (const bad of ['', '999.1.2.3', '1::2::3', 'bad::ip', '192.0.2.1\t2']) {
      expect(key(bad)).toBe('ip:anonymous');
    }
  });

  it('extracts CF-Connecting-IP strictly without trusting X-Forwarded-For and guards parseRequestUrl (#4763)', async () => {
    const spoofed = new Request('https://arcward.app/_/obs', {
      headers: {
        'CF-Connecting-IP': ' 203.0.113.9\r\n ',
        'X-Forwarded-For': '198.51.100.1',
      },
    });
    expect(extractClientIp(spoofed)).toBe('203.0.113.9');
    expect(clientIpRateKey(spoofed)).toBe('ip:203.0.113.9');

    const onlyXff = new Request('https://arcward.app/_/obs', {
      headers: { 'X-Forwarded-For': '198.51.100.1' },
    });
    expect(extractClientIp(onlyXff)).toBeNull();
    expect(clientIpRateKey(onlyXff)).toBe('ip:anonymous');

    expect(parseRequestUrl({ url: '::not-a-url::' } as Request)).toBeNull();
    const bytes = await readLimitedBytes(
      new Request('https://arcward.app/', { method: 'POST', body: new Uint8Array([1, 2, 3]) }),
      8,
    );
    expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('enforces dual isolate + Workers RateLimit checks without cross-polluting buckets and degrades gracefully on binding errors (#4862)', async () => {
    expect(sanitizeRateLimitKey('  user\x00name\n ')).toBe('username');
    expect(sanitizeRateLimitKey('   ', 'fallback')).toBe('fallback');
    expect(sanitizeRateLimitKey('a'.repeat(200)).length).toBe(128);

    const idLimiter = new RateLimiter(2, 0);
    const ipLimiter = new RateLimiter(1, 0);
    const seenId: string[] = [];
    const seenIp: string[] = [];
    const idBinding: RateLimit = {
      async limit({ key }) {
        seenId.push(key);
        return { success: true };
      },
    };
    const ipBinding: RateLimit = {
      async limit({ key }) {
        seenIp.push(key);
        return { success: true };
      },
    };

    // Call 1 consumes 1 token from both buckets and consults both bindings.
    const r1 = await checkDualRateLimit({
      identityMemory: tokenBucketQuota(idLimiter, 'alice', 1000),
      ipMemory: tokenBucketQuota(ipLimiter, 'ip:198.51.100.1', 1000),
      identityBinding: { binding: idBinding, key: 'id:alice' },
      ipBinding: { binding: ipBinding, key: 'ip:198.51.100.1' },
    });
    expect(r1).toEqual({ allowed: true });
    expect(seenId).toEqual(['id:alice']);
    expect(seenIp).toEqual(['ip:198.51.100.1']);

    // Call 2 hits in-memory IP cap first without consuming 'bob' or calling remote bindings.
    const r2 = await checkDualRateLimit({
      identityMemory: tokenBucketQuota(idLimiter, 'bob', 1000),
      ipMemory: tokenBucketQuota(ipLimiter, 'ip:198.51.100.1', 1000),
      identityBinding: { binding: idBinding, key: 'id:bob' },
      ipBinding: { binding: ipBinding, key: 'ip:198.51.100.1' },
    });
    expect(r2).toEqual({ allowed: false, source: 'memory', scope: 'ip' });
    expect(idLimiter.hasToken('bob', 1000)).toBe(true);
    expect(seenId).toHaveLength(1);
    expect(seenIp).toHaveLength(1);

    // Exhausted remote identity binding returns source=binding, scope=identity.
    const hourly = new HourlyQuotaLimiter(10, 10);
    const blockId = await checkDualRateLimit({
      identityMemory: hourlyQuota(hourly, 'carol', 'human', 1000),
      ipMemory: hourlyQuota(hourly, 'ip:198.51.100.2', 'human', 1000),
      identityBinding: {
        binding: {
          async limit() {
            return { success: false };
          },
        },
        key: 'id:carol',
      },
      ipBinding: { binding: ipBinding, key: 'ip:198.51.100.2' },
    });
    expect(blockId).toEqual({ allowed: false, source: 'binding', scope: 'identity' });

    // Unexpected throwing binding falls back safely behind the already-checked in-memory filter.
    const throwingBinding: RateLimit = {
      async limit() {
        throw new Error('edge ratelimit RPC timeout');
      },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const rFallback = await checkDualRateLimit({
        identityMemory: tokenBucketQuota(new RateLimiter(5, 0), 'dave', 1000),
        ipMemory: tokenBucketQuota(new RateLimiter(5, 0), 'ip:198.51.100.3', 1000),
        identityBinding: { binding: throwingBinding, key: 'id:dave' },
        ipBinding: { binding: throwingBinding, key: 'ip:198.51.100.3' },
      });
      expect(rFallback).toEqual({ allowed: true });
      expect(warnSpy).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
