import { describe, expect, it } from 'vitest';
import type { RingPos } from './coords.ts';
import type {
  LightEvalInput,
  LightFaultOptions,
  LightSample,
  LightUniformsInput,
} from './index.ts';
import {
  createRepairSet,
  EMPTY_REPAIR_SET,
  isFaultRepaired,
  isRepairSet,
  isRepairSetEmpty,
  isRingFault,
  isRingFaultId,
  isRingFaultKind,
  isRingFaultSite,
  isRingFaultSpan,
  parseRepairSet,
  type RepairSet,
  RING_FAULT_ACCESS_KINDS,
  RING_FAULT_KIND_IDS,
  RING_FAULT_KINDS,
  RING_FAULT_PLATE_STATES,
  type RingFault,
  repairSetEquals,
  repairSetToArray,
} from './index.ts';
import type { RingSpec } from './ring-spec.ts';

const samplePos: RingPos = { ts0: 42, s: 12.5, u: -1200, h: 18 };

const lightSegmentFault: RingFault = {
  id: 'ls-0',
  kind: 'light-segment',
  span: { startNorm: 0.125, lengthNorm: 1 / 24, segmentIndex: 3 },
  workNeeded: 10,
  site: { pos: samplePos, access: 'foundation', radiusM: 25 },
};

const shadowPlateFault: RingFault = {
  id: 'sp-2',
  kind: 'shadow-plate',
  span: {
    startNorm: 0.5,
    lengthNorm: 0.08,
    plateIndex: 2,
    plateState: 'permanent-day',
  },
  workNeeded: 120,
  site: { pos: { ts0: 900, s: 0, u: 50_000, h: 400 }, access: 'rim' },
};

const transitLineFault: RingFault = {
  id: 'tl:st-1:st-2',
  kind: 'transit-line',
  span: { startNorm: 0.95, lengthNorm: 0.1 },
  workNeeded: 30,
  site: { pos: { ts0: 120, s: 32, u: 0, h: -40 }, access: 'cave', radiusM: 15 },
};

const minimalSpec: RingSpec = {
  gen: '1-dev',
  name: 'test-ring',
  seed: 1n,
  ringClass: 'great',
  radiusM: 1_000_000,
  widthM: 100_000,
  circumferenceM: 6_291_456,
  gravityG: 1,
  spinMps: 3_132,
  rotationS: 2_009,
  star: {
    starClass: 'yellow',
    luminositySun: 1,
    colorRGB: [1, 1, 1],
    angularRadiusRad: 0.00465,
  },
  light: {
    kind: 'squares',
    plates: {
      count: 12,
      plateRadiusM: 500_000,
      angularLength: 0.25,
      periodS: 86_400,
      phase: 0,
    },
  },
  oceanFraction: 0.5,
  atmosphere: { density: 1, tintRGB: [0.5, 0.7, 1], haze: 0.2 },
  condition: 'failing',
  rimWallHeightM: 10_000,
};

