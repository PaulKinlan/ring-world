import { encodeSector, parseAddress } from '@arcward/address';
import { CIRC_QUANTUM_M, TILE_BASE_M, type WorldAddress } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  buildSurveyPointUrl,
  computeLocalSectorPinDelta,
  computePinDelta,
  estimateLocalSectorPinPos,
  formatElevationPitch,
  formatRingBearing,
  formatScaleHint,
  formatSurveyOrientation,
  lookToRadians,
  MAX_SURVEY_PINS,
  MAX_SURVEY_PINS_LIMIT,
  pushSurveyPin,
  type SurveyPin,
} from './theodolite.ts';

const DEG = Math.PI / 180;

describe('survey-readout Pocket Theodolite helpers (#211)', () => {
  it('formats ring-relative bearing across wrapped 8-point spinward/rimward sectors', () => {
    expect(formatRingBearing(0)).toBe('000° Spinward');
    expect(formatRingBearing(45 * DEG)).toBe('045° Spinward · +Rim');
    expect(formatRingBearing(90 * DEG)).toBe('090° Rimward (+u)');
    expect(formatRingBearing(180 * DEG)).toBe('180° Anti-spinward');
    expect(formatRingBearing(-90 * DEG)).toBe('270° Rimward (-u)');
    expect(formatRingBearing(359.8 * DEG)).toBe('000° Spinward');
    expect(formatRingBearing(Number.NaN)).toBeNull();
  });

  it('formats elevation pitch with level, down, up, and up-arch suffixes', () => {
    expect(formatElevationPitch(0, 'ground')).toBe('0° level');
    expect(formatElevationPitch(-0.001, 'arch')).toBe('0° level');
    expect(formatElevationPitch(42 * DEG, 'arch')).toBe('+42° up-arch');
    expect(formatElevationPitch(18 * DEG, 'ground')).toBe('+18° up');
    expect(formatElevationPitch(-14.4 * DEG, 'ground')).toBe('-14° down');
    expect(formatElevationPitch(120 * DEG, 'sky')).toBe('+90° up');
    expect(formatElevationPitch(Number.POSITIVE_INFINITY)).toBeNull();
    expect(formatSurveyOrientation(0, 42 * DEG, 'arch')).toBe('000° Spinward · +42° up-arch');
  });

  it('formats human-intuitive scale comparison hints across walking, air, tube, Earth and 1c tiers', () => {
    expect(formatScaleHint(undefined)).toBeNull();
    expect(formatScaleHint(-10)).toBeNull();
    expect(formatScaleHint(999)).toBeNull();
    expect(formatScaleHint(5_000)).toBe('~60 min on foot');
    expect(formatScaleHint(15_000)).toBe('~3 h on foot');
    expect(formatScaleHint(1_000_000)).toBe('~60 min by air');
    expect(formatScaleHint(3_000_000)).toBe('~5 min by tube');
    expect(formatScaleHint(24_600_000)).toBe('~1.9× Earth diameter · ~41 min by tube');
    expect(formatScaleHint(153_000_000_000)).toBe('~8.51 min at 1c');
  });

  it('builds round-trippable point links with exact <x>,<y> in the same sector and sector links elsewhere', () => {
    const sectorA = encodeSector(12, -3);
    const sectorB = encodeSector(42, 1);
    const C = CIRC_QUANTUM_M * 4;
    const R = C / (Math.PI * 2);
    const base: WorldAddress = {
      ring: 'amber-hollow',
      sector: sectorA,
      x: 1.25,
      y: -0.5,
      t: 0.4,
      look: [120, -15],
      alt: 80,
      overrides: { oceanFraction: 0.35 },
      flags: ['render-hifi'],
    };

    const sameUrl = buildSurveyPointUrl(
      'https://arcward.app',
      base,
      { kind: 'ground', sector: sectorA, distanceM: 500 },
      { ts0: 10, s: 0, u: 100, h: 12 },
      { ts0: 16, s: 16, u: -150, h: 80 }, // ds = 400 m (+0.4 km), du = -250 m (-0.25 km)
      R,
      C,
    );
    expect(sameUrl).not.toBeNull();
    const parsedSame = parseAddress(sameUrl ?? '');
    expect(parsedSame).toEqual({
      ring: 'amber-hollow',
      sector: sectorA,
      x: 1.65,
      y: -0.75,
      t: 0.4,
      overrides: { oceanFraction: 0.35 },
      flags: ['render-hifi'],
    });

    const otherUrl = buildSurveyPointUrl(
      'https://arcward.app',
      base,
      { kind: 'arch', sector: sectorB, distanceM: 200_000 },
      { ts0: 10, s: 0, u: 100, h: 12 },
      { ts0: 500, s: 0, u: 0, h: 0 },
      R,
      C,
    );
    expect(otherUrl).not.toBeNull();
    expect(parseAddress(otherUrl ?? '')).toEqual({
      ring: 'amber-hollow',
      sector: sectorB,
      t: 0.4,
      overrides: { oceanFraction: 0.35 },
      flags: ['render-hifi'],
    });

    // Sky hits and unparseable sector strings yield null.
    expect(
      buildSurveyPointUrl('https://arcward.app', base, { kind: 'sky' }, null, null, R, C),
    ).toBeNull();
    expect(
      buildSurveyPointUrl(
        'https://arcward.app',
        base,
        { kind: 'ground', sector: 'not-a-valid-sector-xyz' },
        null,
        null,
        R,
        C,
      ),
    ).toBeNull();
  });

  it('caps pin history at MAX_SURVEY_PINS newest-first and computes wrapped span and height delta', () => {
    const makePin = (label: string, h: number): SurveyPin => ({
      survey: { kind: 'ground', sector: label },
      label,
      distance: '100 m',
      pos: { ts0: 0, s: 0, u: 0, h },
    });
    let list: SurveyPin[] = [];
    for (const name of ['p1', 'p2', 'p3', 'p4']) {
      list = pushSurveyPin(list, makePin(name, 10));
    }
    expect(list).toHaveLength(MAX_SURVEY_PINS);
    expect(list.map((p) => p.label)).toEqual(['p4', 'p3', 'p2']);

    // Seam-wrapping across s = 0 on a quantised ring.
    const C = CIRC_QUANTUM_M * 4;
    const R = C / (Math.PI * 2);
    const totalTiles = C / TILE_BASE_M;
    const delta = computePinDelta(
      { ts0: totalTiles - 5, s: 20, u: 0, h: 100 }, // 300 m before seam
      { ts0: 0, s: 0, u: 400, h: 1_440 }, // 0 m on seam → ds = 300 m, du = 400 m → span = 500 m
      R,
      C,
    );
    expect(delta?.spanM).toBeCloseTo(500, 6);
    expect(delta?.deltaHM).toBeCloseTo(1_340, 6);
    expect(delta?.text).toBe('Span: 500 m · Δh: +1.34 km');

    const descent = computePinDelta(
      { ts0: 10, s: 0, u: 0, h: 520 },
      { ts0: 10, s: 0, u: 0, h: 100 },
      R,
      C,
    );
    expect(descent?.text).toBe('Span: 0 m · Δh: -420 m');

    const flat = computePinDelta(
      { ts0: 10, s: 0, u: 0, h: 100 },
      { ts0: 10, s: 0, u: 0, h: 100 + 1e-12 },
      R,
      C,
    );
    expect(flat?.text).toBe('Span: 0 m · Δh: 0 m');
  });

  it('falls back to address.look and sector-local projection when readViewSnapshot is absent', () => {
    const sector = encodeSector(5, 0);
    const C = CIRC_QUANTUM_M * 4;
    const R = C / (Math.PI * 2);
    const lookA = lookToRadians([0, 0]);
    const lookB = lookToRadians([90, 30]);
    expect(lookToRadians(undefined)).toBeNull();
    expect(lookA).toEqual({ yaw: 0, pitch: 0 });

    const addr: WorldAddress = {
      ring: 'amber-hollow',
      sector,
      x: 2,
      y: 1,
      overrides: {},
      flags: [],
    };
    const localA = estimateLocalSectorPinPos(
      addr,
      lookA?.yaw ?? null,
      lookA?.pitch ?? null,
      300,
      R,
      C,
    );
    const localB = estimateLocalSectorPinPos(
      addr,
      lookB?.yaw ?? null,
      lookB?.pitch ?? null,
      200,
      R,
      C,
    );
    expect(localA).not.toBeNull();
    expect(localB).not.toBeNull();
    if (!localA || !localB) throw new Error('expected local sector positions');

    const url = buildSurveyPointUrl(
      'https://arcward.app',
      addr,
      { kind: 'ground', sector, distanceM: 300 },
      null,
      null,
      R,
      C,
      localA,
    );
    expect(parseAddress(url ?? '')).toMatchObject({ ring: 'amber-hollow', sector, x: 2.3, y: 1 });

    // Same vantage point preserves exact Δh (200 * sin(30°) = +100 m).
    const sameVantage = computeLocalSectorPinDelta(localA, localB);
    expect(sameVantage?.deltaHM).toBeCloseTo(100, 6);
    expect(sameVantage?.text).toContain('Δh: +100 m');

    // Moving the viewer omits Δh rather than guessing unknown viewer elevation change.
    const movedAddr: WorldAddress = { ...addr, x: 2.5 };
    const localMoved = estimateLocalSectorPinPos(movedAddr, 0, 0, 100, R, C);
    if (!localMoved) throw new Error('expected moved local sector position');
    const movedDelta = computeLocalSectorPinDelta(localA, localMoved);
    expect(movedDelta?.deltaHM).toBeNull();
    expect(movedDelta?.text).toBe('Span: 300 m');

    // Non-finite or zero pin caps return empty safely (#717).
    const samplePin: SurveyPin = {
      survey: { kind: 'ground', sector, distanceM: 10 },
      label: 'Test',
      distance: '10 m',
      pos: null,
    };
    expect(pushSurveyPin([samplePin], samplePin, Number.NaN)).toEqual([]);
    expect(pushSurveyPin([samplePin], samplePin, 0)).toEqual([]);
  });

  it('preserves /w/ shared worlds, blocks unsafe origins, handles non-quantised/extreme ts0 wrap, and bounds pin caps', () => {
    const sector = encodeSector(7, -2);
    const C = CIRC_QUANTUM_M * 4;
    const R = C / (Math.PI * 2);
    const sharedAddr: WorldAddress = {
      ring: 'amber-hollow',
      shared: true,
      sector,
      x: 1,
      y: 2,
      overrides: {},
      flags: [],
    };

    const sharedUrl = buildSurveyPointUrl(
      'https://arcward.app',
      sharedAddr,
      { kind: 'ground', sector, distanceM: 200 },
      { ts0: 10, s: 0, u: 0, h: 5 },
      { ts0: 14, s: 0, u: 100, h: 15 },
      R,
      C,
    );
    expect(sharedUrl).toBe(`https://arcward.app/w/amber-hollow/${sector}/1.256,2.1`);
    expect(parseAddress(sharedUrl ?? '')).toMatchObject({ shared: true });

    // Reject javascript:/data:/file:/opaque/invalid origins without throwing.
    for (const badOrigin of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///tmp',
      'null',
      'not a url',
    ]) {
      expect(
        buildSurveyPointUrl(
          badOrigin,
          sharedAddr,
          { kind: 'ground', sector, distanceM: 100 },
          null,
          null,
          R,
          C,
        ),
      ).toBeNull();
    }

    // Non-quantised circumference & extreme ts0 = 1e305 never throw or return NaN.
    const nonQuantisedC = CIRC_QUANTUM_M * 4 + 123.45;
    const nqDelta = computePinDelta(
      { ts0: 10, s: 0, u: 0, h: 10 },
      { ts0: 10, s: 300, u: 400, h: 60 },
      nonQuantisedC / (Math.PI * 2),
      nonQuantisedC,
    );
    expect(nqDelta?.spanM).toBeCloseTo(500, 5);
    expect(nqDelta?.deltaHM).toBeCloseTo(50, 5);

    const extremeDelta = computePinDelta(
      { ts0: 1e305, s: 0, u: 0, h: 10 },
      { ts0: 1e305, s: 300, u: 400, h: 35 },
      R,
      C,
    );
    expect(extremeDelta?.spanM).toBeCloseTo(500, 5);
    expect(extremeDelta?.deltaHM).toBeCloseTo(25, 5);

    // Non-array history and huge max cap are safely bounded.
    const pin: SurveyPin = {
      survey: { kind: 'ground', sector },
      label: 'p',
      distance: '10 m',
      pos: null,
    };
    expect(pushSurveyPin(null as unknown as SurveyPin[], pin)).toEqual([pin]);
    const bigHistory = Array.from({ length: 100 }, () => pin);
    expect(pushSurveyPin(bigHistory, pin, 10_000)).toHaveLength(MAX_SURVEY_PINS_LIMIT);
    expect(lookToRadians('bad' as unknown as [number, number])).toBeNull();
  });
});
