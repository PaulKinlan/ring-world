import { describe, expect, it } from 'vitest';
import { rebaseManifest, resolveBase } from './build-pages.ts';

describe('build-pages', () => {
  it('derives the base from the repository or an override', () => {
    expect(resolveBase({ GITHUB_REPOSITORY: 'Mearman/ring-world' })).toBe('/ring-world/');
    expect(resolveBase({ GITHUB_REPOSITORY: 'Mearman/ring-world', PAGES_BASE: '/' })).toBe('/');
    expect(() => resolveBase({})).toThrow();
    expect(() => resolveBase({ PAGES_BASE: 'ring-world' })).toThrow();
  });

  it('rebases every root-relative manifest URL', () => {
    const out = rebaseManifest(
      { id: '/', start_url: '/', scope: '/', icons: [{ src: '/icon.svg' }] },
      '/ring-world/',
    );
    expect(out).toEqual({
      id: '/ring-world/',
      start_url: '/ring-world/',
      scope: '/ring-world/',
      icons: [{ src: '/ring-world/icon.svg' }],
    });
  });
});
