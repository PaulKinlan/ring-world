import { describe, expect, it } from 'vitest';
import { formatIssues, provinceStyles, validateWater, waterLookFor, waterLooks } from '../index.ts';
import { assertSupported } from '../schema-check.ts';
import {
  DEFAULT_WATER_LOOK,
  loadedWaterLooks,
  loadWaterLooks,
  resolveWaterLook,
  validateWaterLooks,
  WATER_LOOK_SCHEMA,
} from './index.ts';

const REQUIRED = [
  'clear-teal',
  'turquoise-shallows',
  'silt-brown',
  'peat-black',
  'mirror-still',
  'glow-green',
  'default',
];
/** Looks of clear water: red is absorbed fastest, then green, then blue (Pope & Fry 1997). */
const CLEAR = ['default', 'clear-teal', 'turquoise-shallows', 'mirror-still', 'glacier-milk'];

describe('water looks', () => {
  it('use only schema keywords the checker supports', () => {
    expect(() => assertSupported(WATER_LOOK_SCHEMA)).not.toThrow();
  });

  it('every shipped file passes the schema and cross-file checks', () => {
    expect(formatIssues(validateWater())).toBe('');
  });

  it('include every look the task names, sorted by key', () => {
    const keys = waterLooks().map((l) => l.key);
    expect(keys).toEqual(expect.arrayContaining(REQUIRED));
    expect(keys).toEqual([...keys].sort());
  });

  it('are physically plausible: clear water loses red fastest', () => {
    for (const key of CLEAR) {
      const a = loadedWaterLooks.byKey.get(key)?.absorptionPerM;
      expect(a, key).toBeDefined();
      if (!a) continue;
      expect(a[0], key).toBeGreaterThan(a[1]);
      expect(a[1], key).toBeGreaterThan(a[2]);
      // Pure water at ~650 nm absorbs ~0.34 per m; clear looks stay near it.
      expect(a[0], key).toBeGreaterThanOrEqual(0.3);
      expect(a[0], key).toBeLessThan(0.7);
    }
    // Stained water (sediment, humic matter) loses blue fastest instead.
    for (const key of ['silt-brown', 'peat-black']) {
      const a = loadedWaterLooks.byKey.get(key)?.absorptionPerM ?? [0, 0, 0];
      expect(a[2], key).toBeGreaterThan(a[0]);
    }
  });

  it('only glowing looks are emissive', () => {
    for (const look of waterLooks()) {
      const glows = look.emissiveRGB.some((c) => c > 0);
      expect(glows, look.key).toBe(look.key.startsWith('glow-'));
    }
  });

  it('every province style resolves to a look, and every shipped style names one', () => {
    for (const ps of provinceStyles) {
      expect(ps.waterLook, ps.id).toBeDefined();
      expect(waterLookFor(ps.id).key, ps.id).toBe(ps.waterLook);
    }
    expect(waterLookFor('stillwater-pans').waveScale).toBe(0);
  });

  it('falls back to default for an unknown style or a style that names none', () => {
    expect(waterLookFor('no-such-style').key).toBe(DEFAULT_WATER_LOOK);
    const refs = { provinceStyles: [{ id: 'plain' }] };
    expect(validateWaterLooks(loadedWaterLooks, refs)).toEqual([]);
  });
});

describe('water look validation catches', () => {
  const good = loadedWaterLooks.byKey.get('clear-teal');

  it('a bad field, a mismatched file name, a missing default and a dangling waterLook', () => {
    const bad = loadWaterLooks({
      'water/clear-teal.json': { ...good, roughness: 2 },
      'water/wrong-name.json': { ...good, key: 'other' },
    });
    const schemaIssues = validateWaterLooks(bad, { provinceStyles: [] });
    expect(formatIssues(schemaIssues)).toMatch(/roughness: 2 is above the maximum 1/);

    const noDefault = loadWaterLooks({
      'water/clear-teal.json': good,
      'water/wrong-name.json': { ...good, key: 'other' },
    });
    const text = formatIssues(
      validateWaterLooks(noDefault, { provinceStyles: [{ id: 'x', waterLook: 'nope' }] }),
    );
    expect(text).toMatch(/file name must be "other.json"/);
    expect(text).toMatch(/must be a "default" water look/);
    expect(text).toMatch(/province-styles\/x.json: waterLook: no water look "nope"/);
  });

  it('a malformed province style without throwing (its own checks report it)', () => {
    const refs = { provinceStyles: [null as unknown as { id: string }] };
    expect(() => validateWaterLooks(loadedWaterLooks, refs)).not.toThrow();
    expect(validateWaterLooks(loadedWaterLooks, refs)).toEqual([]);
    expect(resolveWaterLook(loadedWaterLooks, refs, 'x').key).toBe(DEFAULT_WATER_LOOK);
  });

  it('a duplicate key (including empty filename keys, #1977)', () => {
    const dup = loadWaterLooks({
      'a/default.json': { ...good, key: 'default' },
      'b/default.json': { ...good, key: 'default' },
    });
    expect(formatIssues(validateWaterLooks(dup, { provinceStyles: [] }))).toMatch(/already used/);

    const emptyKeyDup = loadWaterLooks({
      '': { ...good, key: 'default' },
      'b/default.json': { ...good, key: 'default' },
    });
    expect(formatIssues(validateWaterLooks(emptyKeyDup, { provinceStyles: [] }))).toMatch(
      /already used/,
    );
    expect(loadWaterLooks(null as never).looks).toEqual([]);
    expect(validateWaterLooks(null as never, { provinceStyles: [] }).length).toBeGreaterThan(0);
    expect(resolveWaterLook(loadedWaterLooks, null as never, 'x').key).toBe(DEFAULT_WATER_LOOK);

    // Windows backslash paths, missing byKey maps, malformed file entries, and null loaded handles.
    const winLook = loadWaterLooks({ 'water\\default.json': { ...good, key: 'default' } });
    expect(validateWaterLooks(winLook, { provinceStyles: [] })).toEqual([]);
    expect(
      validateWaterLooks(
        { looks: winLook.looks, files: winLook.files, byKey: null as never },
        { provinceStyles: [] },
      ),
    ).toEqual([]);
    expect(
      formatIssues(
        validateWaterLooks(
          { looks: [], files: [null as never], byKey: new Map() },
          { provinceStyles: [] },
        ),
      ),
    ).toContain('malformed loaded water look entry');
    expect(() => resolveWaterLook(null as never, { provinceStyles: [] }, 'x')).toThrow(
      /no "default" water look/,
    );
  });
});
