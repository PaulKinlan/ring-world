// Pure unit tests for sanitizeFlagList and buildFlagHubUrl edge cases (Refs #1413, #1793).
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  buildFlagHubUrl,
  MAX_FLAG_HUB_FLAGS,
  MAX_FLAG_HUB_HASH_CHARS,
  MAX_FLAG_HUB_TOKEN_CHARS,
  sanitizeFlagList,
} from './url.ts';

function fakeApp(
  opts: { withSpec?: boolean; withCurrentView?: boolean; withLiveView?: boolean } = {},
): App {
  const { withSpec = true, withCurrentView = true, withLiveView = true } = opts;
  const spec = ringSpecFromName('amber-reach').spec;
  return {
    spec: withSpec ? spec : undefined,
    address: withSpec
      ? { ring: 'amber-reach', overrides: { ringClass: 'great' }, flags: ['flag-hub'] }
      : undefined,
    flags: ['flag-hub'],
    readCurrentView: withCurrentView
      ? () => ({
          pos: { ts0: 1, s: 120, u: -15, h: 24 },
          look: [0.25, -0.1] as const,
          timeS: 7200,
          mode: 'walk' as const,
        })
      : undefined,
    readLiveView: withLiveView
      ? () => ({
          tick: 4,
          pos: { ts0: 3, s: 50, u: 8, h: 16 },
          look: [0.4, 0.2] as const,
        })
      : undefined,
  } as unknown as App;
}

