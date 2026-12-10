import { describe, expect, it } from 'vitest';
import {
  applyTelemetryQuery,
  seedAddress,
  setTelemetry,
  telemetryCookie,
  telemetryEnabled,
} from './consent.ts';
import { scrubContextAddress, scrubStack, scrubText, scrubUrl } from './scrub.ts';

describe('scrubbing (docs/design/32 + obs-record-semantics point 5)', () => {
  it('drops emails and query strings while keeping world /r/ paths', () => {
    expect(scrubText('failed for a.b@example.com at /r/grandmas-house/tavu?x=1')).toBe(
      'failed for <email> at /r/grandmas-house/tavu?<q>',
    );
    expect(scrubText('fetch /x?token=abc failed')).toBe('fetch /x?<q> failed');
  });
  it('reduces URLs to origin-relative paths without query strings, keeping /r/ paths', () => {
    expect(scrubUrl('https://arcward.test/assets/main-abc.js?v=2')).toBe('/assets/main-abc.js');
    expect(scrubUrl('https://arcward.test/r/my-ring/sector/1,2?token=secret')).toBe(
      '/r/my-ring/sector/1,2',
    );
  });
  it('keeps stack file, line and world paths while dropping query strings', () => {
    const s = 'Error: x\n    at f (https://a.test/assets/m.js?v=1:10:5)';
    expect(scrubStack(s)).toBe('Error: x\n    at f (https://a.test/assets/m.js:10:5)');
    const r = 'at loop (https://a.test/r/amber-hollow/tavu-mirel?token=abc:12:4)';
    expect(scrubStack(r)).toBe('at loop (https://a.test/r/amber-hollow/tavu-mirel:12:4)');
  });
  it('drops the whole query in a stack frame, colons included', () => {
    const s = 'at f (https://a.test/m.js?token=abc:def:10:5)';
    expect(scrubStack(s)).toBe('at f (https://a.test/m.js:10:5)');
  });
  it('strips URL user info inside stack frames, not only at the start of a line', () => {
    const chrome =
      'Error: x\n    at fn (https://alice:pw@arcward.app/assets/a.js?token=1:10:5)\n' +
      '    at https://bob@arcward.app/assets/b.js:3:1';
    expect(scrubStack(chrome)).toBe(
      'Error: x\n    at fn (https://arcward.app/assets/a.js:10:5)\n' +
        '    at https://arcward.app/assets/b.js:3:1',
    );
    const firefox = 'render@https://carol:s3cret@arcward.app/assets/c.js:7:2';
    const out = scrubStack(firefox);
    expect(out).toBe('render@https://arcward.app/assets/c.js:7:2');
    expect(out).not.toContain('carol');
    expect(out).not.toContain('s3cret');
  });
  it('caps long free text', () => {
    expect(scrubText('y'.repeat(2000)).length).toBeLessThan(510);
  });
});

