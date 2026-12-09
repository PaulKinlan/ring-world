import { describe, expect, it } from 'vitest';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_FLAG,
  BUILDING_HUD_EVENT,
  BUILDING_PART_KINDS,
  BUILDING_READY_EVENT,
  normalizeBuildingHudDetail,
  normalizeBuildingYawDeg,
} from './types.ts';

describe('ui/panels/building pure helpers', () => {
  it('exposes sim-building aligned part kinds and normalizes 90-deg snap yaw', () => {
    expect(BUILDING_FLAG).toBe('building');
    expect(BUILDING_HUD_EVENT).toBe('arcward:building');
    expect(BUILDING_READY_EVENT).toBe('arcward:building-ready');
    expect(BUILDING_ACTION_EVENT).toBe('arcward:building-action');
    expect(BUILDING_PART_KINDS).toEqual([
      'timber-beam',
      'stone-wall',
      'roof-slate',
      'alloy-strut',
      'shelter-beacon',
    ]);

    expect(normalizeBuildingYawDeg(0)).toBe(0);
    expect(normalizeBuildingYawDeg(450)).toBe(90);
    expect(normalizeBuildingYawDeg(-90)).toBe(270);
    expect(normalizeBuildingYawDeg(Number.NaN)).toBe(0);
  });

  it('normalizes untrusted building HUD snapshots safely', () => {
    expect(normalizeBuildingHudDetail(null)).toBeNull();
    const clean = normalizeBuildingHudDetail({
      active: true,
      selectedPart: 'stone-wall',
      yawDeg: 180,
      snapEnabled: true,
      count: 14,
      maxParts: 512,
      validPlacement: true,
      placementReason: 'Anchored to foundation slab',
      enclosedShelter: {
        sheltered: true,
        wallCount: 4,
        roofCount: 1,
        radiusM: 4.5,
      },
    });
    expect(clean).not.toBeNull();
    expect(clean?.selectedPart).toBe('stone-wall');
    expect(clean?.enclosedShelter.sheltered).toBe(true);
    expect(clean?.enclosedShelter.wallCount).toBe(4);
    expect(clean?.count).toBe(14);
  });

  it('rejects array payloads, trims blank placementReason, dedupes unlockedKinds, and guards -0 yaw', () => {
    expect(normalizeBuildingHudDetail([])).toBeNull();
    expect(Object.is(normalizeBuildingYawDeg(-0), 0)).toBe(true);
    expect(normalizeBuildingYawDeg('90' as unknown as number)).toBe(0);

    const clean = normalizeBuildingHudDetail({
      active: true,
      placementReason: '   ',
      enclosedShelter: [{ sheltered: true }],
      unlockedKinds: ['timber-beam', 'stone-wall', 'timber-beam', 'bogus'],
    });
    expect(clean).not.toBeNull();
    expect(clean?.placementReason).toBe('Ready on snap grid');
    expect(clean?.enclosedShelter).toEqual({
      sheltered: false,
      wallCount: 0,
      roofCount: 0,
      radiusM: 0,
    });
    expect(clean?.unlockedKinds).toEqual(['timber-beam', 'stone-wall']);
  });
});
