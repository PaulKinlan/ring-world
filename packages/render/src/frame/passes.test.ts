import { describe, expect, it } from 'vitest';
import { discoverPasses, enabledPasses } from './passes.ts';

describe('pass discovery', () => {
  it('finds src/*/pass.ts, and the debug grid only behind its flag', () => {
    const all = discoverPasses();
    const debug = all.find((e) => e.id === 'debug');
    expect(debug?.module.flag).toBe('debug-grid');
    expect(typeof debug?.module.default).toBe('function');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'debug')).toBe(false);
    expect(enabledPasses(all, new Set(['debug-grid'])).some((e) => e.id === 'debug')).toBe(true);
  });

  it('replaces legacy M1 sky and atmosphere entries when atmo-hifi is enabled, leaving M1 intact when off', () => {
    const all = discoverPasses();
    const m1Ids = enabledPasses(all, new Set(['render-sky', 'render-atmosphere'])).map((e) => e.id);
    expect(m1Ids).toContain('sky');
    expect(m1Ids).toContain('atmosphere');
    expect(m1Ids).not.toContain('atmosphere-hifi');

    const hifiIds = enabledPasses(
      all,
      new Set(['render-sky', 'render-atmosphere', 'atmo-hifi']),
    ).map((e) => e.id);
    expect(hifiIds).toContain('atmosphere-hifi');
    expect(hifiIds).not.toContain('sky');
    expect(hifiIds).not.toContain('atmosphere');
  });
});
