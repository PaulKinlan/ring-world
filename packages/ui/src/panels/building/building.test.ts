import { describe, expect, it } from 'vitest';
import { BUILDING_CSS } from './panel.ts';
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
    expect(BUILDING_PART_KINDS).toHaveLength(20);
    expect(BUILDING_PART_KINDS.slice(0, 5)).toEqual([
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

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in building HUD snapshots', () => {
    expect(normalizeBuildingHudDetail([])).toBeNull();
    expect(normalizeBuildingYawDeg(Number.POSITIVE_INFINITY)).toBe(0);
    expect(Object.is(normalizeBuildingYawDeg(-0.1), 0)).toBe(true);
    expect(normalizeBuildingYawDeg(Number.NaN as number)).toBe(0);

    const weird = normalizeBuildingHudDetail({
      active: true,
      selectedPart: '__proto__',
      yawDeg: Number.NaN,
      count: -0,
      maxParts: Number.NEGATIVE_INFINITY,
      unlockedKinds: ['constructor', 'toString', 'stone-wall'],
      enclosedShelter: [],
    });
    expect(weird).not.toBeNull();
    expect(weird?.selectedPart).toBe('stone-wall');
    expect(Object.is(weird?.count, 0)).toBe(true);
    expect(weird?.maxParts).toBe(512);
    expect(weird?.yawDeg).toBe(0);
    expect(weird?.unlockedKinds).toEqual(['stone-wall']);
    expect(weird?.enclosedShelter).toEqual({
      sheltered: false,
      wallCount: 0,
      roofCount: 0,
      radiusM: 0,
    });

    const zeroMax = normalizeBuildingHudDetail({ active: true, maxParts: -0 });
    expect(zeroMax?.maxParts).toBe(1);

    const protoPayload = Object.create({
      active: true,
      selectedPart: 'alloy-strut',
      validPlacement: true,
      enclosedShelter: { sheltered: true, wallCount: 4, roofCount: 2, radiusM: 5 },
      statusMessage: 'inherited',
    });
    const normProto = normalizeBuildingHudDetail(protoPayload);
    expect(normProto?.active).toBe(false);
    expect(normProto?.selectedPart).toBe('stone-wall');
    expect(normProto?.validPlacement).toBe(false);
    expect(normProto?.enclosedShelter.sheltered).toBe(false);
    expect(normProto?.statusMessage).toBeUndefined();

    const ctrlText = normalizeBuildingHudDetail({
      active: true,
      placementReason: `${String.fromCharCode(0x07)}Snap${String.fromCharCode(0x7f, 0x85)}OK\n`,
      statusMessage: `${String.fromCharCode(0x00)}Placed\r\n`,
    });
    expect(ctrlText?.placementReason).toBe('SnapOK');
    expect(ctrlText?.statusMessage).toBe('Placed');
  });

  it('includes zero-!important Clean View, #3053/#3088 HUD-yield, and complete forced-colors hover/disabled CSS rules', () => {
    expect(BUILDING_CSS).not.toContain('!important');
    expect(BUILDING_CSS).toContain(':focus-visible');
    expect(BUILDING_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(BUILDING_CSS).toContain('html.aw-clean .aw-panel.aw-p-building');
    expect(BUILDING_CSS).toContain('body.aw-clean .aw-panel.aw-p-building');
    expect(BUILDING_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-building');
    expect(BUILDING_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-building');
    expect(BUILDING_CSS).toContain('.aw-clean .aw-panel.aw-p-building');
    expect(BUILDING_CSS).toContain('100dvw');
    expect(BUILDING_CSS).toContain('calc(100dvh - 328px)');
    const fcBlock = BUILDING_CSS.slice(BUILDING_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('.aw-ui button.aw-bld-part:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-bld-place:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-bld-part[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('.aw-ui button.aw-bld-part:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-bld-shelter[data-sheltered="true"]');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
