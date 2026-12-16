// Slope projection, TS/WASM/Modular parity, tightened culling bounds, analytical sole-height
// error (< 1% body length across all 3 LODs), and contact-shadow alignment tests (#6522).
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  buildFaunaBatchFromItems,
  createFaunaPackScratch,
  packFaunaBatchInto,
  packFaunaBatchIntoTs,
  partitionFaunaInstancesByLod,
} from './batch.ts';
import { buildAllFaunaMeshes } from './meshes.ts';
import { assembleModularFaunaMesh } from './modular/assemble.ts';
import { createModularFaunaDrawScratch, packModularFaunaInto } from './modular/draw.ts';
import { createSampleMorphologyGenome } from './modular/sample-genomes.ts';
import type { ModularFaunaAtlas } from './modular-atlas.ts';
import {
  decodeFaunaPlanRoll,
  encodeFaunaPlanRoll,
  FAUNA_MAX_GROUND_SLOPE,
  projectFaunaOrientationInto,
} from './slope.ts';
import {
  FAUNA_INSTANCE_FLOATS,
  FAUNA_LOD_COUNT,
  FAUNA_VERTEX_FLOATS,
  type FaunaRenderBatch,
} from './types.ts';

function orientLocalCpu(
  x: number,
  y: number,
  z: number,
  yaw: number,
  pitch: number,
  roll: number,
): readonly [number, number, number] {
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const ry = y * cr - z * sr;
  const rz = y * sr + z * cr;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const px = x * cp - rz * sp;
  const pz = x * sp + rz * cp;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return [px * cy - ry * sy, px * sy + ry * cy, pz];
}

function fakeEmptyAtlas(): ModularFaunaAtlas {
  return {
    resolveSlot: () => null,
  } as unknown as ModularFaunaAtlas;
}

