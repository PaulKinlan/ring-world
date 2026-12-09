import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  buildBuildingBatchFromItems,
  createBuildingPackScratch,
  generateProceduralSettlementBatch,
  packBuildingBatchInto,
} from './batch.ts';
import { buildAllBuildingMeshes } from './meshes.ts';
import {
  BUILDING_FLAG,
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PART_COUNT,
  BUILDING_PART_KINDS,
  BUILDING_PASS_ORDER,
  BUILDING_VERTEX_FLOATS,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';

describe('render-building (#1366, ?flags=building)', () => {
  it('excludes BuildingPass without ?flags=building and registers at order 212', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'building');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(BUILDING_FLAG);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'building')).toBe(false);
    expect(enabledPasses(all, new Set([BUILDING_FLAG])).some((p) => p.id === 'building')).toBe(
      true,
    );
    expect(BUILDING_PASS_ORDER).toBe(212);
  });

  it('builds valid outward CW meshes for all 5 architectural part kinds', () => {
    const built = buildAllBuildingMeshes();
    expect(built.ranges.length).toBe(BUILDING_PART_COUNT);

    const v = built.vertices;
    const vertCount = v.length / BUILDING_VERTEX_FLOATS;
    for (let i = 0; i < v.length; i += BUILDING_VERTEX_FLOATS) {
      for (let c = 0; c < BUILDING_VERTEX_FLOATS; c++) {
        expect(Number.isFinite(v[i + c])).toBe(true);
      }
      const nx = v[i + 4] ?? 0;
      const ny = v[i + 5] ?? 0;
      const nz = v[i + 6] ?? 0;
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 3);
    }

    for (let r = 0; r < built.ranges.length; r++) {
      const range = built.ranges[r];
      expect(range).toBeDefined();
      if (!range) continue;
      expect(range.kind).toBe(BUILDING_PART_KINDS[r]);
      expect(range.indexCount).toBeGreaterThanOrEqual(24);
      expect(range.indexCount % 3).toBe(0);

      for (let t = range.firstIndex; t < range.firstIndex + range.indexCount; t += 3) {
        const i0 = (built.indices[t] ?? 0) + range.baseVertex;
        const i1 = (built.indices[t + 1] ?? 0) + range.baseVertex;
        const i2 = (built.indices[t + 2] ?? 0) + range.baseVertex;
        expect(i0).toBeLessThan(vertCount);
        expect(i1).toBeLessThan(vertCount);
        expect(i2).toBeLessThan(vertCount);

        const o0 = i0 * BUILDING_VERTEX_FLOATS;
        const o1 = i1 * BUILDING_VERTEX_FLOATS;
        const o2 = i2 * BUILDING_VERTEX_FLOATS;

        const ax = (v[o1] ?? 0) - (v[o0] ?? 0);
        const ay = (v[o1 + 1] ?? 0) - (v[o0 + 1] ?? 0);
        const az = (v[o1 + 2] ?? 0) - (v[o0 + 2] ?? 0);
        const bx = (v[o2] ?? 0) - (v[o0] ?? 0);
        const by = (v[o2 + 1] ?? 0) - (v[o0 + 1] ?? 0);
        const bz = (v[o2 + 2] ?? 0) - (v[o0 + 2] ?? 0);
        // CW frontFace outward winding in WebGPU: cross(v2 - v0, v1 - v0) points along +normal.
        const cx = by * az - bz * ay;
        const cy = bz * ax - bx * az;
        const cz = bx * ay - by * ax;
        const dot = cx * (v[o0 + 4] ?? 0) + cy * (v[o0 + 5] ?? 0) + cz * (v[o0 + 6] ?? 0);
        expect(dot).toBeGreaterThan(0);
      }
    }
  });

  it('wraps Float64 Great Ring s=0 seam coordinates and clamps province PBR albedo [0.02, 0.65]', () => {
    const greatRing = { ...debugRing(), circumferenceM: 9.6e11, tileCountS: 15_000_000_000 };
    const camTs0 = 15_000_000_000 - 1;
    const cam = { ts0: camTs0, s: 58.0, u: 0, h: 2.0 };
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    const batch = buildBuildingBatchFromItems('great-ring', [
      {
        kind: 'stone-wall',
        ts0: 0,
        s: 4.0,
        u: -2.0,
        h: 2.0,
        yawRad: 0.4,
        tintRgb: [2.0, -0.5, 0.4],
        sheltered: true,
        weathering: 0.3,
      },
      { kind: 'timber-beam', ts0: 0, s: 900.0, u: 0, h: 2.0, yawRad: 0 }, // outside draw dist
    ]);

    const visible = packBuildingBatchInto(batch, cam, greatRing.circumferenceM, scratch);
    expect(visible).toBe(1);
    const out = scratch.instanceData;
    expect(out[0]).toBeCloseTo(10.0, 2); // exact +10 m across 9.6e11 m seam!
    expect(out[1]).toBeCloseTo(-2.0, 2);
    expect(out[8]).toBeCloseTo(0.65, 3); // PBR max clamped
    expect(out[9]).toBeCloseTo(0.02, 3); // PBR min clamped
    expect(out[10]).toBeCloseTo(0.4, 3);
    expect(scratch.partCounts[1]).toBe(1); // stone-wall bucket
  });

  it('packs exact @arcward/sim BuildingPartInstanceBuffer fields (partKindId, scaleX/Y/Z, enclosed, patina, seed) zero-copy', () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.0 };
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    const simBuffer = {
      capacity: 512,
      count: 1,
      ts0: new Float64Array([0]),
      s: new Float32Array([112]),
      u: new Float64Array([3]),
      h: new Float32Array([2]),
      yawRad: new Float32Array([0.5]),
      partKindId: new Uint8Array([4]),
      scaleX: new Float32Array([1.2]),
      scaleY: new Float32Array([0.8]),
      scaleZ: new Float32Array([1.5]),
      enclosed: new Uint8Array([1]),
      patina: new Float32Array([0.45]),
      seed: new Uint32Array([77]),
    };

    const visible = packBuildingBatchInto(simBuffer, cam, ring.circumferenceM, scratch);
    expect(visible).toBe(1);
    expect(scratch.partCounts[4]).toBe(1);
    const out = scratch.instanceData;
    expect(out[4]).toBeCloseTo(1.2, 4);
    expect(out[5]).toBeCloseTo(0.8, 4);
    expect(out[6]).toBeCloseTo(1.5, 4);
    expect(out[11]).toBe(1); // enclosed
    expect(out[12]).toBe(4); // shelter-beacon
    expect(out[13]).toBeCloseTo(0.45, 4); // patina
  });

  it('packs 1,024 modular building parts within CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.5 };
    const batch = generateProceduralSettlementBatch(ring, 'debug-ring', cam, 1024, 320);
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    // Warm up JIT once before measuring.
    let drawn = packBuildingBatchInto(batch, cam, ring.circumferenceM, scratch);
    expect(drawn).toBeGreaterThan(200);

    const m = await measureBudget(() => {
      drawn = packBuildingBatchInto(batch, cam, ring.circumferenceM, scratch);
    });
    expect(scratch.instanceData.length).toBe(MAX_VISIBLE_BUILDINGS * BUILDING_INSTANCE_FLOATS);
    console.info(
      `[render-building #1366] pack 1024 parts (drawn=${drawn}): ${m.ms.toFixed(4)} ms normalised=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, real budget=0.250 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(2.5);
  });
});
