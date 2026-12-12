import { emptyViewState, type FrameContext, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { OVERVIEW_SKIRT_SHADER_WGSL } from '../horizon-skirt/pass.ts';
import { HULL_SHADER_WGSL } from '../hull/pass.ts';
import { TERRAIN_SHADER_F16_WGSL, TERRAIN_SHADER_WGSL } from './pass.ts';
import {
  buildRimEdgeMesh,
  computeRimEdgeDimensions,
  computeRimSlabDepthM,
  packRimEdgeUniforms,
  RIM_EDGE_MAX_VIS_DIST_M,
  RIM_EDGE_PROFILE_VERTS,
  RIM_EDGE_S_SEGS,
  RIM_EDGE_SHADER_WGSL,
  RIM_EDGE_UNIFORM_FLOATS,
  RIM_EDGE_VERTEX_STRIDE_FLOATS,
  RimEdgeRenderer,
} from './rim-edge.ts';

function evalProfilePos(
  verts: Float32Array,
  vi: number,
  rimSign: 1 | -1,
  slabDepth = 600,
  flange = 120,
  underSpan = 4000,
  copingTopH = 34,
): [number, number, number] {
  const o = vi * RIM_EDGE_VERTEX_STRIDE_FLOATS;
  const sNorm = verts[o] ?? 0;
  const uFactor = verts[o + 4] ?? 0;
  const hFactor = verts[o + 5] ?? 0;
  const isUnderside = (verts[o + 7] ?? 0) > 0.5;
  const uOut = isUnderside ? -uFactor * underSpan : uFactor * flange;
  const h = hFactor >= 0 ? hFactor * copingTopH : hFactor * slabDepth;
  return [sNorm * 1000, rimSign * uOut, h];
}

function cross(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): [number, number, number] {
  const e1x = b[0] - a[0];
  const e1y = b[1] - a[1];
  const e1z = b[2] - a[2];
  const e2x = c[0] - a[0];
  const e2y = c[1] - a[1];
  const e2z = c[2] - a[2];
  return [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x];
}

describe('rim-edge megastructure geometry and uniforms (#5487)', () => {
  it('computes bounded physical slab dimensions across all ring classes and O’Neill cylinders', () => {
    for (const preset of [
      presets.small,
      presets.bishop,
      presets.tuned,
      presets.orbital,
      presets.great,
      cylinderPresets.islandThree,
      cylinderPresets.rama,
    ]) {
      const spec = ringSpecFromName('amber-hollow', preset).spec;
      const d = computeRimEdgeDimensions(spec);
      expect(d.slabDepthM).toBeGreaterThanOrEqual(220);
      expect(d.slabDepthM).toBeLessThanOrEqual(1400);
      expect(d.flangeM).toBeGreaterThanOrEqual(56);
      expect(d.flangeM).toBeLessThanOrEqual(210);
      expect(d.undersideSpanM).toBeGreaterThan(0);
      expect(d.undersideSpanM).toBeLessThanOrEqual(spec.widthM * 0.25);
      expect(d.copingTopH).toBeGreaterThan(0);
      expect(d.sReachM).toBeGreaterThan(0);
      expect(d.sReachM).toBeLessThanOrEqual(spec.circumferenceM * 0.22);
    }
    expect(computeRimSlabDepthM(Number.NaN)).toBe(220);
    expect(computeRimSlabDepthM(0)).toBe(220);
    expect(computeRimSlabDepthM(-500)).toBe(220);
  });

  it('builds watertight CW-outward North and South rim meshes with outward normals on every profile band', () => {
    const mesh = buildRimEdgeMesh();
    const expectedVerts = (RIM_EDGE_S_SEGS + 1) * RIM_EDGE_PROFILE_VERTS;
    const expectedIndices = RIM_EDGE_S_SEGS * (RIM_EDGE_PROFILE_VERTS - 1) * 6;
    expect(mesh.vertexCount).toBe(expectedVerts);
    expect(mesh.indexCount).toBe(expectedIndices);
    expect(mesh.vertices.length).toBe(expectedVerts * RIM_EDGE_VERTEX_STRIDE_FLOATS);
    expect(mesh.northIndices.length).toBe(expectedIndices);
    expect(mesh.southIndices.length).toBe(expectedIndices);

    // Verify outward normal orientation for every profile quad on both North (+1) and South (-1) rims.
    const checkSide = (indices: Uint16Array, rimSign: 1 | -1) => {
      const pQuads = RIM_EDGE_PROFILE_VERTS - 1;
      for (let s = 0; s < RIM_EDGE_S_SEGS; s++) {
        for (let p = 0; p < pQuads; p++) {
          const triBase = (s * pQuads + p) * 6;
          for (let sub = 0; sub < 2; sub++) {
            const i0 = indices[triBase + sub * 3] as number;
            const i1 = indices[triBase + sub * 3 + 1] as number;
            const i2 = indices[triBase + sub * 3 + 2] as number;
            expect(i0).toBeLessThan(mesh.vertexCount);
            expect(i1).toBeLessThan(mesh.vertexCount);
            expect(i2).toBeLessThan(mesh.vertexCount);
            const n = cross(
              evalProfilePos(mesh.vertices, i0, rimSign),
              evalProfilePos(mesh.vertices, i1, rimSign),
              evalProfilePos(mesh.vertices, i2, rimSign),
            );
            // Every quad must be non-degenerate with outward normal matching its band:
            expect(Math.hypot(n[0], n[1], n[2])).toBeGreaterThan(0);
            if (p === 0) {
              // Coping top deck faces strictly +z (up).
              expect(n[2]).toBeGreaterThan(0);
            } else if (p === 2 || p === 4) {
              // Vertical upper & lower armor bulkheads face strictly outward (+u North, -u South).
              expect(n[1] * rimSign).toBeGreaterThan(0);
            } else if (p === 5) {
              // Chamfered lower keel chin faces outward and downward.
              expect(n[1] * rimSign).toBeGreaterThan(0);
              expect(n[2]).toBeLessThan(0);
            } else if (p === 6 || p === 7) {
              // Underside keel & hull return deck face strictly -z (downward, closing bottom void).
              expect(n[2]).toBeLessThan(0);
            }
          }
        }
      }
    };

    checkSide(mesh.northIndices, 1);
    checkSide(mesh.southIndices, -1);

    expect(() => buildRimEdgeMesh(1)).toThrow(RangeError);
    expect(() => buildRimEdgeMesh(Number.NaN)).toThrow(RangeError);
    expect(() => buildRimEdgeMesh(10_000)).toThrow(RangeError);
  });

  it('reduces Great Ring rim offsets and 4096 m periodic s-phase in float64 without precision loss', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const halfW = great.widthM * 0.5;
    const out = new Float32Array(RIM_EDGE_UNIFORM_FLOATS);
    const wrapTiles = Math.round(great.circumferenceM / TILE_BASE_M);
    packRimEdgeUniforms(great, wrapTiles + 3, 12.5, halfW - 42, 1, out);
    expect(out[0]).toBeCloseTo(42, 4);
    expect(out[1]).toBe(1);
    expect(out[2]).toBeCloseTo(3 * TILE_BASE_M + 12.5, 4);
    expect(out[4]).toBe(1400);
    expect(out[8]).toBe(0);
    for (let i = 0; i < RIM_EDGE_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }

    const oneillOptionB = {
      ...ringSpecFromName('amber-hollow', cylinderPresets.islandThree).spec,
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    packRimEdgeUniforms(oneillOptionB, 0, 0, -oneillOptionB.widthM * 0.5 + 15, -1, out);
    expect(out[0]).toBeCloseTo(-15, 4);
    expect(out[1]).toBe(-1);
    expect(out[8]).toBe(3); // Option B window band pairs
    expect(out[10]).toBe(1); // capped cylinder flag
  });

  it('culls RimEdgeRenderer at ring interior, activates near rims, and cleans up GPU buffers on OOM/destroy', async () => {
    let buffersCreated = 0;
    let buffersDestroyed = 0;
    const makeDevice = (failOnBuf?: number) =>
      ({
        queue: { writeBuffer() {} },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createShaderModule: () => ({}),
        createBindGroup: () => ({}),
        createBuffer: () => {
          if (failOnBuf === buffersCreated + 1) throw new Error('OOM');
          buffersCreated++;
          let dead = false;
          return {
            destroy() {
              if (!dead) {
                dead = true;
                buffersDestroyed++;
              }
            },
          };
        },
        createRenderPipelineAsync: () => Promise.resolve({}),
      }) as unknown as GPUDevice;

    const oomRenderer = new RimEdgeRenderer();
    await expect(oomRenderer.init(makeDevice(3))).rejects.toThrow('OOM');
    expect(buffersDestroyed).toBe(buffersCreated);

    buffersCreated = 0;
    buffersDestroyed = 0;
    const renderer = new RimEdgeRenderer();
    const device = makeDevice();
    await renderer.init(device);

    const ring = { ...debugRing(), widthM: 300_000 };
    const baseCtx = {
      ring,
      view: { ...emptyViewState(), u: 0, h: 100 },
      frameUniforms: {} as GPUBuffer,
    } as unknown as FrameContext;

    // Far inside the ring interior (150 km from both rims): 0 active sides -> 0 draw calls.
    renderer.prepare(baseCtx);
    expect(renderer.activeSideCount).toBe(0);

    // Near North rim (+150 km): activates exactly 1 side.
    renderer.prepare({ ...baseCtx, view: { ...baseCtx.view, u: 149_500 } });
    expect(renderer.activeSideCount).toBe(1);

    // Outside North rim (looking back at outer fascia): still active up to RIM_EDGE_MAX_VIS_DIST_M.
    renderer.prepare({ ...baseCtx, view: { ...baseCtx.view, u: 150_800 } });
    expect(renderer.activeSideCount).toBe(1);

    // Way outside beyond visibility horizon: culled cleanly.
    renderer.prepare({
      ...baseCtx,
      view: { ...baseCtx.view, u: 150_000 + RIM_EDGE_MAX_VIS_DIST_M + 5000 },
    });
    expect(renderer.activeSideCount).toBe(0);

    renderer.destroy();
    expect(buffersDestroyed).toBe(buffersCreated);
  });

  it('wires watertight rim-edge shaders across terrain, rim-edge fascia, horizon-skirt, and hull', () => {
    expect(TERRAIN_SHADER_WGSL).toContain('evalTerrainRimFace');
    expect(TERRAIN_SHADER_WGSL).toContain('isNorthRimSkirt');
    expect(TERRAIN_SHADER_F16_WGSL).toContain('evalTerrainRimFace');
    expect(RIM_EDGE_SHADER_WGSL).toContain('fn vsRim');
    expect(RIM_EDGE_SHADER_WGSL).toContain('fn fsRimPrepass');
    expect(OVERVIEW_SKIRT_SHADER_WGSL).toContain('rimEdgeDrop');
    expect(HULL_SHADER_WGSL).toContain('serviceBand');
  });
});
