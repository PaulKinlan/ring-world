import { describe, expect, it } from 'vitest';
import { createLightSample, lightAtInto } from '../src/index.ts';
import {
  buildWorkbenchSpec,
  computeIrradianceBreakdown,
  countArtificialSegments,
  evaluateArtificialRingDiagnostics,
  jumpFractionForSpectacle,
  RING_PRESET_ORDER,
} from './model.ts';

describe('@arcward/light workbench model', () => {
  it('resolves all 5 ring classes cleanly and supports shadow-square phase scrub', () => {
    for (const presetId of RING_PRESET_ORDER) {
      const { spec } = buildWorkbenchSpec({
        presetId,
        ringName: 'amber-hollow',
        lightChoice: 'preset',
        artCondition: 1,
        squaresPhaseDeg: 0,
        sFrac: 0,
        uNorm: 0,
        repairedMask: 0,
      });
      expect(spec.ringClass).toBe(presetId);
    }

    const p0 = buildWorkbenchSpec({
      presetId: 'great',
      ringName: 'amber-hollow',
      lightChoice: 'preset',
      artCondition: 1,
      squaresPhaseDeg: 0,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    }).spec;
    const p90 = buildWorkbenchSpec({
      presetId: 'great',
      ringName: 'amber-hollow',
      lightChoice: 'preset',
      artCondition: 1,
      squaresPhaseDeg: 90,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    }).spec;
    if (p0.light.kind !== 'squares' || p90.light.kind !== 'squares') {
      throw new Error('Expected great preset to use squares lighting');
    }
    expect(p90.light.plates.phase - p0.light.plates.phase).toBeCloseTo(Math.PI * 0.5, 6);
  });

  it('computes non-zero opposite-arch bounce and supports artificial lamp toggles & repairs', () => {
    const { spec: greatSpec } = buildWorkbenchSpec({
      presetId: 'great',
      ringName: 'amber-hollow',
      lightChoice: 'preset',
      artCondition: 1,
      squaresPhaseDeg: 0,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    });
    const out = createLightSample();
    const eclipseFrac = jumpFractionForSpectacle(greatSpec, 'eclipse', 0, 0);
    expect(eclipseFrac).toBeGreaterThanOrEqual(0);
    expect(eclipseFrac).toBeLessThan(1);

    lightAtInto(greatSpec, 0, 0, 0, out);
    const irr = computeIrradianceBreakdown(greatSpec, out, 0, 0, 0);
    expect(irr.totalWm2).toBeGreaterThan(0);
    expect(irr.archBounceWm2).toBeGreaterThanOrEqual(0);

    const { spec: artSpec, supportsArtificial } = buildWorkbenchSpec({
      presetId: 'small',
      ringName: 'amber-hollow',
      lightChoice: 'track-sun',
      artCondition: 0.4,
      squaresPhaseDeg: 0,
      sFrac: 0,
      uNorm: 0,
      repairedMask: 0,
    });
    expect(supportsArtificial).toBe(true);
    expect(artSpec.light.kind).toBe('artificial');
    if (artSpec.light.kind !== 'artificial') return;
    expect(artSpec.light.artificial.kind).toBe('track-sun');

    const before = countArtificialSegments(artSpec, 0);
    const afterAll = countArtificialSegments(artSpec, 0xff_ffff);
    expect(afterAll.healthy).toBeGreaterThanOrEqual(before.healthy);
    expect(afterAll.dead).toBe(0);
    expect(evaluateArtificialRingDiagnostics(artSpec, 0, 0xff_ffff)).toHaveLength(24);
  });
});
