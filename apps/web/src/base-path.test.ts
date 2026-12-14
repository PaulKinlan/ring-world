import { afterEach, describe, expect, it, vi } from 'vitest';
import { readAddress } from './app.ts';
import { basePrefix, stripBase, withBase } from './base-path.ts';
import { buildNavigationUrl } from './flags/ui-onboarding-and-privacy.ts';
import { formatPostcardUrl } from './postcard/compose.ts';

describe('base path', () => {
  it('derives the prefix from the Vite base', () => {
    expect(basePrefix('/')).toBe('');
    expect(basePrefix('/ring-world/')).toBe('/ring-world');
  });

  it('is the identity at the site root', () => {
    expect(stripBase('/r/amber-hollow', '')).toBe('/r/amber-hollow');
    expect(withBase('/r/amber-hollow?t=0.5', '')).toBe('/r/amber-hollow?t=0.5');
  });

  it('round-trips addresses under a sub-path', () => {
    const prefix = '/ring-world';
    for (const path of ['/', '/r/amber-hollow', '/r/amber-hollow/tavu-mirel/4821.3,-112.8']) {
      expect(stripBase(withBase(path, prefix), prefix)).toBe(path);
    }
    expect(stripBase('/ring-world', prefix)).toBe('/');
    expect(withBase('/r/x?flags=a#h', prefix)).toBe('/ring-world/r/x?flags=a#h');
  });

  it('leaves a path outside the prefix alone', () => {
    expect(stripBase('/ring-worldly/r/x', '/ring-world')).toBe('/ring-worldly/r/x');
    expect(withBase('relative', '/ring-world')).toBe('relative');
  });
});

describe('base path at the address producers', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('prefixes navigation and share URLs and strips the prefix when reading', () => {
    vi.stubEnv('BASE_URL', '/ring-world/');
    expect(buildNavigationUrl('/r/amber-hollow', '', 'https://example.com')).toBe(
      '/ring-world/r/amber-hollow',
    );
    const address = { ring: 'amber-hollow', overrides: {}, flags: [] };
    expect(formatPostcardUrl(address, 'https://example.com').fullUrl).toBe(
      'https://example.com/ring-world/r/amber-hollow',
    );
    const read = readAddress(stripBase('/ring-world/r/amber-hollow'), '', () => 0.5);
    expect(read.error).toBeUndefined();
    expect(read.address.ring).toBe('amber-hollow');
  });
});