describe('render-fauna slope grounding, parity, and tightened culling (#6522)', () => {
  it('projects world-axis gradients onto heading (pitch) & cross-slope (roll) across yaw changes and preserves flat/air/water fallback', () => {
    const out = new Float32Array(2);
    const tan10 = Math.tan((10 * Math.PI) / 180);

    // Uphill (+s) at yaw=0 -> pitch=+10 deg, roll=0.
    projectFaunaOrientationInto(0, 0, 0, tan10, 0, out);
    expect(out[0]).toBeCloseTo((10 * Math.PI) / 180, 6);
    expect(out[1]).toBeCloseTo(0, 6);

    // Downhill at yaw=pi -> pitch=-10 deg, roll=0.
    projectFaunaOrientationInto(0, Math.PI, 0, tan10, 0, out);
    expect(out[0]).toBeCloseTo((-10 * Math.PI) / 180, 6);
    expect(out[1]).toBeCloseTo(0, 6);

    // Side-slope traverse at yaw=+pi/2 (local +y points along -s) -> pitch=0, roll=-10 deg.
    projectFaunaOrientationInto(0, Math.PI * 0.5, 0, tan10, 0, out);
    expect(out[0]).toBeCloseTo(0, 6);
    expect(out[1]).toBeCloseTo((-10 * Math.PI) / 180, 6);

    // Diagonal yaw=pi/4: every sole point (sx, sy, 0) lies exactly on h = tan10 * ds.
    projectFaunaOrientationInto(0, Math.PI * 0.25, 0, tan10, 0, out);
    const pitch = out[0] as number;
    const roll = out[1] as number;
    for (const [sx, sy] of [
      [0.8, 0.3],
      [0.8, -0.3],
      [-0.8, 0.3],
      [-0.8, -0.3],
    ] as const) {
      const [ls, _lu, lh] = orientLocalCpu(sx, sy, 0, Math.PI * 0.25, pitch, roll);
      expect(Math.abs(lh - tan10 * ls)).toBeLessThan(1e-6);
    }

    // Airborne glider (plan 1) and aquatic shoaler (plan 2) ignore ground slope and keep explicit pitch.
    projectFaunaOrientationInto(1, 0.4, 0.12, tan10, tan10, out);
    expect(out[0]).toBeCloseTo(0.12, 6);
    expect(out[1]).toBe(0);
    projectFaunaOrientationInto(2, 0.4, -0.05, tan10, -tan10, out);
    expect(out[0]).toBeCloseTo(-0.05, 6);
    expect(out[1]).toBe(0);

    // Nonfinite gradients fall back cleanly to flat (roll = 0).
    for (const [gs, gu] of [
      [Number.NaN, 0.1],
      [0.1, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 0],
    ] as const) {
      projectFaunaOrientationInto(0, 0.3, 0, gs, gu, out);
      expect(out[0]).toBe(0);
      expect(out[1]).toBe(0);
    }

    // Steep cliff radially clamped to FAUNA_MAX_GROUND_SLOPE (1.0 -> 45 deg).
    projectFaunaOrientationInto(3, 0, 0, 5.0, 0, out);
    expect(out[0]).toBeCloseTo(Math.atan(FAUNA_MAX_GROUND_SLOPE), 6);
    expect(out[1]).toBe(0);

    // Plan/roll packing round-trips with < 2e-6 rad precision and exact integer planId when roll = 0.
    for (const planId of [0, 1, 2, 3, 4]) {
      expect(encodeFaunaPlanRoll(planId, 0)).toBe(planId);
      const dec0 = decodeFaunaPlanRoll(encodeFaunaPlanRoll(planId, 0));
      expect(dec0.planId).toBe(planId);
      expect(dec0.rollRad).toBe(0);
      for (const r of [-0.78, -0.1745, 0.1745, 0.78]) {
        const packed = Math.fround(encodeFaunaPlanRoll(planId, r));
        const dec = decodeFaunaPlanRoll(packed);
        expect(dec.planId).toBe(planId);
        if (planId === 1 || planId === 2) {
          expect(dec.rollRad).toBe(0);
        } else {
          expect(Math.abs(dec.rollRad - r)).toBeLessThan(3e-6);
        }
      }
    }
  });

  it('matches TS, WASM (batch-kernel.wat), and Modular packers identically across slopes, yaw sweeps, seams, and NaN guards', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const camTs0 = Math.round(great.circumferenceM / 64) - 1;
    const cam = { ts0: camTs0, s: 56, u: 0, h: 10 };
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const tan5 = Math.tan((5 * Math.PI) / 180);

    const batch = buildFaunaBatchFromItems('slope-parity', [
      // Grazer across s = 0 Great Ring seam on 10° uphill + 5° cross slope.
      {
        ts0: 0,
        s: 12,
        u: 2,
        h: 11,
        yawRad: 0.73,
        groundSlopeS: tan10,
        groundSlopeU: -tan5,
        speedMps: 3.2,
        bodyPlan: 'grazer',
      },
      // Glider with explicit pitchRad + non-zero slope inputs -> must stay strictly unchanged.
      {
        ts0: camTs0,
        s: 76,
        u: -4,
        h: 24,
        yawRad: -1.1,
        pitchRad: 0.14,
        groundSlopeS: tan10,
        groundSlopeU: tan10,
        speedMps: 10,
        bodyPlan: 'glider',
      },
      // Shoaler with slope inputs -> must stay strictly flat (roll=0, pitch=0).
      {
        ts0: camTs0,
        s: 72,
        u: 3,
        h: 6,
        yawRad: 2.1,
        groundSlopeS: -tan10,
        groundSlopeU: tan5,
        speedMps: 4.5,
        bodyPlan: 'shoaler',
      },
      // Burrower on steep 70° cliff -> radially clamped to 45°.
      {
        ts0: camTs0,
        s: 74,
        u: -1,
        h: 12,
        yawRad: -0.45,
        groundSlopeS: 3.0,
        groundSlopeU: 4.0,
        speedMps: 2.0,
        bodyPlan: 'burrower',
      },
      // Construct with NaN slope -> flat fallback.
      {
        ts0: camTs0,
        s: 70,
        u: 1,
        h: 10.5,
        yawRad: 1.57,
        groundSlopeS: Number.NaN,
        groundSlopeU: 0.2,
        speedMps: 2.5,
        bodyPlan: 'construct',
      },
    ]);

    const sWasm = createFaunaPackScratch(32);
    const sTs = createFaunaPackScratch(32);
    const sMod = createModularFaunaDrawScratch(32);
    const modOut = new Float32Array(32 * FAUNA_INSTANCE_FLOATS);

    const nW = packFaunaBatchInto(batch, cam, 0, great, sWasm, 420, 32);
    const nT = packFaunaBatchIntoTs(batch, cam, 0, great, sTs, 420, 32);
    const nM = packModularFaunaInto(
      batch,
      fakeEmptyAtlas(),
      cam,
      0,
      great,
      420,
      0,
      null,
      sMod,
      modOut,
      32,
    );
    expect(nW).toBe(5);
    expect(nT).toBe(5);
    expect(nM).toBe(5);

    // Bit-close parity across TS, WASM, and Modular (exact same instance order at forced LOD0).
    for (let k = 0; k < 5 * FAUNA_INSTANCE_FLOATS; k++) {
      expect(Math.abs((sWasm.outInstances[k] ?? 0) - (sTs.outInstances[k] ?? 0))).toBeLessThan(
        1e-6,
      );
      expect(Math.abs((modOut[k] ?? 0) - (sTs.outInstances[k] ?? 0))).toBeLessThan(1e-6);
    }

    // Glider (plan 1) kept pitch=0.14 and integer planId=1.
    const gliderBase = (sWasm.bucketOffsets[1] ?? 0) * FAUNA_INSTANCE_FLOATS;
    expect(sWasm.outInstances[gliderBase + 5]).toBeCloseTo(0.14, 5);
    expect(sWasm.outInstances[gliderBase + 15]).toBe(1);

    // Shoaler (plan 2) kept pitch=0 and integer planId=2.
    const shoalerBase = (sWasm.bucketOffsets[2] ?? 0) * FAUNA_INSTANCE_FLOATS;
    expect(sWasm.outInstances[shoalerBase + 5]).toBe(0);
    expect(sWasm.outInstances[shoalerBase + 15]).toBe(2);

    // Construct (plan 4, NaN slope) fell back to flat pitch=0, planId=4.
    const constructBase = (sWasm.bucketOffsets[4] ?? 0) * FAUNA_INSTANCE_FLOATS;
    expect(sWasm.outInstances[constructBase + 5]).toBe(0);
    expect(sWasm.outInstances[constructBase + 15]).toBe(4);

    // Changing yaw on the grazer immediately updates projected pitch and roll.
    const grazerBase = (sWasm.bucketOffsets[0] ?? 0) * FAUNA_INSTANCE_FLOATS;
    const prevPitch = sWasm.outInstances[grazerBase + 5] ?? 0;
    const prevPlanRoll = sWasm.outInstances[grazerBase + 15] ?? 0;
    batch.yawRad[0] = (batch.yawRad[0] as number) + Math.PI * 0.5;
    packFaunaBatchInto(batch, cam, 0, great, sWasm, 420, 32);
    packFaunaBatchIntoTs(batch, cam, 0, great, sTs, 420, 32);
    expect(Math.abs((sWasm.outInstances[grazerBase + 5] ?? 0) - prevPitch)).toBeGreaterThan(0.05);
    expect(Math.abs((sWasm.outInstances[grazerBase + 15] ?? 0) - prevPlanRoll)).toBeGreaterThan(
      0.01,
    );
    expect(
      Math.abs((sWasm.outInstances[grazerBase + 5] ?? 0) - (sTs.outInstances[grazerBase + 5] ?? 0)),
    ).toBeLessThan(1e-6);
  });

  it('tightens culling bounds (behind-pad, horizontal frustum, 3D sloped height distance, and LOD preservation) across TS/WASM/Modular', () => {
    const ring = ringSpecFromName('amber-hollow', presets.small).spec;
    const cam = { ts0: 10, s: 20, u: 0, h: 10 };
    const tan10 = Math.tan((10 * Math.PI) / 180);
    const maxDistM = 120;
    const tanHalfFovX = 1.0;

    // bodyLengthM = 4.0 -> behindPad = padM = max(14, 16) = 16 m.
    const batch: FaunaRenderBatch = buildFaunaBatchFromItems('tight-cull', [
      // 0: just inside behindPad (-15.9 m ahead) -> KEPT
      {
        ts0: 10,
        s: 20 - 15.9,
        u: 0,
        h: 10,
        yawRad: 0,
        groundSlopeS: tan10,
        groundSlopeU: 0,
        speedMps: 2,
        bodyPlan: 'grazer',
        bodyLengthM: 4.0,
      },
      // 1: just outside behindPad (-16.1 m ahead) -> CULLED in Pass 1
      {
        ts0: 10,
        s: 20 - 16.1,
        u: 0,
        h: 10,
        yawRad: 0,
        groundSlopeS: tan10,
        groundSlopeU: 0,
        speedMps: 2,
        bodyPlan: 'grazer',
        bodyLengthM: 4.0,
      },
      // 2: on a steep hill (ds=96, dh=71 -> 3D dist = sqrt(96^2+71^2) = 119.4 < 120) -> KEPT (LOD2)
      {
        ts0: 11,
        s: 20 + 96 - 64,
        u: 0,
        h: 10 + 71,
        yawRad: 0.4,
        groundSlopeS: 0.75,
        groundSlopeU: 0.25,
        speedMps: 2,
        bodyPlan: 'grazer',
        bodyLengthM: 4.0,
      },
      // 3: just past 3D sphere on steep hill (ds=96, dh=73 -> 3D dist = 120.6 > 120) -> CULLED in Pass 1
      {
        ts0: 11,
        s: 20 + 96 - 64,
        u: 0,
        h: 10 + 73,
        yawRad: 0.4,
        groundSlopeS: 0.75,
        groundSlopeU: 0.25,
        speedMps: 2,
        bodyPlan: 'grazer',
        bodyLengthM: 4.0,
      },
      // 4: just inside horizontal frustum (ds=30 -> allowed lateral = 30*1 + 16 = 46; u=45.9) -> KEPT
      {
        ts0: 10,
        s: 50,
        u: 45.9,
        h: 15,
        yawRad: 1.1,
        groundSlopeS: tan10,
        groundSlopeU: -tan10,
        speedMps: 2,
        bodyPlan: 'burrower',
        bodyLengthM: 4.0,
      },
      // 5: just outside horizontal frustum (ds=30, u=46.1 > 46) -> CULLED by horizontal frustum
      {
        ts0: 10,
        s: 50,
        u: 46.1,
        h: 15,
        yawRad: 1.1,
        groundSlopeS: tan10,
        groundSlopeU: -tan10,
        speedMps: 2,
        bodyPlan: 'burrower',
        bodyLengthM: 4.0,
      },
    ]);

    const sWasm = createFaunaPackScratch(16);
    const sTs = createFaunaPackScratch(16);
    const sMod = createModularFaunaDrawScratch(16);
    const modOut = new Float32Array(16 * FAUNA_INSTANCE_FLOATS);
    const frustum = { fwdS: 1, fwdU: 0, tanHalfFovX };

    // Pass 1 culls #1 (behindPad) and #3 (3D sloped distance) -> 4 survive Pass 1.
    expect(packFaunaBatchInto(batch, cam, 0, ring, sWasm, maxDistM, 16)).toBe(4);
    expect(packFaunaBatchIntoTs(batch, cam, 0, ring, sTs, maxDistM, 16)).toBe(4);

    // Pass 2 frustum culls #5 (lateral 46.1 > 46) -> 3 survive total across ALL packers!
    const keptW = partitionFaunaInstancesByLod(sWasm, cam.h, 35, 90, null, frustum);
    const keptT = partitionFaunaInstancesByLod(sTs, cam.h, 35, 90, null, frustum);
    const keptM = packModularFaunaInto(
      batch,
      fakeEmptyAtlas(),
      cam,
      0,
      ring,
      maxDistM,
      null,
      frustum,
      sMod,
      modOut,
      16,
    );
    expect(keptW).toBe(3);
    expect(keptT).toBe(3);
    expect(keptM).toBe(3);

    // Grazer #0 is LOD0 (<35 m), Grazer #2 is LOD2 (>90 m via dh=71), Burrower #4 is LOD1 (hypot(30,45.9,5)=55.1 m).
    expect(Array.from(sWasm.lodLens.subarray(0, FAUNA_LOD_COUNT))).toEqual([1, 0, 1]);
    expect(Array.from(sWasm.lodLens.subarray(3 * FAUNA_LOD_COUNT, 4 * FAUNA_LOD_COUNT))).toEqual([
      0, 1, 0,
    ]);
    // Packed pitch and planRoll survived LOD partitioning verbatim.
    const burrowerBase = (sWasm.lodOffsets[3 * FAUNA_LOD_COUNT + 1] ?? 0) * FAUNA_INSTANCE_FLOATS;
    const dec = decodeFaunaPlanRoll(sWasm.lodInstances[burrowerBase + 15] ?? 0);
    expect(dec.planId).toBe(3);
    expect(Math.abs(dec.rollRad)).toBeGreaterThan(0.1);
    for (let k = 0; k < 3 * FAUNA_INSTANCE_FLOATS; k++) {
      expect(Math.abs((sWasm.lodInstances[k] ?? 0) - (sTs.lodInstances[k] ?? 0))).toBeLessThan(
        1e-6,
      );
      expect(Math.abs((modOut[k] ?? 0) - (sTs.lodInstances[k] ?? 0))).toBeLessThan(1e-6);
    }
  });

  it('keeps world-space sole height error < 1% body length across all 3 LODs and aligns contact shadow on 0/5/10 deg planes', () => {
    const procAtlas = buildAllFaunaMeshes();
    const modMesh = assembleModularFaunaMesh(createSampleMorphologyGenome('grazer', 1230359982));
    const bodyLengthM = 1.8;
    const heightRatio = 0.72;
    const out = new Float32Array(2);

    const scenarios: readonly { label: string; gs: number; gu: number; yaw: number }[] = [
      { label: 'level', gs: 0, gu: 0, yaw: 0 },
      { label: 'uphill-5', gs: Math.tan((5 * Math.PI) / 180), gu: 0, yaw: 0 },
      { label: 'uphill-10', gs: Math.tan((10 * Math.PI) / 180), gu: 0, yaw: 0 },
      { label: 'downhill-5', gs: Math.tan((5 * Math.PI) / 180), gu: 0, yaw: Math.PI },
      { label: 'downhill-10', gs: Math.tan((10 * Math.PI) / 180), gu: 0, yaw: Math.PI },
      { label: 'traverse-5', gs: Math.tan((5 * Math.PI) / 180), gu: 0, yaw: Math.PI * 0.5 },
      { label: 'traverse-10', gs: Math.tan((10 * Math.PI) / 180), gu: 0, yaw: Math.PI * 0.5 },
      {
        label: 'diagonal-10',
        gs: Math.tan((10 * Math.PI) / 180) * Math.SQRT1_2,
        gu: -Math.tan((10 * Math.PI) / 180) * Math.SQRT1_2,
        yaw: 0.42,
      },
    ];

    for (const sc of scenarios) {
      projectFaunaOrientationInto(0, sc.yaw, 0, sc.gs, sc.gu, out);
      const pitch = out[0] as number;
      const roll = decodeFaunaPlanRoll(
        Math.fround(encodeFaunaPlanRoll(0, out[1] as number)),
      ).rollRad;

      // Check procedural & modular grazer sole vertices across ALL 3 LODs.
      for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
        for (const [label, verts, indices, range] of [
          ['procedural', procAtlas.vertices, procAtlas.indices, procAtlas.lodRanges[0]?.[lod]],
          ['modular', modMesh.vertices, modMesh.indices, modMesh.lodRanges[lod]],
        ] as const) {
          if (!range) throw new Error(`missing range ${label} LOD${lod}`);
          const used = new Set<number>();
          let minZ = Number.POSITIVE_INFINITY;
          for (let t = 0; t < range.indexCount; t++) {
            const vi = (indices[range.firstIndex + t] ?? 0) + range.baseVertex;
            used.add(vi);
            const z = verts[vi * FAUNA_VERTEX_FLOATS + 2] ?? 0;
            if (z < minZ) minZ = z;
          }
          let soleCount = 0;
          let maxErrFrac = 0;
          for (const vi of used) {
            const b = vi * FAUNA_VERTEX_FLOATS;
            const x = verts[b] ?? 0;
            const y = verts[b + 1] ?? 0;
            const z = verts[b + 2] ?? 0;
            if (z > minZ + 0.005) continue;
            soleCount++;
            const [ds, du, dh] = orientLocalCpu(
              x * bodyLengthM,
              y * bodyLengthM,
              z * bodyLengthM * heightRatio,
              sc.yaw,
              pitch,
              roll,
            );
            const planeH = sc.gs * ds + sc.gu * du;
            const errFrac = Math.abs(dh - planeH) / bodyLengthM;
            if (errFrac > maxErrFrac) maxErrFrac = errFrac;
          }
          expect(soleCount, `${sc.label} ${label} LOD${lod} sole verts`).toBeGreaterThan(0);
          expect(maxErrFrac, `${sc.label} ${label} LOD${lod} sole error`).toBeLessThan(0.01);
        }
      }

      // Check contact-shadow disc quad corners stay strictly 0.06 m along terrain normal above plane.
      const invN = 1 / Math.sqrt(1 + sc.gs * sc.gs + sc.gu * sc.gu);
      const rx = 0.62 * bodyLengthM;
      const ry = 0.36 * bodyLengthM;
      for (const [qx, qy] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as const) {
        const [ds, du, dh] = orientLocalCpu(qx * rx, qy * ry, 0.06, sc.yaw, pitch, roll);
        const signedPerpDist = (dh - (sc.gs * ds + sc.gu * du)) * invN;
        expect(Math.abs(signedPerpDist - 0.06), `${sc.label} shadow normal clearance`).toBeLessThan(
          1e-4,
        );
      }
    }
  });
});
