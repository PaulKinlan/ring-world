import { describe, expect, it } from 'vitest';
import { applyTelemetryQuery, seedAddress, telemetryCookie, telemetryEnabled } from './consent.ts';
import { scrubStack, scrubText, scrubUrl } from './scrub.ts';

describe('scrubbing (docs/design/32)', () => {
  it('drops emails, query strings and typed ring names', () => {
    expect(scrubText('failed for a.b@example.com at /r/grandmas-house/tavu?x=1')).toBe(
      'failed for <email> at /r/<ring>?<q>',
    );
    expect(scrubText('fetch /x?token=abc failed')).toBe('fetch /x?<q> failed');
  });
  it('keeps the script path of a URL', () => {
    expect(scrubUrl('https://arcward.test/assets/main-abc.js?v=2')).toBe('/assets/main-abc.js');
    expect(scrubUrl('https://arcward.test/r/my-ring/sector/1,2')).toBe('/r/<ring>');
  });
  it('keeps stack file and line', () => {
    const s = 'Error: x\n    at f (https://a.test/assets/m.js?v=1:10:5)';
    expect(scrubStack(s)).toBe('Error: x\n    at f (https://a.test/assets/m.js:10:5)');
  });
  it('drops the whole query in a stack frame, colons included', () => {
    const s = 'at f (https://a.test/m.js?token=abc:def:10:5)';
    expect(scrubStack(s)).toBe('at f (https://a.test/m.js:10:5)');
  });
  it('caps long free text', () => {
    expect(scrubText('y'.repeat(2000)).length).toBeLessThan(510);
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
});

describe('seedAddress', () => {
  it('uses the seed, never a name, and rounds position to 10 m', () => {
    expect(seedAddress({ seed: 0xabcn, sector: 'tavu', x: 4821.3, y: -112.8 })).toBe(
      'seed:0000000000000abc/tavu/4820,-110',
    );
  });
});