describe('scrubContextAddress (exact shareable world links)', () => {
  it('preserves canonical /r/ world links with exact position, heading, time and overrides', () => {
    const link =
      '/r/amber-hollow/tavu-mirel/4821.3,-112.8?t=0.25&look=90,5&alt=12.5&gen=1-dev&class=small&flags=hud';
    expect(scrubContextAddress(link)).toBe(link);
  });

  it('strips origin, fragment and non-address query secrets while keeping canonical params', () => {
    expect(
      scrubContextAddress(
        'https://arcward.app/r/pauls%20ring/tavu-mirel/1.5,-2?t=0.6&token=secret123&look=180,-10&email=a@b.com#frag',
      ),
    ).toBe('/r/pauls%20ring/tavu-mirel/1.5,-2?t=0.6&look=180,-10');
  });

  it('scrubs emails (literal and percent-encoded) in world links and accepts legacy seed addresses', () => {
    expect(scrubContextAddress('/r/alice@example.com/kalo/0,0?t=0.5')).toBe(
      '/r/<email>/kalo/0,0?t=0.5',
    );
    expect(scrubContextAddress('/r/alice%40example.com/kalo/0,0?t=0.5')).toBe(
      '/r/<email>/kalo/0,0?t=0.5',
    );
    expect(
      scrubContextAddress('/r/alice%2Btag%40example%2Ecom/kalo/0,0?flags=bob%40test.org'),
    ).toBe('/r/<email>/kalo/0,0?flags=<email>');
    // Preserves unaffected UTF-8 bytes and malformed escapes without throwing.
    expect(scrubContextAddress('/r/%E7%95%8Calice%40example.com/kalo/0,0')).toBe(
      '/r/%E7%95%8C<email>/kalo/0,0',
    );
    expect(scrubContextAddress('/r/100%ZZ%20alice%40example.com/kalo/0,0')).toBe(
      '/r/100%ZZ%20<email>/kalo/0,0',
    );
    expect(scrubContextAddress('seed:00000000000000aa/tavu/0,0?token=1')).toBe(
      'seed:00000000000000aa/tavu/0,0',
    );
    expect(scrubContextAddress('/other/path?token=secret')).toBe('/other/path?<q>');
  });

  it('redacts percent-encoded emails consistently in scrubText, scrubUrl, and scrubStack', () => {
    expect(scrubText('failed at /r/alice%40example.com/kalo?x=1')).toBe(
      'failed at /r/<email>/kalo?<q>',
    );
    expect(scrubUrl('https://arcward.test/r/alice%40example.com/kalo?token=1')).toBe(
      '/r/<email>/kalo',
    );
    expect(scrubStack('at f (https://a.test/r/alice%40example.com/kalo?token=1:12:4)')).toBe(
      'at f (https://a.test/r/<email>/kalo:12:4)',
    );
  });

  it('preserves long percent-encoded Unicode canonical world links without truncation', () => {
    const ring = '界'.repeat(56);
    const link = `/r/${encodeURIComponent(ring)}/kalo/0,0?t=0.5`;
    expect(link.length).toBeGreaterThan(500);
    const scrubbed = scrubContextAddress(link);
    expect(scrubbed).toBe(link);
    const seg = scrubbed.split('/')[2] as string;
    expect(decodeURIComponent(seg)).toBe(ring);
  });

  it('scrubs URL userinfo, protocol-relative hosts, nested ? secrets, long stack lines, surrogate splits, and non-strings', () => {
    expect(scrubText(null as never)).toBe('');
    expect(scrubUrl(undefined as never)).toBe('');
    expect(scrubContextAddress(123 as never)).toBe('');
    expect(scrubStack(false as never)).toBe('');

    // Malformed URL that fails new URL() drops user:secret@host credentials before fallback scrubbing.
    expect(scrubUrl('http://alice:supersecret@[bad/path?token=1')).toBe('http://[bad/path?<q>');
    expect(
      scrubContextAddress('//alice:secret@arcward.app/r/my-ring/kalo?t=0.5?secret=9&look=1,2'),
    ).toBe('/r/my-ring/kalo?t=0.5?<q>&look=1,2');

    // Truncating scrubText at 500 chars backs off 1 UTF-16 unit to avoid leaving a lone high surrogate.
    const msg = `${'a'.repeat(499)}🪐trailing`;
    const truncated = scrubText(msg);
    expect(truncated.endsWith('…')).toBe(true);
    const lastCode = truncated.charCodeAt(truncated.length - 2);
    expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);

    // Oversized stack frame lines are bounded safely without splitting surrogate pairs.
    const hugeLine = `at fn (https://a.test/assets/app.js:1:2) ${'x'.repeat(2000)}`;
    expect(scrubStack(hugeLine).length).toBeLessThan(520);
    const astralStackLine = `${'a'.repeat(511)}🪐trailing`;
    const scrubbedStack = scrubStack(astralStackLine);
    expect(scrubbedStack.endsWith('…')).toBe(true);
    const stackLastCode = scrubbedStack.charCodeAt(scrubbedStack.length - 2);
    expect(stackLastCode < 0xd800 || stackLastCode > 0xdbff).toBe(true);
  });

  it('preserves O’Neill cylinder ?ends=caps and ?bands=N canonical query parameters (#2219)', () => {
    const oneillLink =
      'https://arcward.app/r/island-three/tavu-mirel/4821.3,-112.8?t=0.25&gen=oneill-banded-v1&ends=caps&bands=6&secret=dropme#frag';
    expect(scrubContextAddress(oneillLink)).toBe(
      '/r/island-three/tavu-mirel/4821.3,-112.8?t=0.25&gen=oneill-banded-v1&ends=caps&bands=6',
    );
    expect(scrubContextAddress('/w/island-three?ends=caps&bands=12&token=nope')).toBe(
      '/w/island-three?ends=caps&bands=12',
    );
  });
});