describe('contract-ring-faults: backward compatibility and absent == empty', () => {
  it('keeps existing LightSample callers compiling unchanged', () => {
    const sample: LightSample = {
      sunDirLocal: [0, 0, 1],
      sunVisible: 1,
      skyLight: 0.9,
    };
    expect(sample.sunVisible).toBe(1);
    expect(sample.skyLight).toBe(0.9);
  });

  it('accepts light evaluation inputs without faults/repairs, with undefined, and with RepairSet', () => {
    const evalAbsent: LightEvalInput = {
      spec: minimalSpec,
      absS: 1024,
      u: 0,
      timeS: 3600,
    };
    const evalEmpty: LightEvalInput = {
      ...evalAbsent,
      faults: [],
      repairs: EMPTY_REPAIR_SET,
    };
    const evalRepaired: LightEvalInput = {
      ...evalAbsent,
      faults: [lightSegmentFault, shadowPlateFault],
      repairs: createRepairSet([lightSegmentFault.id]),
    };

    const uniformsAbsent: LightUniformsInput = { spec: minimalSpec, timeS: 3600 };
    const uniformsEmpty: LightUniformsInput = {
      spec: minimalSpec,
      timeS: 3600,
      repairs: createRepairSet(),
    };
    const optsAbsent: LightFaultOptions = {};
    const optsEmpty: LightFaultOptions = { repairs: EMPTY_REPAIR_SET };

    expect(repairSetEquals(evalAbsent.repairs, evalEmpty.repairs)).toBe(true);
    expect(repairSetEquals(uniformsAbsent.repairs, uniformsEmpty.repairs)).toBe(true);
    expect(repairSetEquals(optsAbsent.repairs, optsEmpty.repairs)).toBe(true);
    expect(isFaultRepaired(evalRepaired.repairs, lightSegmentFault.id)).toBe(true);
    expect(isFaultRepaired(evalRepaired.repairs, shadowPlateFault.id)).toBe(false);
  });

  it('treats an empty RepairSet as equal to absent (undefined)', () => {
    const freshEmpty: RepairSet = createRepairSet();
    const fromEmptyArray: RepairSet = createRepairSet([]);

    expect(isRepairSetEmpty(undefined)).toBe(true);
    expect(isRepairSetEmpty(EMPTY_REPAIR_SET)).toBe(true);
    expect(isRepairSetEmpty(freshEmpty)).toBe(true);
    expect(isRepairSetEmpty(fromEmptyArray)).toBe(true);

    expect(repairSetEquals(undefined, undefined)).toBe(true);
    expect(repairSetEquals(undefined, EMPTY_REPAIR_SET)).toBe(true);
    expect(repairSetEquals(EMPTY_REPAIR_SET, undefined)).toBe(true);
    expect(repairSetEquals(undefined, freshEmpty)).toBe(true);
    expect(repairSetEquals(freshEmpty, fromEmptyArray)).toBe(true);

    expect(repairSetToArray(undefined)).toEqual([]);
    expect(repairSetToArray(EMPTY_REPAIR_SET)).toEqual([]);
    expect(repairSetToArray(freshEmpty)).toEqual([]);

    expect(isFaultRepaired(undefined, 'ls-0')).toBe(false);
    expect(isFaultRepaired(EMPTY_REPAIR_SET, 'ls-0')).toBe(false);
    expect(isFaultRepaired(freshEmpty, 'ls-0')).toBe(false);
  });
});

describe('RepairSet helpers and serialization', () => {
  it('deduplicates ids, compares order-independently, and serialises deterministically', () => {
    const a = createRepairSet(['sp-2', 'ls-0', 'sp-2']);
    const b = createRepairSet(['ls-0', 'sp-2']);
    const c = createRepairSet(['ls-0']);

    expect(a.size).toBe(2);
    expect(isRepairSetEmpty(a)).toBe(false);
    expect(isRepairSet(a)).toBe(true);
    expect(repairSetEquals(a, b)).toBe(true);
    expect(repairSetEquals(a, c)).toBe(false);
    expect(repairSetEquals(a, undefined)).toBe(false);
    expect(repairSetEquals(a, EMPTY_REPAIR_SET)).toBe(false);
    expect(repairSetToArray(a)).toEqual(['ls-0', 'sp-2']);
    expect(repairSetToArray(b)).toEqual(['ls-0', 'sp-2']);

    const roundTrip = parseRepairSet(repairSetToArray(a));
    expect(roundTrip).not.toBeNull();
    expect(repairSetEquals(a, roundTrip ?? undefined)).toBe(true);
  });

  it('survives structuredClone for worker transfer', () => {
    const repairs = createRepairSet(['ls-0', 'tl:st-1:st-2']);
    const cloned = structuredClone(repairs);
    expect(isRepairSet(cloned)).toBe(true);
    expect(repairSetEquals(repairs, cloned)).toBe(true);
  });

  it('rejects invalid fault ids in createRepairSet, parseRepairSet, and isRepairSet', () => {
    expect(() => createRepairSet([''])).toThrow(RangeError);
    expect(() => createRepairSet(['has space'])).toThrow(RangeError);
    expect(() => createRepairSet(['bad/slash'])).toThrow(RangeError);
    expect(() => createRepairSet(['-leading-hyphen'])).toThrow(RangeError);
    expect(() => createRepairSet(['a'.repeat(65)])).toThrow(RangeError);

    expect(parseRepairSet(null)).toBeNull();
    expect(parseRepairSet('ls-0')).toBeNull();
    expect(parseRepairSet(['ls-0', 'bad/id'])).toBeNull();
    expect(parseRepairSet([123])).toBeNull();

    expect(isRepairSet(['ls-0'])).toBe(false);
    expect(isRepairSet(null)).toBe(false);
    expect(isRepairSet(new Set(['bad/id']))).toBe(false);
    expect(isRepairSet(new Set([42]))).toBe(false);
  });
});

