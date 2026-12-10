import { describe, expect, it } from 'vitest';
import { WORLD_MARKINGS_CSS } from './panel.ts';
import {
  clampUiMarkingRadiusM,
  formatUiMarkingSummary,
  isValidUiMarkingPigmentId,
  isValidUiMarkingStampId,
  normalizeUiMarkingRollDeg,
  normalizeWorldMarkingsDetail,
  UI_MARKING_DEFAULT_RADIUS_M,
  UI_MARKING_MAX_RADIUS_M,
  UI_MARKING_MIN_RADIUS_M,
  UI_MARKING_PIGMENT_IDS,
  UI_MARKING_PIGMENTS,
  UI_MARKING_ROLL_PRESETS,
  UI_MARKING_STAMP_IDS,
  UI_MARKING_STAMPS,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
} from './types.ts';

describe('ui/panels/world-markings helpers', () => {
  it('exports stable DOM event names and closed 16-stamp / 6-pigment catalogs', () => {
    expect(WORLD_MARKINGS_EVENT).toBe('arcward:world-markings');
    expect(WORLD_MARKINGS_ACTION_EVENT).toBe('arcward:world-markings-action');

    expect(UI_MARKING_STAMPS).toHaveLength(16);
    expect(UI_MARKING_STAMP_IDS).toHaveLength(16);
    expect(UI_MARKING_STAMPS.map((s) => s.atlasIndex)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
    expect(UI_MARKING_STAMPS.filter((s) => s.group === 'explorer')).toHaveLength(8);
    expect(UI_MARKING_STAMPS.filter((s) => s.group === 'glyph')).toHaveLength(8);

    expect(UI_MARKING_PIGMENTS).toHaveLength(6);
    expect(UI_MARKING_PIGMENT_IDS).toHaveLength(6);
    expect(UI_MARKING_PIGMENTS.filter((p) => p.emissive).map((p) => p.id)).toEqual(['spore-ink']);
    expect(UI_MARKING_ROLL_PRESETS).toEqual([-45, 0, 45]);
  });

  it('validates closed stamp and pigment enums and rejects free text or prototype keys', () => {
    for (const id of UI_MARKING_STAMP_IDS) {
      expect(isValidUiMarkingStampId(id)).toBe(true);
    }
    for (const id of UI_MARKING_PIGMENT_IDS) {
      expect(isValidUiMarkingPigmentId(id)).toBe(true);
    }

    for (const bad of [
      null,
      undefined,
      42,
      '',
      'toString',
      '__proto__',
      'constructor',
      'freehand',
      '<script>alert(1)</script>',
    ]) {
      expect(isValidUiMarkingStampId(bad)).toBe(false);
      expect(isValidUiMarkingPigmentId(bad)).toBe(false);
    }
  });

  it('clamps radii, normalizes rotation presets, and formats non-color-only summaries', () => {
    expect(clampUiMarkingRadiusM(0.01)).toBe(UI_MARKING_MIN_RADIUS_M);
    expect(clampUiMarkingRadiusM(9.9)).toBe(UI_MARKING_MAX_RADIUS_M);
    expect(clampUiMarkingRadiusM(Number.NaN)).toBe(UI_MARKING_DEFAULT_RADIUS_M);
    expect(clampUiMarkingRadiusM(Number.POSITIVE_INFINITY)).toBe(UI_MARKING_DEFAULT_RADIUS_M);
    expect(clampUiMarkingRadiusM(0.73)).toBe(0.75);

    expect(normalizeUiMarkingRollDeg(-45)).toBe(-45);
    expect(normalizeUiMarkingRollDeg(0)).toBe(0);
    expect(normalizeUiMarkingRollDeg(45)).toBe(45);
    expect(normalizeUiMarkingRollDeg(90)).toBe(0);
    expect(normalizeUiMarkingRollDeg(Number.NaN)).toBe(0);

    expect(formatUiMarkingSummary('glyph-star', 'spore-ink', 0.8, 45)).toBe(
      'Star · Spore Ink (Cave glow) · 0.80 m · +45°',
    );
    expect(formatUiMarkingSummary('handprint', 'ochre', 0.55, -45)).toBe(
      'Handprint · Ochre (Matte earth) · 0.55 m · -45°',
    );
  });

  it('normalizes untrusted world-markings details against arrays, -0, and non-finite metrics', () => {
    expect(Object.is(normalizeUiMarkingRollDeg(-0), 0)).toBe(true);
    expect(normalizeWorldMarkingsDetail(null)).toBeNull();
    expect(normalizeWorldMarkingsDetail([])).toBeNull();

    const clean = normalizeWorldMarkingsDetail({
      active: 1,
      toggleDialogNonce: Number.NaN,
      openDialogNonce: -0,
      counts: {
        ringCount: Number.NaN,
        maxRing: -0,
        cellCount: -0,
        maxCell: Number.POSITIVE_INFINITY,
        nearbyCount: -4,
      },
      canEraseNearest: 'yes',
      nearestLabel: 42,
      statusMessage: { kind: '__proto__', text: 'Placed', nonce: Number.NaN },
    });

    expect(clean?.active).toBe(true);
    expect(clean?.toggleDialogNonce).toBeUndefined();
    expect(Object.is(clean?.openDialogNonce, 0)).toBe(true);
    expect(clean?.counts).toEqual({
      ringCount: 0,
      maxRing: 1,
      cellCount: 0,
      maxCell: 32,
      nearbyCount: 0,
    });
    expect(clean?.canEraseNearest).toBeUndefined();
    expect(clean?.nearestLabel).toBeUndefined();
    expect(clean?.statusMessage).toEqual({ kind: 'info', text: 'Placed', nonce: undefined });
  });

  it('ships Clean View, #3053/#3088 HUD-yield & complete forced-colors hover/pressed/disabled CSS', () => {
    expect(WORLD_MARKINGS_CSS).not.toContain('!important');
    expect(WORLD_MARKINGS_CSS).toContain('body.aw-clean .aw-panel.aw-p-world-markings');
    expect(WORLD_MARKINGS_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-markings-dialog',
    );
    const fcBlock = WORLD_MARKINGS_CSS.slice(
      WORLD_MARKINGS_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-markings-stamp-btn:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-markings-pigment-btn[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('.aw-ui button.aw-markings-btn-secondary:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
