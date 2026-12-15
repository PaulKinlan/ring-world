import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CLOSED_CYLINDER_AUTO_FLAGS,
  discoverPasses,
  enabledPasses,
  isClosedCylinderRing,
} from './passes.ts';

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

  it('auto-activates closed-cylinder passes on ends === "caps" or bands > 1 while leaving open rings unchanged (#2219)', () => {
    expect(isClosedCylinderRing(undefined)).toBe(false);
    expect(isClosedCylinderRing(null)).toBe(false);
    expect(isClosedCylinderRing({})).toBe(false);
    expect(isClosedCylinderRing({ ends: 'rim', bands: 1 })).toBe(false);
    expect(isClosedCylinderRing({ bands: Number.NaN })).toBe(false);
    expect(isClosedCylinderRing({ ends: 'caps' })).toBe(true);
    expect(isClosedCylinderRing({ ends: 'caps', bands: 6 })).toBe(true);
    expect(isClosedCylinderRing({ bands: 6 })).toBe(true);

    const all = discoverPasses();
    const openIds = new Set(
      enabledPasses(all, new Set(), { ends: 'rim', bands: 1 }).map((e) => e.id),
    );
    for (const id of CLOSED_CYLINDER_AUTO_FLAGS) {
      expect(openIds.has(id)).toBe(false);
    }

    const capIds = new Set(
      enabledPasses(all, new Set(), { ends: 'caps', bands: 6 }).map((e) => e.id),
    );
    for (const id of CLOSED_CYLINDER_AUTO_FLAGS) {
      expect(capIds.has(id)).toBe(true);
    }

    const optOutIds = new Set(
      enabledPasses(all, new Set(['no-endcap-veil', '-oneill-mirror-glint']), {
        ends: 'caps',
        bands: 6,
      }).map((e) => e.id),
    );
    expect(optOutIds.has('endcap-veil')).toBe(false);
    expect(optOutIds.has('oneill-mirror-glint')).toBe(false);
    expect(optOutIds.has('axial-beams')).toBe(true);
    expect(optOutIds.has('cylinder-cityglow')).toBe(true);
    expect(optOutIds.has('habitat-lights')).toBe(true);
  });

  it('aliases legacy consolidated pass flags while honoring opt-outs (#6468, #6486, #6535, #6584, #6626, #6650, #6672, #6702, #6721)', () => {
    const all = discoverPasses();
    const aliasedIds = new Set(
      enabledPasses(
        all,
        new Set([
          'cloud-glory',
          'fog-bow',
          'noctilucent',
          'nacreous-clouds',
          'airglow-limb',
          'ice-halo',
          'parhelic-circle',
          'tangent-halo',
          'circumzenithal-arc',
          'sun-pillars',
          'gorge-spraybows',
          'lunar-moonbow',
          'eclipse-corona',
          'subsun-glint',
          'galactic-rift',
          'zodiacal-band',
          'gegenschein',
          'valley-inversion',
          'shore-glow',
          'rim-meteors',
          'wingtip-trails',
          'anticrepuscular-rays',
          'banner-clouds',
          'cirrus-wisps',
          'upper-sprites',
        ]),
      ).map((e) => e.id),
    );
    expect(aliasedIds.has('cloud-glories')).toBe(true);
    expect(aliasedIds.has('cloud-lightning')).toBe(true);
    expect(aliasedIds.has('noctilucent-clouds')).toBe(true);
    expect(aliasedIds.has('halo-sundogs')).toBe(true);
    expect(aliasedIds.has('lenticular-caps')).toBe(true);
    expect(aliasedIds.has('clouds')).toBe(true);
    expect(aliasedIds.has('sky-rainbow')).toBe(true);
    expect(aliasedIds.has('solar-corona')).toBe(true);
    expect(aliasedIds.has('subsun-glitter')).toBe(true);
    expect(aliasedIds.has('galactic-band')).toBe(true);
    expect(aliasedIds.has('sun-shafts')).toBe(true);
    expect(aliasedIds.has('valley-mist')).toBe(true);
    expect(aliasedIds.has('sea-phosphor')).toBe(true);
    expect(aliasedIds.has('meteor-shower')).toBe(true);
    expect(aliasedIds.has('sky-trails')).toBe(true);
    for (const removed of [
      'banner-clouds',
      'cirrus-wisps',
      'upper-sprites',
      'airglow-limb',
      'gegenschein',
      'sun-pillars',
      'anticrepuscular-rays',
      'nacreous-clouds',
      'zodiacal-band',
      'circumzenithal-arc',
      'gorge-spraybows',
      'lunar-moonbow',
      'fog-bow',
      'parhelic-circle',
      'tangent-halo',
      'galactic-rift',
      'valley-inversion',
      'shore-glow',
      'rim-meteors',
      'wingtip-trails',
    ]) {
      expect(aliasedIds.has(removed)).toBe(false);
      expect(all.some((e) => e.id === removed)).toBe(false);
    }

    const optedOut = new Set(
      enabledPasses(
        all,
        new Set([
          'cloud-glory',
          'fog-bow',
          'noctilucent',
          'nacreous-clouds',
          'airglow-limb',
          'ice-halo',
          'parhelic-circle',
          'tangent-halo',
          'circumzenithal-arc',
          'sun-pillars',
          'gorge-spraybows',
          'lunar-moonbow',
          'eclipse-corona',
          'subsun-glint',
          'galactic-rift',
          'zodiacal-band',
          'gegenschein',
          'valley-inversion',
          'shore-glow',
          'rim-meteors',
          'wingtip-trails',
          'anticrepuscular-rays',
          'banner-clouds',
          'cirrus-wisps',
          'upper-sprites',
          'no-cloud-glories',
          'no-cloud-lightning',
          '-noctilucent',
          '-nacreous-clouds',
          '-airglow-limb',
          'no-halo-sundogs',
          'no-lenticular-caps',
          'no-render-clouds',
          'no-sky-rainbow',
          '-eclipse-corona',
          'no-subsun-glitter',
          '-galactic-rift',
          '-zodiacal-band',
          '-gegenschein',
          'no-sun-shafts',
          'no-valley-mist',
          'no-sea-phosphor',
          '-rim-meteors',
          '-wingtip-trails',
        ]),
      ).map((e) => e.id),
    );
    expect(optedOut.has('cloud-glories')).toBe(false);
    expect(optedOut.has('cloud-lightning')).toBe(false);
    expect(optedOut.has('noctilucent-clouds')).toBe(false);
    expect(optedOut.has('halo-sundogs')).toBe(false);
    expect(optedOut.has('lenticular-caps')).toBe(false);
    expect(optedOut.has('clouds')).toBe(false);
    expect(optedOut.has('sky-rainbow')).toBe(false);
    expect(optedOut.has('solar-corona')).toBe(false);
    expect(optedOut.has('subsun-glitter')).toBe(false);
    expect(optedOut.has('galactic-band')).toBe(false);
    expect(optedOut.has('sun-shafts')).toBe(false);
    expect(optedOut.has('valley-mist')).toBe(false);
    expect(optedOut.has('sea-phosphor')).toBe(false);
    expect(optedOut.has('meteor-shower')).toBe(false);
    expect(optedOut.has('sky-trails')).toBe(false);

    const perAliasOptedOut = new Set(
      enabledPasses(
        all,
        new Set([
          'fog-bow',
          '-fog-bow',
          'tangent-halo',
          'no-tangent-halo',
          'sun-pillars',
          'no-sun-pillars',
          'lunar-moonbow',
          '-lunar-moonbow',
          'nacreous-clouds',
          '-nacreous-clouds',
          'airglow-limb',
          '-airglow-limb',
          'zodiacal-band',
          'no-zodiacal-band',
          'gegenschein',
          'no-gegenschein',
          'anticrepuscular-rays',
          '-anticrepuscular-rays',
          'banner-clouds',
          '-banner-clouds',
          'cirrus-wisps',
          'no-cirrus-wisps',
          'upper-sprites',
          '-upper-sprites',
        ]),
      ).map((e) => e.id),
    );
    expect(perAliasOptedOut.has('cloud-glories')).toBe(false);
    expect(perAliasOptedOut.has('cloud-lightning')).toBe(false);
    expect(perAliasOptedOut.has('halo-sundogs')).toBe(false);
    expect(perAliasOptedOut.has('lenticular-caps')).toBe(false);
    expect(perAliasOptedOut.has('clouds')).toBe(false);
    expect(perAliasOptedOut.has('sky-rainbow')).toBe(false);
    expect(perAliasOptedOut.has('noctilucent-clouds')).toBe(false);
    expect(perAliasOptedOut.has('galactic-band')).toBe(false);
    expect(perAliasOptedOut.has('sun-shafts')).toBe(false);
  });
});
