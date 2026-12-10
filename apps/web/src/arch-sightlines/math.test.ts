import { fromAbsS, type RingPos } from '@arcward/core';
import {
  createLightSample,
  dayLengthS,
  duskDurationS,
  lightAt,
  timeForDayFraction,
} from '@arcward/light';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  AU_M,
  archLocalVector,
  collectShadowEdgesOnArch,
  computeShadowEclipseStatus,
  createArchGazeHit,
  createArchLocalVec,
  createArchShadowEdge,
  createProjectedPoint,
  createShadowEclipseStatus,
  describeArchLight,
  formatAngularSpeed,
  formatArchAngle,
  formatChordDistance,
  formatCountdown,
  intersectArchCenterRay,
  isBenchShotSearch,
  projectDirection,
  resolveLabelOffsetY,
  ringFractionOfPos,
  shouldIgnoreToggleEvent,
  wrapSignedAngle,
} from './math.ts';

const DEG = Math.PI / 180;

describe('arch-sightlines pure geometry and eclipse math (#297)', () => {
  it('matches analytic arch elevation (phi/2) and chord distance (2R sin(phi/2)) across all 5 ring classes', () => {
    const vec = createArchLocalVec();
    for (const key of ['great', 'orbital', 'small', 'tuned', 'bishop'] as const) {
      const { spec } = ringSpecFromName(`sight-${key}`, presets[key]);
      for (const phiDeg of [-135, -90, -45, 45, 90, 135, 180]) {
        const phi = phiDeg * DEG;
        archLocalVector(phi, 0, 0, 0, spec.radiusM, vec);
        const expectedDist = 2 * spec.radiusM * Math.abs(Math.sin(0.5 * phi));
        expect(vec.distanceM).toBeCloseTo(expectedDist, -1);
        expect(vec.dy).toBe(0);
        const elev = Math.atan2(vec.dz, Math.abs(vec.dx));
        expect(elev).toBeCloseTo(0.5 * Math.abs(phi), 12);
      }
    }
  });

  it('projects +90 deg spinward arch point dead-centre when looking yaw=0, pitch=+45 deg', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.tuned);
    const vec = createArchLocalVec();
    const pt = createProjectedPoint();
    archLocalVector(Math.PI * 0.5, 0, 0, 0, spec.radiusM, vec);
    projectDirection(vec.dx, vec.dy, vec.dz, 0, Math.PI * 0.25, 1.0, 1280, 720, pt);
    expect(pt.visible).toBe(true);
    expect(pt.x).toBeCloseTo(640, 6);
    expect(pt.y).toBeCloseTo(360, 6);

    // Looking strictly away (-90 deg antispin) must report invisible (behind camera).
    archLocalVector(-Math.PI * 0.5, 0, 0, 0, spec.radiusM, vec);
    projectDirection(vec.dx, vec.dy, vec.dz, 0, Math.PI * 0.25, 1.0, 1280, 720, pt);
    expect(pt.visible).toBe(false);
  });

  it('intersects centre gaze ray cleanly with the inner arch and rejects horizon / off-rim gaze', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.tuned);
    const pos: RingPos = fromAbsS(0.25 * spec.circumferenceM, spec.circumferenceM, 0, 2);
    const hit = createArchGazeHit();

    // Pitch +45 deg along +s hits +90 deg spinward (sNorm = 0.50), distance ~= sqrt(2) * R.
    intersectArchCenterRay(spec, pos, 0, 45 * DEG, 0, hit);
    expect(hit.hit).toBe(true);
    expect(hit.phiRad).toBeCloseTo(Math.PI * 0.5, 4);
    expect(hit.sNorm).toBeCloseTo(0.5, 4);
    expect(hit.distanceM).toBeCloseTo(Math.SQRT2 * spec.radiusM, -2);
    expect(Math.abs(hit.uNorm)).toBeLessThan(1e-6);

    // Pitch nearly straight up hits the Antipode (180 deg, chord ~= 2R * sin(89.5 deg)).
    intersectArchCenterRay(spec, pos, 0, 89.5 * DEG, 0, hit);
    expect(hit.hit).toBe(true);
    expect(Math.abs(hit.phiRad)).toBeGreaterThan(178 * DEG);
    expect(hit.distanceM).toBeCloseTo(2 * spec.radiusM * Math.sin(89.5 * DEG) - pos.h, -1);

    // Level gaze along the horizon is rejected as local ground, not distant arch.
    intersectArchCenterRay(spec, pos, 0, 0, 0, hit);
    expect(hit.hit).toBe(false);

    // Looking sideways past the narrow Tuned rim wall misses the inner habitable band.
    intersectArchCenterRay(spec, pos, 85 * DEG, 35 * DEG, 0, hit);
    expect(hit.hit).toBe(false);
  });

  it('matches @arcward/light shadow-square dusk/dawn transition times and omits non-squares rings', () => {
    const status = createShadowEclipseStatus();
    const edges = Array.from({ length: 4 }, () => createArchShadowEdge());

    const squareRings = [
      ringSpecFromName('eclipse-great', presets.great).spec,
      ringSpecFromName('solstice-arch', presets.great).spec,
    ];
    for (const spec of squareRings) {
      expect(spec.light.kind).toBe('squares');
      const dayS = dayLengthS(spec);
      const duskS = duskDurationS(spec);
      const camSNorm = 0.37;
      const absS = camSNorm * spec.circumferenceM;

      // Local noon: sunlit, positive countdown to dusk first contact.
      const noonTime = timeForDayFraction(spec, absS, 0.5);
      const noonRes = computeShadowEclipseStatus(spec, camSNorm, noonTime, status);
      expect(noonRes).not.toBeNull();
      expect(status.inEclipse).toBe(false);
      expect(status.phase).toBe('Sunlit');
      expect(status.secondsToTransition).toBeGreaterThan(0);
      expect(status.secondsToTransition).toBeLessThan(dayS * 0.5);
      expect(status.omegaDegPerHour).toBeGreaterThan(0);
      expect(status.plateIndex).toBeGreaterThanOrEqual(1);

      // Right before dusk first contact sunVisible is 1; a quarter-dusk later it has dropped cleanly.
      const beforeDusk = lightAt(spec, absS, 0, noonTime + status.secondsToTransition - 2);
      const afterDusk = lightAt(
        spec,
        absS,
        0,
        noonTime + status.secondsToTransition + Math.max(20, duskS * 0.25),
      );
      expect(beforeDusk.sunVisible).toBeGreaterThan(0.9999);
      expect(afterDusk.sunVisible).toBeLessThan(0.9);

      // Active edge matches collectShadowEdgesOnArch[0] identically and wraps cleanly.
      const edgeCount = collectShadowEdgesOnArch(spec, camSNorm, noonTime, 4, edges);
      expect(edgeCount).toBeGreaterThan(0);
      expect(edges[0]?.oncoming).toBe(true);
      expect(edges[0]?.isLeading).toBe(true);
      expect(edges[0]?.phiRad).toBeCloseTo(status.activeEdgePhiRad, 10);

      // Midnight: inside eclipse, positive countdown until dawn finishes clearing the star disc.
      const midTime = timeForDayFraction(spec, absS, 0.0);
      const midRes = computeShadowEclipseStatus(spec, camSNorm, midTime, status);
      expect(midRes).not.toBeNull();
      expect(status.inEclipse).toBe(true);
      expect(status.phase).toBe('Eclipse');
      const beforeDawnEnd = lightAt(
        spec,
        absS,
        0,
        midTime + status.secondsToTransition - Math.max(20, duskS * 0.25),
      );
      const afterDawnEnd = lightAt(spec, absS, 0, midTime + status.secondsToTransition + 2);
      expect(beforeDawnEnd.sunVisible).toBeLessThan(0.9);
      expect(afterDawnEnd.sunVisible).toBeGreaterThan(0.9999);

      const midEdgeCount = collectShadowEdgesOnArch(spec, camSNorm, midTime, 4, edges);
      expect(midEdgeCount).toBeGreaterThan(0);
      expect(edges[0]?.oncoming).toBe(true);
      expect(edges[0]?.isLeading).toBe(false);
      expect(edges[0]?.phiRad).toBeCloseTo(status.activeEdgePhiRad, 10);
    }

    // Non-squares rings (orbital, tuned, small artificial, bishop) cleanly return null / 0 edges.
    for (const key of ['orbital', 'tuned', 'small', 'bishop'] as const) {
      const { spec } = ringSpecFromName(`nosq-${key}`, presets[key]);
      if (spec.light.kind === 'squares') continue;
      expect(computeShadowEclipseStatus(spec, 0.1, 0, status)).toBeNull();
      expect(collectShadowEdgesOnArch(spec, 0.1, 0, 4, edges)).toBe(0);
    }
  });

  it('formats chord distances (m, km, exact IAU AU), countdowns, angles, and light labels cleanly', () => {
    expect(formatChordDistance(420)).toBe('420 m');
    expect(formatChordDistance(42_500)).toBe('42.5 km');
    expect(formatChordDistance(490_732_000)).toBe('490,732 km');
    expect(formatChordDistance(AU_M)).toBe('1.00 AU');
    expect(formatChordDistance(2 * AU_M)).toBe('2.00 AU');
    expect(formatCountdown(42)).toBe('42s');
    expect(formatCountdown(125)).toBe('2m 05s');
    expect(formatCountdown(3600 * 3 + 720)).toBe('3h 12m');
    expect(formatArchAngle(Math.PI)).toBe('Antipode 180°');
    expect(formatArchAngle(Math.PI * 0.5)).toBe('+90° spinward');
    expect(formatArchAngle(-Math.PI * 0.5)).toBe('-90° antispin');
    expect(formatAngularSpeed(12.34)).toBe('12.3°/h');
    expect(formatAngularSpeed(1.25)).toBe('1.25°/h');
    expect(wrapSignedAngle(-Math.PI)).toBe(Math.PI);

    const { spec: greatSpec } = ringSpecFromName('great-sight', presets.great);
    const { spec: tunedSpec } = ringSpecFromName('amber-hollow', presets.tuned);
    const scratch = createLightSample();
    expect(describeArchLight(greatSpec, 0, timeForDayFraction(greatSpec, 0, 0.5), scratch)).toBe(
      'Local Noon',
    );
    expect(describeArchLight(greatSpec, 0, timeForDayFraction(greatSpec, 0, 0.0), scratch)).toMatch(
      /^Shadow #\d+$/,
    );
    expect(describeArchLight(tunedSpec, 0, timeForDayFraction(tunedSpec, 0, 0.0), scratch)).toBe(
      'Night',
    );

    const pos = fromAbsS(tunedSpec.circumferenceM - 10, tunedSpec.circumferenceM, 0, 0);
    expect(ringFractionOfPos(pos, tunedSpec.circumferenceM)).toBeGreaterThan(0.9999);
  });

  it('guards benchShot search, O toggle input suppression, and pill vertical de-overlap', () => {
    expect(isBenchShotSearch('?flags=arch-sightlines&benchShot=1')).toBe(true);
    expect(isBenchShotSearch('?flags=arch-sightlines')).toBe(false);

    expect(
      shouldIgnoreToggleEvent({
        code: 'KeyO',
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: null,
      }),
    ).toBe(false);
    expect(
      shouldIgnoreToggleEvent({
        code: 'KeyO',
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: { tagName: 'INPUT' } as unknown as EventTarget,
      }),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent({
        code: 'KeyO',
        defaultPrevented: false,
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        repeat: false,
        target: null,
      }),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent({
        code: 'KeyO',
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
        repeat: false,
        target: null,
      }),
    ).toBe(true);

    const px = new Float32Array([200, 0, 0]);
    const py = new Float32Array([150, 0, 0]);
    const phw = new Float32Array([60, 0, 0]);
    const shifted = resolveLabelOffsetY(152, 210, 55, px, py, phw, 1, 32, 40, 600);
    expect(Math.abs(shifted - 150)).toBeGreaterThanOrEqual(32);
  });

  it('guards extreme ts0 overflow, non-finite/degenerate math inputs, activeElement focus, and Clean View (#2031)', () => {
    const { spec: great } = ringSpecFromName('guard-great', presets.great);

    // Extreme finite ts0 & s must wrap into [0, 1) without Infinity -> NaN.
    const hugeFrac = ringFractionOfPos({ ts0: 1e308, s: 1e308, u: 0, h: 0 }, great.circumferenceM);
    expect(Number.isFinite(hugeFrac)).toBe(true);
    expect(hugeFrac).toBeGreaterThanOrEqual(0);
    expect(hugeFrac).toBeLessThan(1);
    expect(ringFractionOfPos({ ts0: Number.NaN, s: 0, u: 0, h: 0 }, great.circumferenceM)).toBe(0);

    // Non-finite wrapSignedAngle / formatArchAngle / archLocalVector / projectDirection.
    expect(wrapSignedAngle(Number.NaN)).toBe(0);
    expect(formatArchAngle(Number.NaN)).toBe('0° spinward');

    const vec = createArchLocalVec();
    archLocalVector(Number.NaN, 0, 0, 0, 0, vec);
    expect(vec).toEqual({ dx: 0, dy: 0, dz: 0, distanceM: 0 });

    const pt = createProjectedPoint();
    projectDirection(1, 0, 0, 0, 0, Number.NaN, 1280, 720, pt);
    expect(pt.visible).toBe(true);
    expect(Number.isFinite(pt.x) && Number.isFinite(pt.y)).toBe(true);
    projectDirection(Number.NaN, 0, 0, 0, 0, 1, 1280, 720, pt);
    expect(pt.visible).toBe(false);

    // Non-finite ray / eclipse / shadow-edge / light inputs.
    const hit = createArchGazeHit();
    intersectArchCenterRay(great, { ts0: 0, s: 0, u: 0, h: Number.NaN }, 0, 0.5, 0, hit);
    expect(hit.hit).toBe(false);
    const status = createShadowEclipseStatus();
    expect(computeShadowEclipseStatus(great, Number.NaN, 0, status)).toBeNull();
    const edges = [createArchShadowEdge()];
    expect(collectShadowEdgesOnArch(great, 0.2, Number.NaN, 1, edges)).toBe(0);
    expect(describeArchLight(great, Number.NaN, 0, createLightSample())).toBe('Night');

    // Toggle guard honors nullish event, doc.activeElement, and Clean View.
    expect(shouldIgnoreToggleEvent(null)).toBe(true);
    const baseEv = {
      code: 'KeyO',
      defaultPrevented: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      target: null,
    };
    expect(
      shouldIgnoreToggleEvent(baseEv, {
        activeElement: { tagName: 'TEXTAREA' } as unknown as EventTarget,
      }),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent(baseEv, {
        documentElement: { classList: { contains: (c) => c === 'aw-clean' } },
      }),
    ).toBe(true);
    expect(
      resolveLabelOffsetY(
        Number.NaN,
        100,
        20,
        new Float32Array(2),
        new Float32Array(2),
        new Float32Array(2),
        5,
        20,
        600,
        40,
      ),
    ).toBe(40);

    // Nullish out structs do not throw, and missing spec.light leaves gaze/light helpers healthy.
    expect(() => archLocalVector(0, 0, 0, 0, 100, null as unknown as typeof vec)).not.toThrow();
    expect(() =>
      projectDirection(1, 0, 0, 0, 0, 1, 100, 100, null as unknown as typeof pt),
    ).not.toThrow();
    expect(
      intersectArchCenterRay(
        { ...great, light: undefined as unknown as typeof great.light },
        { ts0: 0, s: 0, u: 0, h: 10 },
        0,
        0.5,
        0,
        null as unknown as typeof hit,
      ).hit,
    ).toBe(false);

    // Toggle guard honors isComposing, composedPath shadow target, visible aria-modal, and throwing querySelector.
    expect(
      shouldIgnoreToggleEvent({ ...baseEv, isComposing: true } as unknown as typeof baseEv),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent({
        ...baseEv,
        composedPath: () => [{ tagName: 'INPUT', type: 'text', isContentEditable: false }],
      }),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent(baseEv, {
        querySelector: (sel) =>
          sel.includes('[aria-modal="true"]:not([hidden])') ? ({} as Element) : null,
      }),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent(baseEv, {
        querySelector: () => {
          throw new Error('stub querySelector error');
        },
      }),
    ).toBe(false);

    // v2 hardening: IME keyCode 229, deep composedPath editable target, 5-selector Clean View,
    // and prototype-safe / extreme ts0 = 1e305 ringFractionOfPos.
    expect(shouldIgnoreToggleEvent({ ...baseEv, keyCode: 229 } as unknown as typeof baseEv)).toBe(
      true,
    );
    expect(
      shouldIgnoreToggleEvent({
        ...baseEv,
        composedPath: () => [
          { tagName: 'SPAN', isContentEditable: false },
          { tagName: 'TEXTAREA', isContentEditable: false },
        ],
      }),
    ).toBe(true);
    expect(
      shouldIgnoreToggleEvent(baseEv, {
        body: { hasAttribute: (name: string) => name === 'data-aw-photo-mode' },
      }),
    ).toBe(true);

    const fracHuge = ringFractionOfPos({ ts0: 1e305, s: 12.5, u: 0, h: 0 }, great.circumferenceM);
    expect(Number.isFinite(fracHuge)).toBe(true);
    expect(fracHuge).toBeGreaterThanOrEqual(0);
    expect(fracHuge).toBeLessThan(1);
    expect(
      ringFractionOfPos(Object.create({ ts0: 5, s: 100, u: 0, h: 0 }), great.circumferenceM),
    ).toBe(0);
    expect(
      ringFractionOfPos(
        [] as unknown as { ts0: number; s: number; u: number; h: number },
        great.circumferenceM,
      ),
    ).toBe(0);
  });
});