describe('RingFault guards and constants', () => {
  it('exposes stable kinds, kind ids, access kinds, and plate states', () => {
    expect(RING_FAULT_KINDS).toEqual(['light-segment', 'shadow-plate', 'transit-line']);
    expect(RING_FAULT_KIND_IDS).toEqual({
      'light-segment': 0,
      'shadow-plate': 1,
      'transit-line': 2,
    });
    expect(RING_FAULT_ACCESS_KINDS).toContain('foundation');
    expect(RING_FAULT_ACCESS_KINDS).toContain('rim');
    expect(RING_FAULT_ACCESS_KINDS).toContain('cave');
    expect(RING_FAULT_ACCESS_KINDS).toContain('transit');
    expect(RING_FAULT_PLATE_STATES).toEqual(['permanent-day', 'permanent-night']);
  });

  it('accepts all three well-formed fault kinds and survives structuredClone', () => {
    expect(isRingFault(structuredClone(lightSegmentFault))).toBe(true);
    expect(isRingFault(structuredClone(shadowPlateFault))).toBe(true);
    expect(isRingFault(structuredClone(transitLineFault))).toBe(true);
  });

  it('validates fault ids, kinds, spans, sites, and workNeeded strictly', () => {
    expect(isRingFaultId('ls-0')).toBe(true);
    expect(isRingFaultId('A_1.2:3-4')).toBe(true);
    expect(isRingFaultId('')).toBe(false);
    expect(isRingFaultId('a/b')).toBe(false);
    expect(isRingFaultId('a b')).toBe(false);
    expect(isRingFaultId('a'.repeat(65))).toBe(false);
    expect(isRingFaultId(42)).toBe(false);

    expect(isRingFaultKind('light-segment')).toBe(true);
    expect(isRingFaultKind('shadow-plate')).toBe(true);
    expect(isRingFaultKind('transit-line')).toBe(true);
    expect(isRingFaultKind('hull-breach')).toBe(false);

    expect(isRingFaultSpan({ startNorm: 0, lengthNorm: 1 })).toBe(true);
    expect(isRingFaultSpan({ startNorm: -0.01, lengthNorm: 0.1 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 1, lengthNorm: 0.1 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 0.2, lengthNorm: 0 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 0.2, lengthNorm: 1.01 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: Number.NaN, lengthNorm: 0.1 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 0.2, lengthNorm: 0.1, segmentIndex: -1 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 0.2, lengthNorm: 0.1, segmentIndex: 1.5 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 0.2, lengthNorm: 0.1, plateIndex: -1 })).toBe(false);
    expect(isRingFaultSpan({ startNorm: 0.2, lengthNorm: 0.1, plateState: 'twilight' })).toBe(
      false,
    );

    expect(isRingFaultSite({ pos: samplePos, access: 'surface' })).toBe(true);
    expect(isRingFaultSite({ pos: samplePos, access: 'transit', radiusM: 12 })).toBe(true);
    expect(isRingFaultSite({ pos: samplePos, access: 'orbit' })).toBe(false);
    expect(isRingFaultSite({ pos: samplePos, access: 'rim', radiusM: 0 })).toBe(false);
    expect(isRingFaultSite({ pos: { ...samplePos, h: Number.NaN }, access: 'rim' })).toBe(false);
    expect(isRingFaultSite(null)).toBe(false);

    expect(isRingFault(null)).toBe(false);
    expect(isRingFault({ ...lightSegmentFault, id: '' })).toBe(false);
    expect(isRingFault({ ...lightSegmentFault, kind: 'unknown' })).toBe(false);
    expect(isRingFault({ ...lightSegmentFault, workNeeded: 0 })).toBe(false);
    expect(isRingFault({ ...lightSegmentFault, workNeeded: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isRingFault({ ...lightSegmentFault, span: { startNorm: 1, lengthNorm: 0.1 } })).toBe(
      false,
    );
    expect(isRingFault({ ...lightSegmentFault, site: { pos: samplePos, access: 'invalid' } })).toBe(
      false,
    );
  });
});
