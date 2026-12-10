import type { Feature, RingPos, WaterSample } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import * as worldgen from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import {
  type AcousticWorldQueries,
  createWorldgenAcousticQueries,
  isOneillOptionBWindowStrip,
  mapWorldgenMaterialToFootstep,
  probeWorldAcoustics,
  projectDirectionPan,
  resolveOneillOptionBWindowPairs,
} from './world-probe.ts';

const DRY: WaterSample = {
  kind: 'none',
  surfaceM: Number.NaN,
  depthM: 0,
  flowS: 0,
  flowU: 0,
};

function makeSpec() {
  return buildRing('amber-hollow', { ringClass: 'tuned' }).spec;
}

describe('world-probe spatial acoustics (#1131, #1132)', () => {
  it('projects ring-frame offsets onto listener right axis matching computeRimWallPan', () => {
    // yaw = 0 faces +s, so +u is right (+1) and -u is left (-1).
    expect(projectDirectionPan(0, 50, 0)).toBeCloseTo(1, 5);
    expect(projectDirectionPan(0, -50, 0)).toBeCloseTo(-1, 5);
    // yaw = pi faces -s, flipping +u to left (-1).
    expect(projectDirectionPan(0, 50, Math.PI)).toBeCloseTo(-1, 5);
    // yaw = pi/2 faces +u, placing +u straight ahead (0) and +s to left (-1).
    expect(projectDirectionPan(0, 50, Math.PI / 2)).toBeCloseTo(0, 5);
    expect(projectDirectionPan(50, 0, Math.PI / 2)).toBeCloseTo(-1, 5);
    expect(projectDirectionPan(0, 0, 0)).toBe(0);
    expect(projectDirectionPan(Number.NaN, 10, 0)).toBe(0);
  });

  it('detects shoreline surf pan, highland river flow/submersion, and directional waterfall features', () => {
    const spec = makeSpec();
    const pos: RingPos = { ts0: 0, s: 10, u: 0, h: 12 };

    // Sea lies strictly to the right (+u) while standing on dry coastal land.
    const coastQueries: AcousticWorldQueries = {
      heightAt: (_ts0, _s, u) => (u > 5 ? -4 : 10),
      waterAt: (_ts0, _s, u) =>
        u > 5 ? { kind: 'sea', surfaceM: 0, depthM: 4, flowS: 0, flowU: 0 } : DRY,
      climateAt: () => ({ rainMm: 950, tempC: 16, wetness: 0.6 }),
      plantCover: () => 0.7,
    };
    const coast = probeWorldAcoustics(spec, pos, 0, coastQueries);
    expect(coast.submerged).toBe(0);
    expect(coast.waterProximity).toBeGreaterThan(0.5);
    expect(coast.waterPan).toBeGreaterThan(0.8);
    expect(coast.waterFlow).toBeGreaterThan(0.35);
    expect(coast.foliageRustle).toBeGreaterThan(0.4);
    expect(coast.biomeChorus).toBeGreaterThan(0.3);

    // Turning 180 deg flips coastal surf stereo pan cleanly to the left.
    const coastFlipped = probeWorldAcoustics(spec, pos, Math.PI, coastQueries);
    expect(coastFlipped.waterPan).toBeLessThan(-0.8);

    // Highland river at h = 240 m: detects true submersion and fast rushing flow despite h >> 0.
    const highlandPos: RingPos = { ts0: 0, s: 10, u: 0, h: 239 };
    const riverQueries: AcousticWorldQueries = {
      heightAt: () => 235,
      waterAt: () => ({ kind: 'river', surfaceM: 241, depthM: 6, flowS: 2.8, flowU: 0 }),
      climateAt: () => ({ rainMm: 1400, tempC: 10, wetness: 0.75 }),
      plantCover: () => 0,
    };
    const inRiver = probeWorldAcoustics(spec, highlandPos, 0, riverQueries);
    expect(inRiver.submerged).toBeCloseTo(1, 5);
    expect(inRiver.waterProximity).toBe(1);
    expect(inRiver.waterFlow).toBeGreaterThan(0.75);
    expect(inRiver.foliageRustle).toBe(0);

    // Waterfall notable feature 60 m to the left (-u) produces directional waterfall proximity & pan.
    const wfFeat: Feature = {
      id: 1,
      kind: 'waterfall',
      pos: { ts0: 0, s: 10, u: -60, h: 18 },
      score: 0.9,
      sizeM: 40,
      nameSeed: 42,
    };
    const wfQueries: AcousticWorldQueries = {
      heightAt: () => 10,
      waterAt: () => DRY,
      climateAt: () => ({ rainMm: 800, tempC: 14, wetness: 0.5 }),
      plantCover: () => 0.4,
      featuresNear: () => [wfFeat],
    };
    const nearWf = probeWorldAcoustics(spec, pos, 0, wfQueries);
    expect(nearWf.waterfallProximity).toBeGreaterThan(0.45);
    expect(nearWf.waterfallPan).toBeLessThan(-0.85);
  });

  it('computes canyon cliff echo and terrain shelter in steep gorges and fades biome layers at altitude', () => {
    const spec = makeSpec();
    const gorgePos: RingPos = { ts0: 0, s: 10, u: 0, h: 12 };
    // Surrounded by steep +60 m canyon walls on all sides at 20 m and 72 m.
    const gorgeQueries: AcousticWorldQueries = {
      heightAt: (_ts0, s, u) => (Math.hypot(s - 10, u) > 5 ? 72 : 10),
      waterAt: () => DRY,
      climateAt: () => ({ rainMm: 120, tempC: -6, wetness: 0.12 }),
      plantCover: () => 0.8,
    };
    const gorge = probeWorldAcoustics(spec, gorgePos, 0, gorgeQueries);
    expect(gorge.shelter).toBeGreaterThan(0.8);
    expect(gorge.cliffEcho).toBeGreaterThan(0.75);
    // Freezing arid canyon suppresses living insect/bird chorus cleanly.
    expect(gorge.biomeChorus).toBe(0);

    // High above ground (AGL = 150 m), foliage rustle, chorus, and canyon shelter fade to 0.
    const skyPos: RingPos = { ts0: 0, s: 10, u: 0, h: 160 };
    const lushQueries: AcousticWorldQueries = {
      heightAt: () => 10,
      waterAt: () => DRY,
      climateAt: () => ({ rainMm: 1500, tempC: 22, wetness: 0.8 }),
      plantCover: () => 0.95,
    };
    const highSky = probeWorldAcoustics(spec, skyPos, 0, lushQueries);
    expect(highSky.foliageRustle).toBe(0);
    expect(highSky.biomeChorus).toBe(0);
    expect(highSky.shelter).toBe(0);
    expect(highSky.cliffEcho).toBe(0);
  });

  it('runs against real @arcward/worldgen within < 0.5 ms per 10 Hz poll (budget guard 10x)', async () => {
    const spec = makeSpec();
    const queries = createWorldgenAcousticQueries(worldgen, spec);
    const pos: RingPos = { ts0: 4, s: 16, u: 120, h: 18 };
    const first = probeWorldAcoustics(spec, pos, 0.4, queries);
    expect(Number.isFinite(first.groundH)).toBe(true);
    expect(first.waterProximity).toBeGreaterThanOrEqual(0);
    expect(first.waterProximity).toBeLessThanOrEqual(1);
    expect(first.foliageRustle).toBeGreaterThanOrEqual(0);
    expect(first.foliageRustle).toBeLessThanOrEqual(1);
    expect(['grass', 'sand', 'rock', 'snow', 'water', 'foundation', 'metal']).toContain(
      first.surfaceMaterial,
    );

    const CALLS = 20;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < CALLS; i++) {
          probeWorldAcoustics(spec, pos, 0.4, queries);
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 10 },
    );
    const perPollNormMs = m.normalisedMs / CALLS;
    console.info(
      `[audio world-probe bench] per-poll raw=${(m.ms / CALLS).toFixed(4)} ms normalised=${perPollNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget < 0.5 ms)`,
    );
    // Real budget: < 0.5 ms per 10 Hz poll; CI guard 10x = 5 ms per AGENTS.md rule 9.
    expect(perPollNormMs).toBeLessThan(5);
  });

  it('maps worldgen materials to FootstepMaterial, overrides shallow wading to water, and skips materialAt while airborne (#1172)', () => {
    const spec = makeSpec();
    const ids = {
      water: 0 as never,
      sand: 1 as never,
      grass: 2 as never,
      rock: 3 as never,
      snow: 4 as never,
      foundation: 5 as never,
    };
    expect(mapWorldgenMaterialToFootstep(ids.water, ids)).toBe('water');
    expect(mapWorldgenMaterialToFootstep(ids.sand, ids)).toBe('sand');
    expect(mapWorldgenMaterialToFootstep(ids.grass, ids)).toBe('grass');
    expect(mapWorldgenMaterialToFootstep(ids.rock, ids)).toBe('rock');
    expect(mapWorldgenMaterialToFootstep(ids.snow, ids)).toBe('snow');
    expect(mapWorldgenMaterialToFootstep(ids.foundation, ids)).toBe('foundation');

    // Near ground on rock -> calls materialAt and returns 'rock'.
    let matCalls = 0;
    const rockQueries: AcousticWorldQueries = {
      heightAt: () => 50,
      waterAt: () => DRY,
      climateAt: () => ({ rainMm: 300, tempC: 10, wetness: 0.2 }),
      plantCover: () => 0,
      materialAt: () => {
        matCalls++;
        return 'rock';
      },
    };
    const onRock = probeWorldAcoustics(spec, { ts0: 0, s: 10, u: 0, h: 51.7 }, 0, rockQueries);
    expect(onRock.surfaceMaterial).toBe('rock');
    expect(matCalls).toBe(1);

    // Airborne (AGL = 30 m) -> skips materialAt cleanly for zero extra flight cost.
    const airborne = probeWorldAcoustics(spec, { ts0: 0, s: 10, u: 0, h: 80 }, 0, rockQueries);
    expect(airborne.surfaceMaterial).toBe('grass');
    expect(matCalls).toBe(1);

    // Wading in physically consistent ankle/calf-deep stream (groundH=50, surfaceM=50.35,
    // depthM=0.35, eye height h=51.7) -> overrides to 'water', while high flyover (h=80) does not.
    const wadeQueries: AcousticWorldQueries = {
      ...rockQueries,
      waterAt: () => ({ kind: 'stream', surfaceM: 50.35, depthM: 0.35, flowS: 0.8, flowU: 0 }),
    };
    const wading = probeWorldAcoustics(spec, { ts0: 0, s: 10, u: 0, h: 51.7 }, 0, wadeQueries);
    expect(wading.surfaceMaterial).toBe('water');
    const flyOverStream = probeWorldAcoustics(spec, { ts0: 0, s: 10, u: 0, h: 80 }, 0, wadeQueries);
    expect(flyOverStream.surfaceMaterial).toBe('grass');
  });

  it('guards extreme pos.ts0 sNorm overflow, nullish waterAt, and malformed featuresNear (#2074)', () => {
    const spec = makeSpec();
    const seenSNorm: number[] = [];
    const clim = { ...worldgen.createClimateSample(), tempC: 16, wetness: 0.4 };
    const queries: AcousticWorldQueries = {
      heightAt: () => 0,
      waterAt: () => null as unknown as ReturnType<AcousticWorldQueries['waterAt']>,
      climateAt: (sNorm) => {
        seenSNorm.push(sNorm);
        return clim;
      },
      plantCover: () => 0.3,
      featuresNear: () =>
        [
          null,
          { kind: 'waterfall', pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } },
        ] as unknown as ReturnType<NonNullable<AcousticWorldQueries['featuresNear']>>,
    };
    const res = probeWorldAcoustics(spec, { ts0: 1e308, s: 5, u: 0, h: 10 }, 0, queries);
    expect(Number.isFinite(seenSNorm[0])).toBe(true);
    expect(seenSNorm[0]).toBeGreaterThanOrEqual(0);
    expect(seenSNorm[0]).toBeLessThan(1);
    expect(Number.isFinite(res.waterProximity)).toBe(true);
    expect(Number.isFinite(res.waterfallProximity)).toBe(true);

    // Array payloads, partial NaN flow, and non-string materialAt outputs degrade safely.
    const arrRes = probeWorldAcoustics(
      [] as unknown as typeof spec,
      [] as unknown as Parameters<typeof probeWorldAcoustics>[1],
      0,
      [] as unknown as AcousticWorldQueries,
    );
    expect(arrRes.surfaceMaterial).toBe('grass');
    expect(arrRes.waterFlow).toBe(0.25);

    const partialNan = probeWorldAcoustics(spec, { ts0: 0, s: 0, u: 0, h: 51.5 }, 0, {
      ...queries,
      heightAt: () => 50,
      waterAt: () => ({ kind: 'river', surfaceM: 50, depthM: 1, flowS: Number.NaN, flowU: 2 }),
    });
    expect(Number.isFinite(partialNan.waterFlow)).toBe(true);

    const dryBadMat = probeWorldAcoustics(spec, { ts0: 0, s: 0, u: 0, h: 51.5 }, 0, {
      ...queries,
      heightAt: () => 50,
      waterAt: () => ({ kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 }),
      materialAt: () =>
        '' as unknown as ReturnType<NonNullable<AcousticWorldQueries['materialAt']>>,
    });
    expect(dryBadMat.surfaceMaterial).toBe('grass');
  });

  it("matches @arcward/worldgen O'Neill Option B glass strips (even 6 & odd 3) and suppresses canopy/chorus with foundation footsteps", () => {
    const baseSpec = makeSpec();
    const bandedEven = {
      ...baseSpec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
      circumferenceM: 24_576,
    };
    const bandedOdd = { ...bandedEven, bands: 3 };
    const bandedDefault = { ...bandedEven, bands: undefined };
    const optionA = {
      ...baseSpec,
      ends: 'caps' as const,
      bands: 1,
      generator: 'oneill-habitat-v1' as const,
    };

    // Pair resolution matches worldgen.resolveCylinderBandPairs bit-for-bit.
    for (const s of [baseSpec, optionA, bandedEven, bandedOdd, bandedDefault]) {
      expect(resolveOneillOptionBWindowPairs(s)).toBe(worldgen.resolveCylinderBandPairs(s));
    }
    expect(resolveOneillOptionBWindowPairs(bandedEven)).toBe(3);
    expect(resolveOneillOptionBWindowPairs(bandedOdd)).toBe(3);
    expect(resolveOneillOptionBWindowPairs(bandedDefault)).toBe(3);
    expect(resolveOneillOptionBWindowPairs(optionA)).toBe(0);
    expect(resolveOneillOptionBWindowPairs(baseSpec)).toBe(0);

    // Strip classification matches worldgen.isWindowStrip across the circumference.
    for (let i = 0; i < 24; i++) {
      const sNorm = (i + 0.37) / 24;
      const sAbs = sNorm * bandedEven.circumferenceM;
      expect(isOneillOptionBWindowStrip(bandedEven, sNorm)).toBe(
        worldgen.isWindowStrip(bandedEven, sAbs),
      );
      expect(isOneillOptionBWindowStrip(bandedOdd, sNorm)).toBe(
        worldgen.isWindowStrip(bandedOdd, sAbs),
      );
    }

    // Probe on Land Strip (sNorm = 0.08 -> phase 0.24 < 0.5) vs Glass Strip (sNorm = 0.25 -> phase 0.75 >= 0.5).
    const lushQueries: AcousticWorldQueries = {
      heightAt: () => 0,
      waterAt: () => DRY,
      climateAt: () => ({ rainMm: 1200, tempC: 20, wetness: 0.7 }),
      plantCover: () => 0.85,
      materialAt: () => 'grass',
    };
    const onLand = probeWorldAcoustics(
      bandedEven,
      { ts0: 0, s: 0.08 * bandedEven.circumferenceM, u: 0, h: 1.7 },
      0,
      lushQueries,
    );
    expect(onLand.foliageRustle).toBeGreaterThan(0.5);
    expect(onLand.biomeChorus).toBeGreaterThan(0.5);
    expect(onLand.surfaceMaterial).toBe('grass');

    const onWindow = probeWorldAcoustics(
      bandedEven,
      { ts0: 0, s: 0.25 * bandedEven.circumferenceM, u: 0, h: 1.7 },
      0,
      lushQueries,
    );
    expect(onWindow.foliageRustle).toBe(0);
    expect(onWindow.biomeChorus).toBe(0);
    expect(onWindow.surfaceMaterial).toBe('foundation');

    // Case-insensitive defaulted `oneill-banded-v1` resolves to 3 pairs, and glass bays suppress coastal water & cliff echo.
    expect(
      resolveOneillOptionBWindowPairs({
        ends: 'caps',
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ' as typeof bandedEven.generator,
      }),
    ).toBe(3);

    const wetCanyonOnWindow = probeWorldAcoustics(
      bandedEven,
      { ts0: 0, s: 0.25 * bandedEven.circumferenceM, u: 0, h: 1.7 },
      0,
      {
        heightAt: (_ts0, s, u) =>
          Math.hypot(s - 0.25 * bandedEven.circumferenceM, u) > 5 ? 60 : 0,
        waterAt: () => ({ kind: 'sea', surfaceM: 3, depthM: 3, flowS: 0, flowU: 0 }),
        climateAt: () => ({ rainMm: 1400, tempC: 20, wetness: 0.9 }),
        plantCover: () => 0.9,
        materialAt: () => 'water',
      },
    );
    expect(wetCanyonOnWindow.submerged).toBe(0);
    expect(wetCanyonOnWindow.waterProximity).toBe(0);
    expect(wetCanyonOnWindow.waterfallProximity).toBe(0);
    expect(wetCanyonOnWindow.shelter).toBe(0);
    expect(wetCanyonOnWindow.cliffEcho).toBe(0);
    expect(wetCanyonOnWindow.surfaceMaterial).toBe('foundation');
  });
});
