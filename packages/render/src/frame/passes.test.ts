import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverPasses, enabledPasses } from './passes.ts';

describe('pass discovery', () => {
  it('exhaustively discovers every src/*/pass.ts module on disk with valid factory and flag gating', () => {
    const srcRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const diskIds = readdirSync(srcRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(srcRoot, d.name, 'pass.ts')))
      .map((d) => d.name)
      .sort();

    const all = discoverPasses();
    const discoveredIds = all.map((e) => e.id);
    expect([...discoveredIds].sort()).toEqual(diskIds);
    expect(new Set(discoveredIds).size).toBe(discoveredIds.length);
    expect(all.length).toBeGreaterThan(100);

    const noFlags = enabledPasses(all, new Set());
    const noFlagIds = new Set(noFlags.map((e) => e.id));

    for (const entry of all) {
      expect(typeof entry.module.default, `${entry.id} default export`).toBe('function');
      if (entry.module.flag !== undefined) {
        expect(typeof entry.module.flag, `${entry.id} flag type`).toBe('string');
        expect(entry.module.flag.length, `${entry.id} flag non-empty`).toBeGreaterThan(0);
        expect(noFlagIds.has(entry.id), `${entry.id} hidden when flag off`).toBe(false);
        const withOwnFlag = enabledPasses([entry], new Set([entry.module.flag]));
        expect(
          withOwnFlag.some((e) => e.id === entry.id),
          `${entry.id} enabled with flag`,
        ).toBe(true);
      } else {
        expect(noFlagIds.has(entry.id), `${entry.id} enabled by default`).toBe(true);
      }
      if (entry.module.supersededBy !== undefined) {
        expect(Array.isArray(entry.module.supersededBy), `${entry.id} supersededBy array`).toBe(
          true,
        );
        for (const sup of entry.module.supersededBy) {
          const flags = new Set<string>([sup]);
          if (entry.module.flag) flags.add(entry.module.flag);
          expect(
            enabledPasses([entry], flags).some((e) => e.id === entry.id),
            `${entry.id} suppressed by ${sup}`,
          ).toBe(false);
        }
      }
    }
  });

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
