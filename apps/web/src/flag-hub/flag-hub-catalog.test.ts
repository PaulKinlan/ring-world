import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAG_HUB_CATALOG } from 'virtual:arcward-flag-hub-catalog';
import { describe, expect, it } from 'vitest';
import { allFlags } from '../skeleton/flags.ts';

describe('virtual:arcward-flag-hub-catalog (#5751)', () => {
  it('matches allFlags() metadata 1:1 without importing any src/flags/*.ts module at runtime', () => {
    const actual = allFlags().map((f) => ({
      name: f.name,
      task: f.task,
      turnsOn: f.turnsOn,
      ...(f.defaultEnabled === true ? { defaultEnabled: true } : {}),
      ...(f.hub !== undefined ? { hub: f.hub } : {}),
    }));

    expect(FLAG_HUB_CATALOG).toEqual(actual);
    expect(FLAG_HUB_CATALOG.length).toBeGreaterThan(100);
  });

  it('keeps flag-hub/boot.ts and flag-hub/presets.ts free of static imports of skeleton/flags.ts', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    for (const file of ['boot.ts', 'presets.ts']) {
      const src = readFileSync(join(dir, file), 'utf8');
      expect(src, `${file} must use virtual:arcward-flag-hub-catalog`).not.toMatch(
        /from\s+['"]\.\.\/skeleton\/flags\.ts['"]/,
      );
    }
  });
});
