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

  it('suppresses M1 sky and atmosphere passes when atmo-hifi is enabled alongside them (#736)', () => {
    const all = discoverPasses();
    const m1Only = enabledPasses(all, new Set(['render-sky', 'render-atmosphere'])).map(
      (e) => e.id,
    );
    expect(m1Only).toContain('sky');
    expect(m1Only).toContain('atmosphere');
    expect(m1Only).not.toContain('atmosphere-hifi');
    expect(m1Only).not.toContain('hifi-sky');
    expect(m1Only).not.toContain('atmo-hifi-apply');

    const withHifi = enabledPasses(
      all,
      new Set(['render-sky', 'render-atmosphere', 'atmo-hifi']),
    ).map((e) => e.id);
    expect(withHifi).toContain('atmosphere-hifi');
    expect(withHifi).toContain('hifi-sky');
    expect(withHifi).toContain('atmo-hifi-apply');
    expect(withHifi).not.toContain('sky');
    expect(withHifi).not.toContain('atmosphere');
  });
});