describe('flag-hub/url (#1413, #1793)', () => {
  it('sanitizeFlagList trims, lowercases, deduplicates, strips invalid tokens, and is idempotent', () => {
    const dirty = [
      '  Fauna ',
      'TRANSIT',
      'fauna',
      '',
      '   ',
      'bad flag!',
      'sql=1',
      'slash/flag',
      'under_score',
      'm15-hifi',
      'audio-2',
    ];
    const clean = sanitizeFlagList(dirty);
    expect(clean).toEqual(['audio-2', 'fauna', 'm15-hifi', 'transit']);
    expect(sanitizeFlagList(clean)).toEqual(clean);

    // Non-string entries are safely skipped at runtime without throwing.
    const mixed = [null, 42, 'Gear', undefined, 'survival'] as unknown as string[];
    expect(sanitizeFlagList(mixed)).toEqual(['gear', 'survival']);
  });

  it('buildFlagHubUrl preserves ring path, view pose, supported query params, and hash when spec is active', () => {
    const app = fakeApp();
    const first = buildFlagHubUrl(app, ['Transit', 'bad flag', 'fauna', 'transit'], {
      pathname: '/r/amber-reach',
      search: '?q=high&telemetry=off&tour=1&flags=old',
      hash: '#view=1',
    });

    expect(first.startsWith('/r/amber-reach/')).toBe(true);
    expect(first).toContain('class=great');
    expect(first).toContain('flags=fauna,transit');
    expect(first).toContain('q=high');
    expect(first).toContain('telemetry=off');
    expect(first).toContain('tour=1');
    expect(first.endsWith('#view=1')).toBe(true);

    // Idempotence: feeding the generated relative URL back in with same view/flags yields exact match.
    const [pathAndQuery, hashPart] = first.split('#');
    const [pathname, searchPart] = (pathAndQuery ?? '/').split('?');
    const second = buildFlagHubUrl(app, ['fauna', 'transit'], {
      pathname: pathname ?? '/r/amber-reach',
      search: searchPart ? `?${searchPart}` : '',
      hash: hashPart ? `#${hashPart}` : '',
    });
    expect(second).toBe(first);
  });

  it('buildFlagHubUrl omits flags query param when sanitized list is empty', () => {
    const app = fakeApp();
    const onlyInvalid = buildFlagHubUrl(app, ['bad flag!', 'nope/no', ''], {
      pathname: '/r/amber-reach',
      search: '?q=low&telemetry=on&flags=flag-hub',
      hash: '#h',
    });
    expect(onlyInvalid).not.toContain('flags=');
    expect(onlyInvalid).toContain('q=low');
    expect(onlyInvalid).toContain('telemetry=on');
    expect(onlyInvalid.endsWith('#h')).toBe(true);
  });

  it('falls back cleanly from readCurrentView to readLiveView to base address', () => {
    const liveOnly = fakeApp({ withCurrentView: false, withLiveView: true });
    const liveUrl = buildFlagHubUrl(liveOnly, ['gear'], {
      pathname: '/r/amber-reach',
      search: '?q=high',
      hash: '',
    });
    expect(liveUrl).toContain('/r/amber-reach');
    expect(liveUrl).toContain('flags=gear');
    expect(liveUrl).toContain('q=high');

    const noViews = fakeApp({ withCurrentView: false, withLiveView: false });
    const baseUrl = buildFlagHubUrl(noViews, ['fauna'], {
      pathname: '/r/amber-reach',
      search: '?telemetry=on',
      hash: '#top',
    });
    expect(baseUrl).toContain('/r/amber-reach');
    expect(baseUrl).toContain('flags=fauna');
    expect(baseUrl).toContain('telemetry=on');
    expect(baseUrl.endsWith('#top')).toBe(true);
  });

  it('preserves unrelated query params and hash cleanly before spec/address resolve', () => {
    const preSpec = fakeApp({ withSpec: false });
    const withFlags = buildFlagHubUrl(preSpec, ['Survival', 'flag-hub', 'invalid!'], {
      pathname: '/r/verdant-halo',
      search: '?custom=keep&q=low&tour=1&flags=old',
      hash: '#anchor',
    });
    expect(withFlags).toContain('/r/verdant-halo?');
    expect(withFlags).toContain('custom=keep');
    expect(withFlags).toContain('q=low');
    expect(withFlags).toContain('tour=1');
    expect(withFlags).toContain('flags=flag-hub%2Csurvival');
    expect(withFlags.endsWith('#anchor')).toBe(true);

    const cleared = buildFlagHubUrl(preSpec, [], {
      pathname: '/r/verdant-halo',
      search: '?custom=keep&flags=flag-hub',
      hash: '#anchor',
    });
    expect(cleared).toBe('/r/verdant-halo?custom=keep#anchor');
  });

  it('guards nullish/string sanitizeFlagList inputs, throwing views, malformed look, and bare hashes', () => {
    expect(sanitizeFlagList(null as unknown as Iterable<string>)).toEqual([]);
    expect(sanitizeFlagList(undefined as unknown as Iterable<string>)).toEqual([]);
    expect(sanitizeFlagList(123 as unknown as Iterable<string>)).toEqual([]);
    // Strings are iterable in JS; must not split into single-letter flags.
    expect(sanitizeFlagList('fauna' as unknown as Iterable<string>)).toEqual([]);

    const throwingApp = {
      spec: ringSpecFromName('amber-reach').spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [] },
      readCurrentView() {
        throw new Error('view unavailable');
      },
    } as unknown as App;
    const fromThrow = buildFlagHubUrl(throwingApp, ['fauna'], {
      pathname: '/r/amber-reach',
      search: '?q=low',
      hash: 'section',
    });
    expect(fromThrow).toContain('/r/amber-reach');
    expect(fromThrow).toContain('flags=fauna');
    expect(fromThrow.endsWith('#section')).toBe(true);

    const malformedLookApp = {
      spec: ringSpecFromName('amber-reach').spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [] },
      readCurrentView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 0 }, look: null }),
    } as unknown as App;
    expect(() =>
      buildFlagHubUrl(malformedLookApp, ['gear'], {
        pathname: '/r/amber-reach',
        search: '',
        hash: '',
      }),
    ).not.toThrow();

    // Null app falls back cleanly to relative pathname + normalized hash.
    expect(
      buildFlagHubUrl(null as unknown as App, ['gear'], {
        pathname: '',
        search: '?q=low',
        hash: 'top',
      }),
    ).toBe('/?q=low&flags=gear#top');
  });

  it('enforces v4 flag/token/hash caps, rejects protocol-relative pathnames, strips control chars & guards non-finite/prototype view fields', () => {
    const oversizedTokens = [
      'a'.repeat(MAX_FLAG_HUB_TOKEN_CHARS + 1),
      ...Array.from({ length: MAX_FLAG_HUB_FLAGS + 25 }, (_, i) => `flag-${i}`),
    ];
    const bounded = sanitizeFlagList(oversizedTokens);
    expect(bounded.length).toBe(MAX_FLAG_HUB_FLAGS);
    expect(bounded.every((t) => t.length <= MAX_FLAG_HUB_TOKEN_CHARS)).toBe(true);

    const openRedirectUrl = buildFlagHubUrl(null as unknown as App, ['gear'], {
      pathname: '//evil.example/steal',
      search: '?q=low',
      hash: `#ok\r\n\u0007${'x'.repeat(MAX_FLAG_HUB_HASH_CHARS + 40)}`,
    });
    expect(openRedirectUrl.startsWith('/?')).toBe(true);
    expect(openRedirectUrl).not.toContain('evil.example');
    const hashPart = openRedirectUrl.slice(openRedirectUrl.indexOf('#'));
    expect(hashPart.length).toBeLessThanOrEqual(MAX_FLAG_HUB_HASH_CHARS);
    expect(hashPart.includes('\r') || hashPart.includes('\n') || hashPart.includes('\u0007')).toBe(
      false,
    );

    const jsSchemeUrl = buildFlagHubUrl(null as unknown as App, ['fauna'], {
      pathname: 'javascript:alert(1)',
      search: '',
      hash: '',
    });
    expect(jsSchemeUrl).toBe('/?flags=fauna');

    // Non-finite view coordinates and prototype-inherited pos/look fall back safely to baseAddr without throwing.
    const protoPos = Object.create({ ts0: 1, s: 10, u: 0, h: 10 });
    const protoViewApp = {
      spec: ringSpecFromName('amber-reach').spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [] },
      readCurrentView: () => ({
        pos: protoPos,
        look: [Number.NaN, 0],
        timeS: Number.POSITIVE_INFINITY,
      }),
    } as unknown as App;
    const safeUrl = buildFlagHubUrl(protoViewApp, ['gear'], {
      pathname: '/r/amber-reach',
      search: '?q=high',
      hash: '',
    });
    expect(safeUrl).toContain('/r/amber-reach');
    expect(safeUrl).toContain('flags=gear');
    expect(safeUrl).not.toContain('NaN');
  });
});
