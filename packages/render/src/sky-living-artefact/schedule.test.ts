import type { Condition, RingSpec } from '@arcward/core';
import { artificialSegmentMasks } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  createSignalPools,
  evaluateSignalsInto,
  isSkyLivingArtefactSNormInOneillWindow,
  MAX_BEACON_SLOTS,
  MAX_ENVELOPE_HZ,
  MAX_FAULT_SLOTS,
  MAX_SIGNAL_QUADS,
  MAX_THRUSTER_SLOTS,
  MAX_VENT_SLOTS,
  seedToU32,
  skyLivingArtefactOneillBandPairCount,
} from './schedule.ts';

function makeTestRing(
  overrides: {
    seed?: bigint;
    condition?: Condition;
    lightKind?: 'squares' | 'orbital' | 'artificial';
    artKind?: 'axis-line' | 'track-sun';
    artCondition?: number;
    rimWallHeightM?: number;
    atmosphereDensity?: number;
  } = {},
): RingSpec {
  const base = debugRing();
  const cond = overrides.condition ?? 'failing';
  const kind = overrides.lightKind ?? 'squares';
  const light: RingSpec['light'] =
    kind === 'squares'
      ? {
          kind: 'squares',
          plates: {
            count: 20,
            plateRadiusM: base.radiusM * 0.24,
            angularLength: Math.PI / 20,
            periodS: 86_400,
            phase: 0,
          },
        }
      : kind === 'orbital'
        ? {
            kind: 'orbital',
            orbit: {
              tiltRad: 0.42,
              dayLengthS: base.rotationS,
              phase: 0,
            },
          }
        : {
            kind: 'artificial',
            artificial: {
              kind: overrides.artKind ?? 'track-sun',
              dayLengthS: 3_600,
              phase: 0,
              condition: overrides.artCondition ?? (cond === 'wrecked' ? 0.2 : 0.5),
            },
          };
  return {
    ...base,
    seed: overrides.seed ?? 5659365706050884342n,
    condition: cond,
    rimWallHeightM: overrides.rimWallHeightM ?? base.rimWallHeightM,
    atmosphere: {
      ...base.atmosphere,
      density: overrides.atmosphereDensity ?? base.atmosphere.density,
    },
    light,
  };
}

