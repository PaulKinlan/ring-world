import { describe, expect, it } from 'vitest';
import { CAVES_HUD_CSS } from './panel.ts';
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

  it('rejects array payloads and guards NaN/Infinity/-0 across cave formatters', () => {
    expect(normalizeCavesHudDetail([])).toBeNull();
    const zeroNeg = normalizeCavesHudDetail({ active: true, depthBelowM: -0, shaftBearingDeg: -0 });
    expect(zeroNeg).not.toBeNull();
    if (!zeroNeg) return;
    expect(Object.is(zeroNeg.depthBelowM, 0)).toBe(true);
    expect(Object.is(zeroNeg.shaftBearingDeg, 0)).toBe(true);

    const poisoned = {
      active: true,
      visible: true,
      depthBelowM: Number.NaN,
      enclosure: Number.POSITIVE_INFINITY,
      flooded: false,
      waterDepthM: Number.NaN,
      shaftKind: 'constructor' as unknown as 'none',
      nearestShaftDistM: Number.NaN,
      shaftBearingDeg: Number.NaN,
      skylightLux: Number.NaN,
      headlampOn: true,
      headlampCharge: Number.NaN,
    };
    expect(deriveCaveHazard(poisoned)).toBe('safe');
    expect(formatCaveDepthReadout(poisoned)).toBe('Surface · 0 m');
    expect(formatShaftDistance(poisoned)).not.toContain('NaN');
    expect(formatChamberSummary(poisoned)).not.toContain('NaN');
    expect(
      formatShaftDistance({
        ...zeroNeg,
        shaftKind: 'starwell',
        nearestShaftDistM: 999.6,
        shaftBearingDeg: 0,
      }),
    ).toBe('Starwell Opening 1.0 km N');

    const protoPayload = Object.create({
      active: true,
      depthBelowM: 80,
      enclosure: 0.9,
      flooded: true,
      shaftKind: 'sinkhole',
      nearestShaftDistM: 120,
      headlampOn: true,
    });
    const normProto = normalizeCavesHudDetail(protoPayload);
    expect(normProto?.active).toBe(false);
    expect(normProto?.flooded).toBe(false);
    expect(deriveCaveHazard(protoPayload)).toBe('safe');
    expect(formatCaveDepthReadout(protoPayload)).toBe('Surface · 0 m');
    expect(formatShaftDistance(protoPayload)).toBe('Sealed Rock · 0% enclosed');
    expect(formatChamberSummary(protoPayload)).toBe('Sky 50% · Lamp Off');
  });

  it('includes zero-!important Clean View, #3053/#3088 HUD-yield, and complete forced-colors hover/disabled CSS rules', () => {
    expect(CAVES_HUD_CSS).not.toContain('!important');
    expect(CAVES_HUD_CSS).toContain(':focus-visible');
    expect(CAVES_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(CAVES_HUD_CSS).toContain('html.aw-clean .aw-panel.aw-p-caves-hud');
    expect(CAVES_HUD_CSS).toContain('body.aw-clean .aw-panel.aw-p-caves-hud');
    expect(CAVES_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-caves-hud');
    expect(CAVES_HUD_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-caves-hud');
    expect(CAVES_HUD_CSS).toContain('.aw-clean .aw-panel.aw-p-caves-hud');
    expect(CAVES_HUD_CSS).toContain('100dvw');
    expect(CAVES_HUD_CSS).toContain('calc(100dvh - 328px)');
    const fcBlock = CAVES_HUD_CSS.slice(CAVES_HUD_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('forced-color-adjust: none');
    expect(fcBlock).toContain('.aw-ui button.aw-ch-btn:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-ch-btn[aria-pressed="true"]:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-ch-btn:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
