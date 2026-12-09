import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ARTIFICIAL_SEGMENTS, artificialSegmentMasks } from './artificial.ts';
import {
  ARTIFICIAL_FAULT_LABELS,
  applyRepairedSegmentsMask,
  artificialSegmentDiagnostic,
  inspectArtificialAxisRay,
} from './inspect.ts';

describe('artificial segment inspection (#264)', () => {
  it('classifies pristine, brownout, flickering, and dead segments deterministically and honors repair masks', () => {
    const { spec } = ringSpecFromName('ash-relay-1', presets.small);
    const pristineArt = { kind: 'axis-line' as const, dayLengthS: 3600, phase: 0, condition: 1 };
    expect(artificialSegmentDiagnostic(spec, pristineArt, 100, 0.25)).toMatchObject({
      segmentIndex: 6,
      segmentNumber: 7,
      fault: 'nominal',
      label: ARTIFICIAL_FAULT_LABELS.nominal,
      conditionPct: 100,
      repaired: false,
    });

    const damagedArt = { kind: 'axis-line' as const, dayLengthS: 3600, phase: 0, condition: 0.45 };
    const masks = artificialSegmentMasks(spec.seed, damagedArt.condition);
    expect(masks.deadMask).not.toBe(0);
    expect(masks.dimMask).not.toBe(0);

    let sawDead = -1;
    let sawFlicker = -1;
    let sawBrownout = -1;
    for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
      const sNorm = (i + 0.5) / ARTIFICIAL_SEGMENTS;
      const d = artificialSegmentDiagnostic(spec, damagedArt, 100, sNorm);
      expect(d.segmentIndex).toBe(i);
      expect(d.segmentNumber).toBe(i + 1);
      expect(d.conditionPct).toBe(45);
      if (d.fault === 'dead' && sawDead < 0) sawDead = i;
      if (d.fault === 'flicker' && sawFlicker < 0) sawFlicker = i;
      if (d.fault === 'brownout' && sawBrownout < 0) sawBrownout = i;
    }
    expect(sawDead).toBeGreaterThanOrEqual(0);
    expect(sawFlicker).toBeGreaterThanOrEqual(0);
    expect(sawBrownout).toBeGreaterThanOrEqual(0);

    // Marking the dead segment repaired clears its outage cleanly.
    const repaired = artificialSegmentDiagnostic(
      spec,
      damagedArt,
      100,
      (sawDead + 0.5) / ARTIFICIAL_SEGMENTS,
      1 << sawDead,
    );
    expect(repaired.fault).toBe('nominal');
    expect(repaired.repaired).toBe(true);
    expect(repaired.health).toBeGreaterThan(0.5);

    const copy = { ...masks };
    applyRepairedSegmentsMask(copy, 1 << sawDead);
    expect((copy.deadMask >>> sawDead) & 1).toBe(0);
  });

  it('intersects an overhead view ray with the artificial axis spine and maps to segment coordinates', () => {
    const { spec } = ringSpecFromName('ash-relay-2', presets.small);
    const art = { kind: 'axis-line' as const, dayLengthS: 3600, phase: 0, condition: 0.5 };
    const origin = { sNorm: 0.25, uM: 0, hM: 2 };

    // Straight upward (+z) intercepts the axis spine at R * (1 - 0.72) directly above sNorm = 0.25.
    const hit = inspectArtificialAxisRay(spec, art, 0, origin, [0, 0, 1]);
    expect(hit).not.toBeNull();
    expect(hit?.segmentIndex).toBe(6);
    expect(hit?.distanceM ?? 0).toBeCloseTo(spec.radiusM * (1 - 0.72) - 2, -2);
    expect(hit?.offAxisM ?? 1).toBeLessThan(1e-3);

    // Looking downward or far off-axis misses the spine.
    expect(inspectArtificialAxisRay(spec, art, 0, origin, [0, 0, -1])).toBeNull();
    expect(inspectArtificialAxisRay(spec, art, 0, origin, [0, 0.5, Math.sqrt(0.75)])).toBeNull();

    // Unnormalized direction yields identical distanceM, offAxisM, and segmentIndex.
    const scaled = inspectArtificialAxisRay(spec, art, 0, origin, [0, 0, 5]);
    expect(scaled).not.toBeNull();
    expect(scaled?.distanceM).toBeCloseTo(hit?.distanceM ?? 0, 6);
    expect(scaled?.segmentIndex).toBe(hit?.segmentIndex);

    // Non-finite inputs are rejected cleanly instead of bypassing > checks or leaking NaN.
    expect(inspectArtificialAxisRay(spec, art, 0, origin, [0, Number.NaN, 1])).toBeNull();
    expect(
      inspectArtificialAxisRay(spec, art, 0, { ...origin, uM: Number.NaN }, [0, 0, 1]),
    ).toBeNull();
    expect(inspectArtificialAxisRay(spec, art, 0, origin, [0, 0, 1], Number.NaN)).toBeNull();
    expect(
      inspectArtificialAxisRay(spec, art, 0, origin, [0, 0, 1], spec.radiusM * 2, Number.NaN),
    ).toBeNull();

    // Tiny negative sNorm wraps cleanly into [0, 1) and non-finite condition/timeS stay finite.
    const seamHit = inspectArtificialAxisRay(
      spec,
      { ...art, condition: Number.NaN },
      Number.NaN,
      { sNorm: -1e-17, uM: 0, hM: 2 },
      [0, 0, 1],
    );
    expect(seamHit).not.toBeNull();
    expect(seamHit?.sNorm).toBeGreaterThanOrEqual(0);
    expect(seamHit?.sNorm).toBeLessThan(1);
    expect(Number.isFinite(seamHit?.health)).toBe(true);
    expect(Number.isFinite(seamHit?.conditionPct)).toBe(true);

    const nanDiag = artificialSegmentDiagnostic(
      spec,
      { ...art, condition: Number.NaN },
      Number.NaN,
      Number.NaN,
    );
    expect(nanDiag.segmentIndex).toBe(0);
    expect(Number.isFinite(nanDiag.health)).toBe(true);
    expect(Number.isFinite(nanDiag.conditionPct)).toBe(true);

    // Overflow-magnitude ray directions normalize via dhypot without collapsing to null (#2108).
    const hugeDirHit = inspectArtificialAxisRay(spec, art, 0, origin, [0, 0, 1e200]);
    expect(hugeDirHit).not.toBeNull();
    expect(hugeDirHit?.segmentIndex).toBe(hit?.segmentIndex);
    expect(hugeDirHit?.distanceM).toBeCloseTo(hit?.distanceM ?? 0, 6);
    expect(inspectArtificialAxisRay(spec, art, 0, origin, [1e200, 0, 1e200])).not.toBeNull();

    // Nullish spec/art/origin/dir and non-bigint seed fail cleanly (#2108).
    expect(inspectArtificialAxisRay(null as never, art, 0, origin, [0, 0, 1])).toBeNull();
    expect(inspectArtificialAxisRay(spec, null as never, 0, origin, [0, 0, 1])).toBeNull();
    expect(inspectArtificialAxisRay(spec, art, 0, null as never, [0, 0, 1])).toBeNull();
    expect(inspectArtificialAxisRay(spec, art, 0, origin, null as never)).toBeNull();

    const nonBigIntSpec = { ...spec, seed: 12345 as unknown as bigint };
    const diagNonBig = artificialSegmentDiagnostic(nonBigIntSpec, art, 100, 0.25);
    expect(diagNonBig.segmentIndex).toBe(6);
    expect(Number.isFinite(diagNonBig.health)).toBe(true);
    const diagNull = artificialSegmentDiagnostic(null as never, null as never, 0, 0);
    expect(diagNull.segmentIndex).toBe(0);
    expect(diagNull.fault).toBe('dead');
  });
});