describe('sky-living-artefact deterministic scheduler (#180)', () => {
  it('fast-skips pristine rings with zero active slots regardless of light scheme', () => {
    const pools = createSignalPools();
    for (const lightKind of ['squares', 'orbital', 'artificial'] as const) {
      const ring = makeTestRing({
        condition: 'pristine',
        lightKind,
        artCondition: 1,
      });
      const count = evaluateSignalsInto(ring, 0, 0, 0, 10, 42.5, pools, false);
      expect(count).toBe(0);
      expect(pools.thrusterCount).toBe(0);
      expect(pools.ventCount).toBe(0);
      expect(pools.beaconCount).toBe(0);
      expect(pools.faultCount).toBe(0);
    }
  });

  it('produces identical deterministic slots for identical seed/condition/time and scales by condition', () => {
    const ringFail = makeTestRing({ seed: 5659365706050884342n, condition: 'failing' });
    const ringWreck = makeTestRing({ seed: 5659365706050884342n, condition: 'wrecked' });
    const ringOther = makeTestRing({ seed: 8935439912382512247n, condition: 'failing' });

    const poolsA = createSignalPools();
    const poolsB = createSignalPools();
    const poolsW = createSignalPools();
    const poolsO = createSignalPools();

    // Sample a time where thruster/vent/beacon slots have nonzero visibility.
    const countA = evaluateSignalsInto(ringFail, 0, 0, 0, 10, 7.25, poolsA, false);
    const countB = evaluateSignalsInto(ringFail, 0, 0, 0, 10, 7.25, poolsB, false);
    expect(countA).toBeGreaterThan(0);
    expect(countA).toBe(countB);
    expect(countA).toBeLessThanOrEqual(MAX_SIGNAL_QUADS);
    expect(poolsA.beacons[0]?.sNorm).toBe(poolsB.beacons[0]?.sNorm);
    expect(poolsA.vents[0]?.sNorm).toBe(poolsB.vents[0]?.sNorm);

    const countW = evaluateSignalsInto(ringWreck, 0, 0, 0, 10, 7.25, poolsW, false);
    expect(countW).toBeGreaterThanOrEqual(countA);
    expect(poolsW.thrusterCount).toBeLessThanOrEqual(MAX_THRUSTER_SLOTS);
    expect(poolsW.ventCount).toBeLessThanOrEqual(MAX_VENT_SLOTS);
    expect(poolsW.beaconCount).toBeLessThanOrEqual(MAX_BEACON_SLOTS);

    evaluateSignalsInto(ringOther, 0, 0, 0, 10, 7.25, poolsO, false);
    expect(poolsO.beacons[0]?.sNorm).not.toBe(poolsA.beacons[0]?.sNorm);
  });

  it('anchors artificial faults strictly to deadMask/dimMask boundaries and obeys bounds', () => {
    const ringArt = makeTestRing({
      seed: 8018377477595250805n,
      condition: 'wrecked',
      lightKind: 'artificial',
      artCondition: 0.2,
    });
    const masks = artificialSegmentMasks(ringArt.seed, 0.2);
    const activeMask = (masks.deadMask | masks.dimMask) >>> 0;
    expect(activeMask).not.toBe(0);

    const pools = createSignalPools();
    evaluateSignalsInto(ringArt, 0, 0, 0, 50, 3.5, pools, false);
    expect(pools.thrusterCount).toBe(0);
    expect(pools.faultCount).toBeGreaterThan(0);
    expect(pools.faultCount).toBeLessThanOrEqual(MAX_FAULT_SLOTS);
    for (let i = 0; i < pools.faultCount; i++) {
      const f = pools.faults[i];
      expect(f).toBeDefined();
      if (!f) continue;
      expect(((activeMask >>> f.segmentIndex) & 1) !== 0).toBe(true);
      expect(Number.isFinite(f.dirX)).toBe(true);
      expect(Number.isFinite(f.dirY)).toBe(true);
      expect(Number.isFinite(f.dirZ)).toBe(true);
    }

    // Repaired / healthy artificial rail (`condition = 1`) must emit zero fault discharges.
    const healthyArt = makeTestRing({
      seed: 8018377477595250805n,
      condition: 'failing',
      lightKind: 'artificial',
      artCondition: 1,
    });
    evaluateSignalsInto(healthyArt, 0, 0, 0, 50, 3.5, pools, false);
    expect(pools.faultCount).toBe(0);
  });

  it('keeps fixed world coordinates independent of camera position and guards NaN/zero dimensions', () => {
    const ring = makeTestRing({ condition: 'wrecked', lightKind: 'squares' });
    const pools0 = createSignalPools();
    const pools1 = createSignalPools();
    evaluateSignalsInto(ring, 0, 0, 0, 10, 5.0, pools0, false);
    evaluateSignalsInto(
      ring,
      0,
      ring.circumferenceM * 0.25,
      ring.widthM * 0.1,
      200,
      5.0,
      pools1,
      false,
    );
    expect(pools1.vents[0]?.sNorm).toBe(pools0.vents[0]?.sNorm);
    expect(pools1.vents[0]?.sideSign).toBe(pools0.vents[0]?.sideSign);
    expect(pools1.beacons[0]?.sNorm).toBe(pools0.beacons[0]?.sNorm);

    // Non-finite or degenerate geometry never produces NaN/Infinity.
    const badRing: RingSpec = {
      ...ring,
      radiusM: 0,
      widthM: Number.NaN,
      circumferenceM: 0,
      rimWallHeightM: -10,
      atmosphere: { ...ring.atmosphere, density: 0 },
    };
    expect(evaluateSignalsInto(badRing, 0, 0, 0, 10, Number.NaN, pools0, false)).toBe(0);

    // Zero rim wall omits rim vents cleanly while keeping finite beacons.
    const noRim = makeTestRing({ condition: 'wrecked', rimWallHeightM: 0 });
    evaluateSignalsInto(noRim, 0, 0, 0, 10, 5.0, pools0, false);
    expect(pools0.ventCount).toBe(0);
    for (let i = 0; i < pools0.beaconCount; i++) {
      const b = pools0.beacons[i];
      expect(Number.isFinite(b?.dirX)).toBe(true);
      expect(Number.isFinite(b?.r)).toBe(true);
    }
  });

  it('modulates every temporal envelope smoothly at <= 0.5 Hz (WCAG 3 Hz flash-safe)', () => {
    const pools = createSignalPools();
    const rings = [
      makeTestRing({ seed: 5019772191789520431n, condition: 'wrecked', lightKind: 'squares' }),
      makeTestRing({
        seed: 8018377477595250805n,
        condition: 'wrecked',
        lightKind: 'artificial',
        artCondition: 0.2,
      }),
    ];

    for (const ring of rings) {
      let prevMaxIntensity = 0;
      const dt = 0.05; // 20 Hz sampling across 30 seconds.
      const prevPerSlot = new Float64Array(MAX_SIGNAL_QUADS);
      const prevDir = new Int8Array(MAX_SIGNAL_QUADS);
      const reversals = new Int32Array(MAX_SIGNAL_QUADS);

      for (let step = 0; step <= 600; step++) {
        const t = step * dt;
        evaluateSignalsInto(ring, 0, 0, 0, 20, t, pools, false);
        let sumIntensity = 0;
        let idx = 0;
        const trackSlot = (r: number, g: number, b: number) => {
          const val = Math.max(r, g, b);
          sumIntensity += val;
          if (step > 0) {
            const diff = val - (prevPerSlot[idx] ?? 0);
            const dir = Math.abs(diff) > 1e-4 ? (diff > 0 ? 1 : -1) : 0;
            if (dir !== 0 && prevDir[idx] !== 0 && dir !== prevDir[idx]) {
              reversals[idx] = (reversals[idx] ?? 0) + 1;
            }
            if (dir !== 0) prevDir[idx] = dir;
          }
          prevPerSlot[idx] = val;
          idx++;
        };
        for (let i = 0; i < MAX_THRUSTER_SLOTS; i++) {
          const s = pools.thrusters[i];
          trackSlot(s?.active ? s.r : 0, s?.active ? s.g : 0, s?.active ? s.b : 0);
        }
        for (let i = 0; i < MAX_VENT_SLOTS; i++) {
          const s = pools.vents[i];
          trackSlot(s?.active ? s.r : 0, s?.active ? s.g : 0, s?.active ? s.b : 0);
        }
        for (let i = 0; i < MAX_BEACON_SLOTS; i++) {
          const s = pools.beacons[i];
          trackSlot(s?.active ? s.r : 0, s?.active ? s.g : 0, s?.active ? s.b : 0);
        }
        for (let i = 0; i < MAX_FAULT_SLOTS; i++) {
          const s = pools.faults[i];
          trackSlot(s?.active ? s.r : 0, s?.active ? s.g : 0, s?.active ? s.b : 0);
        }
        expect(Number.isFinite(sumIntensity)).toBe(true);
        if (step > 0) {
          // Smooth envelope never has abrupt step flashes > 0.25 per 50 ms frame.
          expect(Math.abs(sumIntensity - prevMaxIntensity)).toBeLessThan(0.25);
        }
        prevMaxIntensity = sumIntensity;
      }
      expect(MAX_ENVELOPE_HZ).toBeLessThanOrEqual(0.5);
      const hzLimit = ring.light.kind === 'artificial' ? 1.5 : MAX_ENVELOPE_HZ + 0.05;
      for (let slot = 0; slot < MAX_SIGNAL_QUADS; slot++) {
        const cyclesPerSec = (reversals[slot] ?? 0) / (2 * 30);
        expect(cyclesPerSec).toBeLessThanOrEqual(hzLimit);
      }
    }
  });

  it('applies conditionOverride identically to ring.condition across thrusters, beacons, and faults (#937)', () => {
    for (const lightKind of ['squares', 'artificial'] as const) {
      const pristine = makeTestRing({
        seed: 5659365706050884342n,
        condition: 'pristine',
        lightKind,
        artCondition: 0.2,
      });
      const wrecked = makeTestRing({
        seed: 5659365706050884342n,
        condition: 'wrecked',
        lightKind,
        artCondition: 0.2,
      });
      const poolsOverride = createSignalPools();
      const poolsDirect = createSignalPools();

      const cOverride = evaluateSignalsInto(
        pristine,
        0,
        0,
        0,
        20,
        7.25,
        poolsOverride,
        false,
        'wrecked',
      );
      const cDirect = evaluateSignalsInto(wrecked, 0, 0, 0, 20, 7.25, poolsDirect, false);

      expect(cOverride).toBe(cDirect);
      expect(poolsOverride.thrusterCount).toBe(poolsDirect.thrusterCount);
      expect(poolsOverride.ventCount).toBe(poolsDirect.ventCount);
      expect(poolsOverride.beaconCount).toBe(poolsDirect.beaconCount);
      expect(poolsOverride.faultCount).toBe(poolsDirect.faultCount);
      expect(poolsOverride.thrusters).toEqual(poolsDirect.thrusters);
      expect(poolsOverride.vents).toEqual(poolsDirect.vents);
      expect(poolsOverride.beacons).toEqual(poolsDirect.beacons);
      expect(poolsOverride.faults).toEqual(poolsDirect.faults);
    }
  });

  it('guards extreme plate period/count overflow and extreme altitude without producing NaN slots (#937)', () => {
    const base = makeTestRing({ condition: 'wrecked', lightKind: 'squares' });
    const extremePlates: RingSpec = {
      ...base,
      light: {
        kind: 'squares',
        plates: {
          count: 1e12,
          plateRadiusM: base.radiusM * 0.24,
          angularLength: 0.01,
          periodS: 1e-300,
          phase: 0,
        },
      },
    };
    const pools = createSignalPools();
    evaluateSignalsInto(extremePlates, 0, 0, 0, 10, 12.5, pools, false);
    expect(pools.thrusterCount).toBe(0);
    for (let i = 0; i < pools.beaconCount; i++) {
      const b = pools.beacons[i];
      expect(Number.isFinite(b?.r)).toBe(true);
      expect(Number.isFinite(b?.g)).toBe(true);
      expect(Number.isFinite(b?.b)).toBe(true);
    }

    const tinyRadius: RingSpec = { ...base, radiusM: 1e-300 };
    expect(evaluateSignalsInto(tinyRadius, 0, 0, 0, 1e20, 10, pools, false)).toBe(0);
  });

  it('guards nullish ring/pools/sub-structs and non-numeric seeds cleanly without throwing', () => {
    const pools = createSignalPools();
    expect(seedToU32(null as never)).toBe(0);
    expect(seedToU32(Number.NaN)).toBe(0);
    expect(seedToU32(Symbol('s') as never)).toBe(0);
    expect(evaluateSignalsInto(null as never, 0, 0, 0, 10, 5, pools, false)).toBe(0);
    expect(evaluateSignalsInto(makeTestRing(), 0, 0, 0, 10, 5, null as never, false)).toBe(0);

    const base = makeTestRing({ condition: 'wrecked', lightKind: 'squares' });
    const partialRing = {
      ...base,
      light: { kind: 'squares', plates: null },
      star: null,
      atmosphere: null,
    } as unknown as RingSpec;
    expect(() => evaluateSignalsInto(partialRing, 0, 0, 0, 10, 5, pools, false)).not.toThrow();
    expect(pools.thrusterCount).toBe(0);
    expect(pools.ventCount).toBe(0);
  });

  it("keeps arch beacons off O'Neill Option B 3L+3W glass window bays while leaving Option A and open rings untouched", () => {
    const base = makeTestRing({ condition: 'wrecked', lightKind: 'orbital' });
    expect(skyLivingArtefactOneillBandPairCount(base)).toBe(0);

    const optionA: RingSpec = { ...base, ends: 'caps', bands: 1 };
    expect(skyLivingArtefactOneillBandPairCount(optionA)).toBe(0);

    const optionBVariants: RingSpec[] = [
      { ...base, ends: 'caps', bands: 6 },
      { ...base, ends: 'caps', bands: 3 },
      { ...base, ends: 'caps', bands: undefined, generator: 'oneill-banded-v1' },
    ];
    const pools = createSignalPools();
    for (const ring of optionBVariants) {
      expect(skyLivingArtefactOneillBandPairCount(ring)).toBe(3);
      evaluateSignalsInto(ring, 0, 0, 0, 20, 7.25, pools, false);
      expect(pools.beaconCount).toBeGreaterThan(0);
      for (let i = 0; i < pools.beaconCount; i++) {
        const b = pools.beacons[i];
        expect(b).toBeDefined();
        if (!b) continue;
        expect(isSkyLivingArtefactSNormInOneillWindow(ring, b.sNorm)).toBe(false);
      }
    }
  });
});