describe('telemetry switch', () => {
  const env = { search: '', cookie: '', gpc: false };
  it('is on by default', () => expect(telemetryEnabled(env)).toBe(true));
  it('?telemetry=off turns it off', () =>
    expect(telemetryEnabled({ ...env, search: '?telemetry=off' })).toBe(false));
  it('the setting cookie turns it off', () =>
    expect(telemetryEnabled({ ...env, cookie: 'a=1; arcward_telemetry=off' })).toBe(false));
  it('Global Privacy Control turns it off', () =>
    expect(telemetryEnabled({ ...env, gpc: true })).toBe(false));
  it('?telemetry=on overrides the cookie', () =>
    expect(
      telemetryEnabled({ ...env, search: '?telemetry=on', cookie: 'arcward_telemetry=off' }),
    ).toBe(true));
  it('writes and clears the cookie', () => {
    expect(telemetryCookie(false)).toMatch(
      /^arcward_telemetry=off; Max-Age=\d+; Path=\/; SameSite=Lax; Secure$/,
    );
    expect(telemetryCookie(true, false)).toBe(
      'arcward_telemetry=; Max-Age=0; Path=/; SameSite=Lax',
    );
  });
});

describe('applyTelemetryQuery', () => {
  it('keeps ?telemetry=off in the URL when the cookie could not be stored', () => {
    const g = globalThis as Record<string, unknown>;
    const saved = { document: g.document, location: g.location, history: g.history };
    let replaced = false;
    g.document = {
      get cookie() {
        return '';
      },
      set cookie(_v: string) {},
    };
    g.location = { search: '?telemetry=off', pathname: '/r/x', hash: '', protocol: 'https:' };
    g.history = { state: null, replaceState: () => (replaced = true) };
    try {
      expect(applyTelemetryQuery('?telemetry=off')).toBe('?telemetry=off');
      expect(replaced).toBe(false);
      let jar = '';
      g.document = {
        get cookie() {
          return jar;
        },
        set cookie(v: string) {
          jar = v.split(';')[0] ?? '';
        },
      };
      (g.location as { search: string }).search = '?telemetry=off&a=1';
      expect(applyTelemetryQuery('?telemetry=off&a=1')).toBe('?a=1');
      expect(replaced).toBe(true);
    } finally {
      Object.assign(g, saved);
    }
  });

  it('guards SecurityError on document.cookie and history.replaceState in restricted contexts (#916)', () => {
    const g = globalThis as Record<string, unknown>;
    const saved = { document: g.document, location: g.location, history: g.history };
    g.location = { search: '?telemetry=off', pathname: '/r/x', hash: '', protocol: 'https:' };
    g.document = {
      get cookie(): string {
        throw new Error('SecurityError: cookie read blocked');
      },
      set cookie(_v: string) {
        throw new Error('SecurityError: cookie write blocked');
      },
    };
    g.history = {
      state: null,
      replaceState() {
        throw new Error('SecurityError: replaceState blocked');
      },
    };
    try {
      expect(() => telemetryEnabled()).not.toThrow();
      expect(telemetryEnabled()).toBe(false);
      (g.location as { search: string }).search = '';
      expect(() => telemetryEnabled()).not.toThrow();
      expect(telemetryEnabled()).toBe(true);
      expect(setTelemetry(false)).toBe(false);
      expect(applyTelemetryQuery('?telemetry=off')).toBe('?telemetry=off');

      // Cookie works, but history.replaceState throws in opaque-origin frames: still strips query cleanly.
      let jar = '';
      g.document = {
        get cookie() {
          return jar;
        },
        set cookie(v: string) {
          jar = v.split(';')[0] ?? '';
        },
      };
      (g.location as { search: string }).search = '?telemetry=off';
      expect(applyTelemetryQuery('?telemetry=off')).toBe('');
      expect(jar).toBe('arcward_telemetry=off');
    } finally {
      Object.assign(g, saved);
    }
  });
});

describe('seedAddress (legacy helper)', () => {
  it('uses the seed, never a name, and rounds position to 10 m', () => {
    expect(seedAddress({ seed: 0xabcn, sector: 'tavu', x: 4821.3, y: -112.8 })).toBe(
      'seed:0000000000000abc/tavu/4820,-110',
    );
  });
});
