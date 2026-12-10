import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import { computeSoundscapeSnapshotParams, type SoundscapeAudioMath } from './soundscape-params.ts';

const stubMath: SoundscapeAudioMath = {
  computeRimWallProximity: () => 0.1,
  computeRimWallPan: () => 0,
  computeHighAltitudeFactor: (h, thick, density) =>
    density <= 0.005 || (thick > 0 && h >= thick) ? 1 : 0,
  computeCraftAirspeedFactor: (speedMps) => Math.min(1, Math.max(0, speedMps / 120)),
};

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    ...buildRing('amber-hollow', { ringClass: 'tuned' }).spec,
    ...overrides,
  };
}

describe('audio soundscape-params core bare-/ honesty guards', () => {
  it('enforces exact 0 atmospheric soundscape on wrecked hulks and nullish atmosphere/light inputs', () => {
    const wreckedSpec = makeSpec({
      condition: 'wrecked',
      oceanFraction: 0.6,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
    });

    const wreckedSnap = computeSoundscapeSnapshotParams(
      {
        spec: wreckedSpec,
        pos: { ts0: 0, s: 10, u: 0, h: -4 },
        yawRad: Number.NaN,
        speedMps: 80,
        airThicknessM: 30_000,
        light: { sunVisible: Number.NaN, skyLight: Number.NaN },
        groundH: 25,
        hallResonance: 0.9,
      },
      stubMath,
    );
    expect(wreckedSnap.airDensity).toBe(0);
    expect(wreckedSnap.submerged).toBe(0);
    expect(wreckedSnap.waterProximity).toBe(0);
    expect(wreckedSnap.waterfallProximity).toBe(0);
    expect(wreckedSnap.foliageRustle).toBe(0);
    expect(wreckedSnap.biomeChorus).toBe(0);
    expect(wreckedSnap.enclosure).toBe(0);
    expect(wreckedSnap.caveDepth).toBe(0);
    expect(wreckedSnap.dripActivity).toBe(0);
    expect(wreckedSnap.craftAirspeed).toBe(0);
    expect(wreckedSnap.hallResonance).toBe(0);

    // Missing spec.atmosphere degrades cleanly without throwing TypeError.
    const noAtmoSnap = computeSoundscapeSnapshotParams(
      {
        spec: { ...makeSpec(), atmosphere: undefined } as unknown as RingSpec,
        pos: { ts0: 0, s: 0, u: 0, h: 10 },
        yawRad: 0,
        speedMps: 0,
        airThicknessM: Number.NaN,
        light: undefined as unknown as { sunVisible: number; skyLight: number },
      },
      stubMath,
    );
    expect(noAtmoSnap.airDensity).toBe(0);
    expect(noAtmoSnap.airThicknessM).toBe(0);
    expect(noAtmoSnap.daylight).toBe(1);
  });

  it("suppresses ocean, cave, foliage & chorus layers over O'Neill Option B glass strips while preserving interior hallResonance", () => {
    const circM = 24_576;
    const bandedSpec = makeSpec({
      ends: 'caps',
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ' as RingSpec['generator'],
      circumferenceM: circM,
      oceanFraction: 0.55,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.15 },
    });

    // Over Window Strip 1 (sNorm = 0.25 -> phase 0.75 >= 0.5): no ocean/caves/foliage, keeps airDensity + hallResonance.
    const onGlass = computeSoundscapeSnapshotParams(
      {
        spec: bandedSpec,
        pos: { ts0: 0, s: 0.25 * circM, u: 0, h: -2 },
        yawRad: 0,
        speedMps: 0,
        airThicknessM: 30_000,
        light: { sunVisible: 1, skyLight: 1 },
        groundH: 20,
        hallResonance: 0.52,
      },
      stubMath,
    );
    expect(onGlass.airDensity).toBe(1);
    expect(onGlass.hallResonance).toBeCloseTo(0.52, 5);
    expect(onGlass.submerged).toBe(0);
    expect(onGlass.waterProximity).toBe(0);
    expect(onGlass.enclosure).toBe(0);
    expect(onGlass.caveDepth).toBe(0);
    expect(onGlass.dripActivity).toBe(0);

    // Over Land Strip 1 (sNorm = 0.08 -> phase 0.24 < 0.5): ocean shore & cave acoustics remain live.
    const onLand = computeSoundscapeSnapshotParams(
      {
        spec: bandedSpec,
        pos: { ts0: 0, s: 0.08 * circM, u: 0, h: -2 },
        yawRad: 0,
        speedMps: 0,
        airThicknessM: 30_000,
        light: { sunVisible: 1, skyLight: 1 },
        groundH: 20,
        hallResonance: 0.52,
      },
      stubMath,
    );
    expect(onLand.submerged).toBe(1);
    expect(onLand.waterProximity).toBe(1);
    expect(onLand.enclosure).toBeGreaterThan(0.9);
  });
});
