import { FEATURE_KIND_IDS, type FeatureKind, type SectorFeatures } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { jobHandler, type PackedSectorFeaturesResult } from './job.ts';
import {
  packSectorFeatures,
  SECTOR_FEATURES_HEADER_BYTES,
  SECTOR_FEATURES_RECORD_BYTES,
  unpackSectorFeatures,
} from './pack.ts';
import { sectorFeatures } from './sector.ts';

describe('features/pack & genSectorFeatures transferables', () => {
  it('round-trips every FeatureKind and negative sector coordinates losslessly', () => {
    const kinds = Object.keys(FEATURE_KIND_IDS) as FeatureKind[];
    const sample: SectorFeatures = {
      ringKey: 'amber-hollow#1',
      i: 42,
      j: -3,
      features: kinds.map((kind, idx) => ({
        id: idx + 1,
        kind,
        pos: {
          ts0: 1024 + idx * 17,
          s: 12.75 + idx * 0.125,
          u: -5432.5 + idx * 333.25,
          h: 185.125 - idx * 14.5,
        },
        score: 0.95 - idx * 0.07,
        sizeM: 120 + idx * 45.5,
        nameSeed: (0x811c9dc5 + idx * 2654435761) >>> 0,
      })),
    };

    const buf = packSectorFeatures(sample);
    expect(buf.byteLength).toBe(
      SECTOR_FEATURES_HEADER_BYTES + kinds.length * SECTOR_FEATURES_RECORD_BYTES,
    );
    const decoded = unpackSectorFeatures(sample.ringKey, buf);
    expect(decoded).toEqual(sample);
  });

  it('rejects corrupt magic, unsupported version, truncated buffers, and invalid kindId', () => {
    const emptyBuf = packSectorFeatures({ ringKey: 'k', i: 0, j: 0, features: [] });
    expect(unpackSectorFeatures('k', emptyBuf)).toEqual({
      ringKey: 'k',
      i: 0,
      j: 0,
      features: [],
    });

    expect(() => unpackSectorFeatures('k', new ArrayBuffer(8))).toThrow(RangeError);

    const badMagic = emptyBuf.slice(0);
    new DataView(badMagic).setUint32(0, 0xdeadbeef, true);
    expect(() => unpackSectorFeatures('k', badMagic)).toThrow(RangeError);

    const badVersion = emptyBuf.slice(0);
    new DataView(badVersion).setUint32(4, 99, true);
    expect(() => unpackSectorFeatures('k', badVersion)).toThrow(RangeError);

    const badLen = new ArrayBuffer(SECTOR_FEATURES_HEADER_BYTES + 16);
    const dv = new DataView(badLen);
    dv.setUint32(0, 0x46535241, true);
    dv.setUint32(4, 1, true);
    dv.setUint32(16, 1, true);
    expect(() => unpackSectorFeatures('k', badLen)).toThrow(RangeError);

    const badKind = packSectorFeatures({
      ringKey: 'k',
      i: 0,
      j: 0,
      features: [
        {
          id: 1,
          kind: 'peak',
          pos: { ts0: 0, s: 0, u: 0, h: 10 },
          score: 0.5,
          sizeM: 50,
          nameSeed: 1,
        },
      ],
    });
    new DataView(badKind).setUint32(SECTOR_FEATURES_HEADER_BYTES + 52, 999, true);
    expect(() => unpackSectorFeatures('k', badKind)).toThrow(RangeError);
  });

  it('emits a zero-copy transferred packed ArrayBuffer from genSectorFeatures jobHandler', () => {
    const { spec } = ringSpecFromName('pack-job-small', presets.small);
    const ctx = ringContext(spec);
    const out = jobHandler.handle(ctx, {
      kind: 'genSectorFeatures',
      ringKey: ctx.ringKey,
      i: 0,
      j: 0,
    });
    expect('then' in out).toBe(false);
    if ('then' in out) throw new Error('expected sync JobOutput');
    const result = out.result as PackedSectorFeaturesResult;
    expect(result.kind).toBe('sectorFeatures');
    expect(result.packed).toBeInstanceOf(ArrayBuffer);
    expect(out.transfer).toEqual([result.packed]);
    expect(result.data).toEqual(sectorFeatures(ctx, 0, 0));
    expect(unpackSectorFeatures(ctx.ringKey, result.packed)).toEqual(result.data);
  });
});
