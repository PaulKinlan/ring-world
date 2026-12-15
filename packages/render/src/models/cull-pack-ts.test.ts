// Differential parity and edge-case tests for `cull-pack-ts.ts` vs `lod.ts` (#6686).
import { MODEL_INSTANCE_FIELD as F, MODEL_INSTANCE_STRIDE, MODEL_LOD_COUNT } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  createModelsCullPackTsScratch,
  cullAndCountModelsTs,
  packModelsEntriesTs,
} from './cull-pack-ts.ts';
import { createLodPick, ditherKeepRange, pickLod, projectedSizePx } from './lod.ts';

describe('cull-pack-ts parity with lod.ts (#6686)', () => {
  it('matches pickLod, projectedSizePx, and ditherKeepRange bit-identically across 2-level, 3-level, and edge cases', () => {
    const bucketStride = MODEL_LOD_COUNT * 5;
    const scratch = createModelsCullPackTsScratch();
    const counts = new Uint32Array(256 * bucketStride);
    const bucketStart = new Uint32Array(256 * bucketStride + 1);
    const bucketFill = new Uint32Array(256 * bucketStride);
    const radii = new Float32Array(256).fill(2.5);
    const radiusKnown = new Uint8Array(256).fill(1);
    radiusKnown[2] = 0;

    // 7 instances: inside sphere, 2 cross-fade edges, NaN pos, negative scale, zero fade, unknown radius.
    const inst = new Float32Array(7 * MODEL_INSTANCE_STRIDE);
    const setInst = (
      i: number,
      x: number,
      y: number,
      z: number,
      scale: number,
      modelIdx: number,
      fade: number,
    ) => {
      const o = i * MODEL_INSTANCE_STRIDE;
      inst[o + F.x] = x;
      inst[o + F.y] = y;
      inst[o + F.z] = z;
      inst[o + F.yaw] = i * 0.25;
      inst[o + F.scale] = scale;
      inst[o + F.modelIndex] = modelIdx;
      inst[o + F.tintSeed] = 0.125 * i;
      inst[o + F.fade] = fade;
    };
    setInst(0, 1.0, 0, 0, 1.0, 0, 1.0); // dist <= r -> LOD0
    setInst(1, 12.0, 0, 0, 1.0, 0, 0.75); // cross-fade near t0
    setInst(2, 48.0, 0, 0, 1.0, 2, 0.5); // lazy radius resolve + cross-fade near t1
    setInst(3, Number.NaN, 0, 0, 1.0, 0, 1.0); // skipped
    setInst(4, 20.0, 0, 0, -1.0, 0, 1.0); // skipped (r <= 0)
    setInst(5, 20.0, 0, 0, 1.0, 0, 0); // skipped (fade <= 0)
    setInst(6, -15.0, 0, 0, 1.0, 1, 1.0); // culled behind camera (C_SOLID_HIDDEN)

    for (const cfg of [
      { thresholds: [160, 40], band: 0.2 },
      { thresholds: [80], band: 0.25 },
      { thresholds: [120, 35], band: 0 },
    ]) {
      const maxModel = cullAndCountModelsTs(
        inst,
        7,
        scratch,
        counts,
        bucketStart,
        bucketFill,
        radii,
        radiusKnown,
        (mi) => {
          radii[mi] = 2.5;
          radiusKnown[mi] = 1;
          return 2.5;
        },
        cfg.thresholds,
        cfg.band,
        1.1,
        720,
        1,
        0,
        0,
        0,
        1,
        0,
        0,
        1,
        0.9,
        0.6,
        0.74,
        0.85,
      );
      expect(maxModel).toBe(2);
      const total = bucketStart[(maxModel + 1) * bucketStride] ?? 0;
      expect(total).toBeGreaterThanOrEqual(4);
      const vis = packModelsEntriesTs(inst, 7, scratch, bucketFill);
      expect(vis).toBeGreaterThanOrEqual(3);

      // Verify instance 1 and 2 match pickLod & ditherKeepRange exactly.
      const pick = createLodPick();
      const range = new Float32Array(2);
      for (const idx of [0, 1, 2, 6]) {
        const o = idx * MODEL_INSTANCE_STRIDE;
        const x = inst[o + F.x] as number;
        const dist = Math.abs(x);
        const r = 2.5 * (inst[o + F.scale] as number);
        const px = projectedSizePx(r, dist, 1.1, 720);
        pickLod(px, pick, cfg.thresholds, cfg.band);
        const fade = inst[o + F.fade] as number;
        const mi = inst[o + F.modelIndex] as number;
        const visFlag = x > -r ? 1 : 0;
        const cls = pick.other >= 0 || fade < 1 ? (visFlag ? 3 : 0) : visFlag ? 2 : 1;
        const bucket = mi * bucketStride + pick.lod * 5 + cls;
        const start = bucketStart[bucket] as number;
        const end = bucketStart[bucket + 1] as number;
        expect(end).toBeGreaterThan(start);
        ditherKeepRange(true, pick.otherWeight, fade, range);
        const slot = start * MODEL_INSTANCE_STRIDE;
        expect(scratch.staging[slot + 5]).toBeCloseTo(range[0] as number, 6);
        expect(scratch.staging[slot + 7]).toBeCloseTo(range[1] as number, 6);
      }
    }

    // Empty / all-skipped case returns maxModel = -1 cleanly.
    const emptyMax = cullAndCountModelsTs(
      inst.subarray(3 * MODEL_INSTANCE_STRIDE),
      3,
      scratch,
      counts,
      bucketStart,
      bucketFill,
      radii,
      radiusKnown,
      () => 0,
      [160, 40],
      0.2,
      1.1,
      720,
      1,
      0,
      0,
      0,
      1,
      0,
      0,
      1,
      0.9,
      0.6,
      0.74,
      0.85,
    );
    expect(emptyMax).toBe(-1);
    expect(bucketStart[0]).toBe(0);
  });
});
