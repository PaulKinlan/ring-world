// Guard for ?flags=cylinder-light-sources on the main thread (log 2026-12-11-cylinder-light-sources-web-effects): an apps/web model whose result reaches a render pass through a bridge asks the frame light (`frameLightAtInto`) with the page flag, and its boot reads that flag once from the page. It does not list every file that may sample the ring's light scheme: a closed list would fail unrelated work each time a feature adds one.
import { describe, expect, it } from 'vitest';

// Every non-test source under `apps/web/src`, keyed by its path relative to `apps/web/src` (Vite keys files in this folder `./<file>.ts`, the rest `../<dir>/<file>.ts`).
const RAW_SOURCES: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts', '!../**/*.d.ts'], {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
  ).map(([key, text]) => [key.replace(/^\.\//, 'flags/').replace(/^\.\.\//, ''), text]),
);

/** The source of `apps/web/src/<path>`; throws when the glob did not find it. */
function source(path: string): string {
  const text = RAW_SOURCES[path];
  if (text === undefined) throw new Error(`no source at apps/web/src/${path}`);
  return text;
}

/** Models whose result reaches a render pass through a bridge: each must ask the frame light, and its boot must hand it the page flag. */
const FRAME_LIGHT_CALLERS: readonly { model: string; fn: string; boot: string }[] = [
  { model: 'arch-sunbeams/rays.ts', fn: 'computeArchSunbeamShafts', boot: 'arch-sunbeams/boot.ts' },
  {
    model: 'meteor-shower/radiant.ts',
    fn: 'buildMeteorRadiantSample',
    boot: 'meteor-shower/boot.ts',
  },
  { model: 'rim-aurora/activity.ts', fn: 'computeRimAuroraActivity', boot: 'rim-aurora/boot.ts' },
  {
    model: 'starwell-beams/shafts.ts',
    fn: 'computeStarwellBeamField',
    boot: 'starwell-beams/boot.ts',
  },
];

/** Samplers in `@arcward/sim` whose result an apps/web boot sends to a render pass: the sampler asks the frame light itself (guarded by `packages/sim/src/frame-light-callers.test.ts`), so the boot must hand it the page flag. */
const SIM_FRAME_LIGHT_CALLERS: readonly { fn: string; boot: string }[] = [
  { fn: 'sampleShadowFlickerInto', boot: 'transit/boot.ts' },
];

// A call of the scheme sampler, including through a namespace (`lightMod.lightAtInto(`); `frameLightAtInto(` does not match (capital L).

describe('apps/web light samplers follow the frame light where they are drawn', () => {
  it('finds the web sources', () => {
    expect(source('arch-sunbeams/rays.ts')).toContain('computeArchSunbeamShafts');
  });

  it('has every bridged model ask frameLightAtInto with the flag its boot reads from the page', () => {
    for (const { model, fn, boot } of FRAME_LIGHT_CALLERS) {
      expect(source(model), model).toMatch(/\bframeLightAtInto\([^)]*\bcylinderSources\s*,?\s*\)/);
      const bootText = source(boot);
      expect(bootText, boot).toMatch(/const cylinderSources = cylinderLightSourcesOn\(app\);/);
      // The model call in the boot passes that value, not a literal.
      expect(bootText, boot).toMatch(new RegExp(`\\b${fn}\\([^)]*\\bcylinderSources\\b`));
    }
  });

  it('has every boot of a bridged @arcward/sim sampler hand it the page flag', () => {
    for (const { fn, boot } of SIM_FRAME_LIGHT_CALLERS) {
      const bootText = source(boot);
      expect(bootText, boot).toMatch(/const cylinderSources = cylinderLightSourcesOn\(app\);/);
      // The arguments nest calls (`absS(pos)`), so the match runs to the end of the statement.
      expect(bootText, boot).toMatch(new RegExp(`\\b${fn}\\([^;]*?\\bcylinderSources,`));
    }
  });
});
