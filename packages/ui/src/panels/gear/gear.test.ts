import { describe, expect, it } from 'vitest';
import {
  formatGearPillLabel,
  GEAR_ACTIONS,
  GEAR_FLAG,
  isLightRelayRepaired,
  MAX_DEPLOYED_BEACONS,
  nextUnrepairedRelayIndex,
  normalizeGearHudDetail,
  SUIT_GEAR_TIERS,
  SURVEY_LENS_IDS,
  UI_GEAR_LENSES,
  UI_GEAR_SUITS,
} from './types.ts';

describe('ui-gear types & helpers', () => {
  it('matches sim-gear contract constants and catalog metadata', () => {
    expect(GEAR_FLAG).toBe('survival');
    expect(GEAR_ACTIONS).toEqual([
      'unlock-lens',
      'select-lens',
      'unlock-suit',
      'equip-suit',
      'deploy-beacon',
      'activate-beacon',
      'repair-station',
      'repair-light-relay',
    ]);
    expect(UI_GEAR_LENSES.map((l) => l.id)).toEqual([...SURVEY_LENS_IDS]);
    expect(UI_GEAR_SUITS.map((s) => s.tier)).toEqual([...SUIT_GEAR_TIERS]);
  });

  it('normalizes malformed HUD snapshots, enforces beacon caps, and validates active selection', () => {
    const beacons = Array.from({ length: 20 }, (_, i) => ({
      id: `beacon-${i}`,
      label: `Ridge ${i}`,
      ringKey: 'R1',
      radiusM: 28,
      deployedAtTimeS: i * 10,
    }));

    const detail = normalizeGearHudDetail({
      active: true,
      visible: true,
      activeLens: 'long-range',
      unlockedLensIds: [], // missing standard & long-range -> clamps back to standard
      equippedSuit: 'pressurized-rim-suit',
      unlockedSuitTiers: ['pressurized-rim-suit'],
      climbGripFactor: 99,
      warmthProtection: 0.65,
      activeBeaconId: 'beacon-19', // truncated past 16 -> becomes null
      beacons,
      repairedTransitCount: 2,
      repairedLightMask: 0b0101,
      repairedLightCount: 2,
    });

    expect(detail.active).toBe(true);
    expect(detail.visible).toBe(true);
    expect(detail.unlockedLensIds).toEqual(['standard']);
    expect(detail.activeLens).toBe('standard');
    expect(detail.unlockedSuitTiers).toEqual(['none', 'pressurized-rim-suit']);
    expect(detail.equippedSuit).toBe('pressurized-rim-suit');
    expect(detail.pressurized).toBe(true);
    expect(detail.climbGripFactor).toBe(4.0);
    expect(detail.beacons).toHaveLength(MAX_DEPLOYED_BEACONS);
    expect(detail.activeBeaconId).toBeNull();
    expect(formatGearPillLabel(detail)).toBe('Gear · Rim Suit · 16/16');
  });

  it('inspects light relay repair bitmasks accurately', () => {
    expect(isLightRelayRepaired(0b1010, 0)).toBe(false);
    expect(isLightRelayRepaired(0b1010, 1)).toBe(true);
    expect(isLightRelayRepaired(0b1010, 3)).toBe(true);
    expect(nextUnrepairedRelayIndex(0b0011, 4)).toBe(2);
    expect(nextUnrepairedRelayIndex(0b1111, 4)).toBe(-1);
  });

  it('guards array payloads, non-finite relay mask/maxSlots, and nullish formatGearPillLabel inputs', () => {
    const fromArr = normalizeGearHudDetail([{ active: true }]);
    expect(fromArr.active).toBe(false);
    expect(fromArr.beacons).toEqual([]);

    const withArrayBeacon = normalizeGearHudDetail({
      active: true,
      beacons: [[], { id: 'b-1', pos: [1, 2, 3] }],
    });
    expect(withArrayBeacon.beacons).toHaveLength(1);
    expect(withArrayBeacon.beacons[0]?.pos).toBeUndefined();

    expect(isLightRelayRepaired(Number.NaN, 0)).toBe(false);
    expect(nextUnrepairedRelayIndex(0, Number.NaN)).toBe(0);
    expect(nextUnrepairedRelayIndex(Number.NaN, 4)).toBe(0);

    const nullDetail = null as unknown as ReturnType<typeof normalizeGearHudDetail>;
    expect(formatGearPillLabel(nullDetail)).toBe('Gear');
    expect(formatGearPillLabel({ ...fromArr, beacons: null as unknown as [] })).toBe(
      'Gear · Jacket',
    );
  });
});
