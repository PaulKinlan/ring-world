import { describe, expect, it } from 'vitest';
import { CHORD_ARC_CSS } from './panel.ts';
import {
  buildChordArcSvgPath,
  CHORD_DRIVE_ACTION_EVENT,
  CHORD_DRIVE_EVENT,
  CHORD_DRIVE_READY_EVENT,
  formatChordAltitude,
  formatChordBearing,
  formatChordDistance,
  formatChordEta,
  formatChordReadinessLine,
  isWeightlessChord,
  MAX_CHORD_PREVIEW_POINTS,
  normalizeChordDriveDetail,
} from './types.ts';

describe('ui/panels/chord-arc types (#331)', () => {
  it('defines distinct event names and normalizes untrusted snapshot payloads safely', () => {
    expect(
      new Set([CHORD_DRIVE_EVENT, CHORD_DRIVE_READY_EVENT, CHORD_DRIVE_ACTION_EVENT]).size,
    ).toBe(3);
    expect(normalizeChordDriveDetail(null)).toBeNull();
    expect(normalizeChordDriveDetail('bad')).toBeNull();

    const norm = normalizeChordDriveDetail({
      active: true,
      phase: 'invalid-phase',
      altitudeM: Number.NaN,
      airSlabTopM: Number.POSITIVE_INFINITY,
      bearingDeg: -90,
      distanceM: -50,
      effectiveG: -2,
      progress: 4.5,
      targetSector: 'basne-gen',
      previewPoints: Array.from({ length: 48 }, (_, i) => ({
        x: i / 47,
        y: Math.sin((i / 47) * Math.PI),
      })),
    });
    expect(norm).not.toBeNull();
    expect(norm?.phase).toBe('locked');
    expect(norm?.altitudeM).toBe(0);
    expect(norm?.airSlabTopM).toBe(30_000);
    expect(norm?.bearingDeg).toBe(270);
    expect(norm?.distanceM).toBe(0);
    expect(norm?.effectiveG).toBe(0);
    expect(norm?.progress).toBe(1);
    expect(norm?.targetSector).toBe('basne-gen');
    expect(norm?.previewPoints).toHaveLength(MAX_CHORD_PREVIEW_POINTS);

    // Rejects arbitrary/unsafe free-text sector labels.
    const unsafe = normalizeChordDriveDetail({
      active: true,
      phase: 'armed',
      targetSector: '<script>alert(1)</script>',
    });
    expect(unsafe?.targetSector).toBeUndefined();
  });

  it('formats distances, altitudes, bearings, ETAs, readiness lines, weightless threshold, and SVG arc paths', () => {
    expect(formatChordDistance(640)).toBe('640 m');
    expect(formatChordDistance(999.6)).toBe('1.0 km');
    expect(formatChordDistance(99_999.9)).toBe('100 km');
    expect(formatChordDistance(54_250)).toBe('54.3 km');
    expect(formatChordDistance(1_240_000)).toBe('1,240 km');
    expect(formatChordAltitude(18_000)).toBe('18.0 km');
    expect(formatChordAltitude(99_999.9)).toBe('100 km');
    expect(formatChordAltitude(420_000)).toBe('420 km');
    expect(formatChordEta(48)).toBe('48 s');
    expect(formatChordEta(84)).toBe('1m 24s');
    expect(formatChordBearing(45)).toBe('045° NE');
    expect(formatChordBearing(270)).toBe('270° W');

    expect(isWeightlessChord(0)).toBe(true);
    expect(isWeightlessChord(0.04)).toBe(true);
    expect(isWeightlessChord(0.5)).toBe(false);
    expect(isWeightlessChord(undefined)).toBe(false);

    expect(
      formatChordReadinessLine({
        active: true,
        phase: 'locked',
        aboveAirSlab: false,
        altitudeM: 12_000,
        airSlabTopM: 30_000,
      }),
    ).toBe('Climb above air slab: 18.0 km');

    expect(
      formatChordReadinessLine({
        active: true,
        phase: 'coast',
        aboveAirSlab: true,
        altitudeM: 220_000,
        airSlabTopM: 30_000,
        etaS: 65,
      }),
    ).toBe('Ballistic coast · ETA 1m 05s');

    const path = buildChordArcSvgPath([
      { x: 0, y: 0 },
      { x: 0.5, y: 1 },
      { x: 1, y: 0 },
    ]);
    expect(path).toBe('M4.0,28.0 L60.0,4.0 L116.0,28.0');
    expect(buildChordArcSvgPath([{ x: 0, y: 0 }])).toBe('');
  });

  it('rejects arrays and prototype-polluted payloads, folds -0, and never renders NaN (batch 3 guards)', () => {
    expect(normalizeChordDriveDetail([])).toBeNull();
    expect(normalizeChordDriveDetail([{ active: true }])).toBeNull();

    // Inherited keys must not activate or configure the panel.
    const polluted = Object.create({
      active: true,
      phase: 'coast',
      etaS: 99,
      targetSector: 'evil',
    }) as Record<string, unknown>;
    const fromProto = normalizeChordDriveDetail(polluted);
    expect(fromProto?.active).toBe(false);
    expect(fromProto?.phase).toBe('locked');
    expect(fromProto?.etaS).toBeUndefined();
    expect(fromProto?.targetSector).toBeUndefined();

    const negZero = normalizeChordDriveDetail({
      active: true,
      phase: 'climb',
      altitudeM: -0,
      bearingDeg: -0,
      distanceM: -0,
      apexAltM: -5,
      etaS: -0,
      effectiveG: -0,
      peakMach: Number.NEGATIVE_INFINITY,
      progress: -0,
      previewPoints: [[0.2, 0.4], { x: -0, y: -0 }, { x: 1, y: 1 }, { x: Number.NaN, y: 0 }],
    });
    for (const key of [
      'altitudeM',
      'bearingDeg',
      'distanceM',
      'apexAltM',
      'etaS',
      'effectiveG',
      'progress',
    ] as const) {
      expect(Object.is(negZero?.[key], -0), key).toBe(false);
    }
    expect(negZero?.peakMach).toBeUndefined();
    expect(negZero?.previewPoints).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ]);
    expect(Object.is(negZero?.previewPoints?.[0]?.x, -0)).toBe(false);

    // Valid finite input is unchanged by the guards.
    const valid = normalizeChordDriveDetail({
      active: true,
      phase: 'armed',
      altitudeM: 42_000,
      bearingDeg: 405,
      distanceM: 54_250,
      apexAltM: 120_000,
      etaS: 84,
      effectiveG: 0.03,
      progress: 0.25,
    });
    expect(valid).toMatchObject({
      active: true,
      visible: true,
      phase: 'armed',
      altitudeM: 42_000,
      aboveAirSlab: true,
      bearingDeg: 45,
      distanceM: 54_250,
      apexAltM: 120_000,
      etaS: 84,
      effectiveG: 0.03,
      progress: 0.25,
    });
    // Normalizing twice is a no-op, so applySnapshot can safely re-normalize.
    expect(normalizeChordDriveDetail(valid)).toEqual(valid);
  });

  it('guards direct formatters and the SVG path builder against null, non-numbers, and NaN points', () => {
    expect(formatChordDistance(null as unknown as number)).toBe('0 m');
    expect(formatChordAltitude('12' as unknown as number)).toBe('0.0 km');
    expect(formatChordEta(undefined as unknown as number)).toBe('0 s');
    expect(formatChordBearing(null as unknown as number)).toBe('—');
    expect(formatChordBearing(-0.2)).toBe('000° N');
    expect(formatChordReadinessLine(null as never)).toBe('Chord drive offline');
    expect(formatChordReadinessLine([] as never)).toBe('Chord drive offline');
    expect(
      formatChordReadinessLine(
        Object.create({
          phase: 'armed',
          aboveAirSlab: true,
          targetSector: 'proto-sector',
        }) as never,
      ),
    ).toBe('Climb above air slab: 30.0 km');

    expect(buildChordArcSvgPath(null as never)).toBe('');
    expect(buildChordArcSvgPath('xy' as never)).toBe('');
    expect(
      buildChordArcSvgPath([Object.create({ x: 0, y: 0 }), Object.create({ x: 1, y: 1 })] as never),
    ).toBe('');
    const cappedPath = buildChordArcSvgPath(
      Array.from({ length: MAX_CHORD_PREVIEW_POINTS + 20 }, (_, i) => ({
        x: i / (MAX_CHORD_PREVIEW_POINTS + 19),
        y: 0.5,
      })),
    );
    expect(cappedPath.split(' ')).toHaveLength(MAX_CHORD_PREVIEW_POINTS);
    const path = buildChordArcSvgPath([
      null as never,
      { x: Number.NaN, y: 0 },
      { x: 0, y: 0 },
      { x: 1, y: Number.POSITIVE_INFINITY },
      { x: 1, y: 0 },
    ]);
    expect(path).toBe('M4.0,28.0 L116.0,28.0');
    expect(path).not.toContain('NaN');
    expect(buildChordArcSvgPath([{ x: 0, y: 0 }, null as never])).toBe('');
  });

  it('includes zero-!important Clean View, #3053/#3088 HUD-yield, and complete forced-colors hover/disabled CSS rules', () => {
    expect(CHORD_ARC_CSS).not.toContain('!important');
    expect(CHORD_ARC_CSS).toContain(':focus-visible');
    expect(CHORD_ARC_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(CHORD_ARC_CSS).toContain('html.aw-clean .aw-panel.aw-p-chord-arc');
    expect(CHORD_ARC_CSS).toContain('body.aw-clean .aw-panel.aw-p-chord-arc');
    expect(CHORD_ARC_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-chord-arc');
    expect(CHORD_ARC_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-chord-arc');
    expect(CHORD_ARC_CSS).toContain('.aw-clean .aw-panel.aw-p-chord-arc');
    expect(CHORD_ARC_CSS).toContain('100dvw');
    expect(CHORD_ARC_CSS).toContain('calc(100dvh - 328px)');
    const fcBlock = CHORD_ARC_CSS.slice(CHORD_ARC_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('forced-color-adjust: none');
    expect(fcBlock).toContain('.aw-p-chord-arc button.aw-ca-btn:hover');
    expect(fcBlock).toContain('.aw-p-chord-arc button.aw-ca-btn:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
