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
    expect(isLightRelayRepaired(Number.NaN, 0)).toBe(false);
    expect(isLightRelayRepaired(0b1111, Number.NaN)).toBe(false);
    expect(nextUnrepairedRelayIndex(0b0011, 4)).toBe(2);
    expect(nextUnrepairedRelayIndex(0b1111, 4)).toBe(-1);
    expect(nextUnrepairedRelayIndex(0, Number.NaN)).toBe(0);
  });

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in gear payloads', () => {
    const arrNorm = normalizeGearHudDetail([]);
    expect(arrNorm.active).toBe(false);
    expect(arrNorm.activeLens).toBe('standard');
    expect(arrNorm.beacons).toEqual([]);

    const weird = normalizeGearHudDetail({
      active: true,
      activeLens: '__proto__',
      unlockedLensIds: ['constructor', 'toString'],
      equippedSuit: 'toString',
      unlockedSuitTiers: ['__proto__'],
      warmthProtection: -0,
      climbGripFactor: Number.NaN,
      surveyRangeFactor: Number.POSITIVE_INFINITY,
      repairedLightMask: Number.NaN,
      beacons: [[], { id: 'b1', label: 'Camp', radiusM: -0, deployedAtTimeS: Number.NaN }],
    });
    expect(weird.activeLens).toBe('standard');
    expect(weird.equippedSuit).toBe('none');
    expect(Object.is(weird.warmthProtection, 0)).toBe(true);
    expect(weird.climbGripFactor).toBe(1.0);
    expect(weird.surveyRangeFactor).toBe(1.0);
    expect(weird.repairedLightMask).toBe(0);
    expect(weird.beacons).toHaveLength(1);
    expect(weird.beacons[0]?.radiusM).toBe(1);
    expect(weird.beacons[0]?.deployedAtTimeS).toBe(0);
    expect(formatGearPillLabel(weird)).toBe('Gear · Jacket · 1/16');
  });
});
