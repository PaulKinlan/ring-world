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
});
