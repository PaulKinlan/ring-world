import { describe, expect, it } from 'vitest';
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
    expect(formatChordDistance(54_250)).toBe('54.3 km');
    expect(formatChordDistance(1_240_000)).toBe('1,240 km');
    expect(formatChordAltitude(18_000)).toBe('18.0 km');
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
});
