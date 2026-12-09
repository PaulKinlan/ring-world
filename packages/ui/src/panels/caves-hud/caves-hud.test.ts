import { describe, expect, it } from 'vitest';
import {
  deriveCaveHazard,
  FLOODED_CHAMBER_THRESHOLD_M,
  formatCaveDepthReadout,
  formatChamberSummary,
  formatShaftDistance,
  normalizeCavesHudDetail,
} from './types.ts';

describe('ui-caves-hud sanitization, hazard derivation & formatting', () => {
  it('rejects invalid payloads and clamps non-finite/out-of-range fields', () => {
    expect(normalizeCavesHudDetail(null)).toBeNull();
    expect(normalizeCavesHudDetail(42)).toBeNull();

    const norm = normalizeCavesHudDetail({
      active: true,
      depthBelowM: Number.NaN,
      enclosure: 2.5,
      waterDepthM: 0.4,
      shaftKind: 'invalid-kind',
      nearestShaftDistM: -20,
      shaftBearingDeg: -90,
      skylightLux: -1,
      headlampOn: true,
      headlampCharge: 4,
    });
    expect(norm).not.toBeNull();
    if (!norm) return;

    expect(norm.active).toBe(true);
    expect(norm.visible).toBe(true);
    expect(norm.depthBelowM).toBe(0);
    expect(norm.enclosure).toBe(1);
    expect(norm.waterDepthM).toBe(0.4);
    expect(norm.flooded).toBe(true);
    expect(norm.waterDepthM).toBeGreaterThanOrEqual(FLOODED_CHAMBER_THRESHOLD_M);
    expect(norm.shaftKind).toBe('none');
    expect(norm.nearestShaftDistM).toBe(0);
    expect(norm.shaftBearingDeg).toBe(270);
    expect(norm.skylightLux).toBe(0);
    expect(norm.headlampCharge).toBe(1);
    expect(deriveCaveHazard(norm)).toBe('flooded');
    expect(formatChamberSummary(norm)).toBe('Flooded 0.4 m · Lamp 100%');
  });

  it('derives deep/low-lamp hazards and formats shaft distance & bearings cleanly', () => {
    const deepDark = normalizeCavesHudDetail({
      active: true,
      depthBelowM: 64,
      enclosure: 0.92,
      waterDepthM: 0,
      shaftKind: 'starwell',
      nearestShaftDistM: 1_250,
      shaftBearingDeg: 45,
      skylightLux: 0.02,
      headlampOn: false,
      headlampCharge: 0.85,
    });
    expect(deepDark).not.toBeNull();
    if (!deepDark) return;

    expect(deriveCaveHazard(deepDark)).toBe('low-lamp');
    expect(formatCaveDepthReadout(deepDark)).toBe('-64 m ↓');
    expect(formatShaftDistance(deepDark)).toBe('Starwell Opening 1.3 km NE');
    expect(formatChamberSummary(deepDark)).toBe('Sky 2% · Lamp Off');

    const litDeep = normalizeCavesHudDetail({
      ...deepDark,
      headlampOn: true,
    });
    expect(litDeep).not.toBeNull();
    if (!litDeep) return;
    expect(deriveCaveHazard(litDeep)).toBe('deep');
  });

  it('guards array/nullish payloads, negative bearings, prototype shaftKind keys, and non-finite direct inputs', () => {
    expect(normalizeCavesHudDetail([])).toBeNull();
    const zeroBearing = normalizeCavesHudDetail({ active: true, shaftBearingDeg: -1e-17 });
    expect(zeroBearing?.shaftBearingDeg).toBe(0);
    expect(Object.is(zeroBearing?.shaftBearingDeg, 0)).toBe(true);

    const nullDetail = null as unknown as NonNullable<ReturnType<typeof normalizeCavesHudDetail>>;
    expect(deriveCaveHazard(nullDetail)).toBe('safe');
    expect(formatCaveDepthReadout(nullDetail)).toBe('Surface · 0 m');
    expect(formatShaftDistance(nullDetail)).toBe('Sealed Rock · 0% enclosed');
    expect(formatChamberSummary(nullDetail)).toBe('Sky 0% · Lamp Off');

    const rawBad = {
      active: true,
      visible: true,
      depthBelowM: Number.NaN,
      enclosure: Number.NaN,
      flooded: false,
      waterDepthM: Number.NaN,
      shaftKind: 'toString' as unknown as 'none',
      nearestShaftDistM: 120,
      shaftBearingDeg: -45,
      skylightLux: Number.NaN,
      headlampOn: true,
      headlampCharge: Number.NaN,
    };
    expect(formatCaveDepthReadout(rawBad)).toBe('Surface · 0 m');
    expect(formatShaftDistance(rawBad)).toBe('Sealed Rock · 0% enclosed');
    expect(formatChamberSummary(rawBad)).toBe('Sky 0% · Lamp 0%');

    const negBearing = {
      ...rawBad,
      shaftKind: 'sinkhole' as const,
      shaftBearingDeg: -45,
      nearestShaftDistM: 250,
    };
    expect(formatShaftDistance(negBearing)).toBe('Sinkhole Shaft 250 m NW');
  });
});
