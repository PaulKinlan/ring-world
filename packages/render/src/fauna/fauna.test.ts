// Unit tests for procedural fauna meshes, float64 ring-wrap culling & packing,
// flag gating, and normalised CPU budget (#1304, ?flags=fauna).
import type { FrameContext } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  buildFaunaBatchFromItems,
  createFaunaPackScratch,
  generateProceduralFaunaBatch,
  packFaunaBatchInto,
} from './batch.ts';
import { buildAllFaunaMeshes } from './meshes.ts';
import * as localPassModule from './pass.ts';
import {
  buildFaunaShaderWgsl,
  FAUNA_SHADER_F16_WGSL,
  FAUNA_SHADER_WGSL,
  FaunaPass,
  flag,
} from './pass.ts';
import {
  FAUNA_BODY_PLANS,
  FAUNA_FLAG,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_LOD_COUNT,
  FAUNA_LOD_DISTANCES_M,
  FAUNA_MATERIAL_ID,
  FAUNA_PASS_ORDER,
  FAUNA_PLAN_COUNT,
  FAUNA_VERTEX_BYTES,
  FAUNA_VERTEX_FLOATS,
} from './types.ts';

describe('render-fauna (#1304, ?flags=fauna)', () => {
  it('auto-discovers FaunaPass strictly behind ?flags=fauna before sceneCopy (order 250)', () => {
    expect(flag).toBe(FAUNA_FLAG);
    const all = [{ id: 'fauna', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'fauna');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(FAUNA_FLAG);
    expect(FAUNA_PASS_ORDER).toBe(250);

    expect(enabledPasses(all, new Set()).some((e) => e.id === 'fauna')).toBe(false);
    expect(enabledPasses(all, new Set([FAUNA_FLAG])).some((e) => e.id === 'fauna')).toBe(true);
  });

  it('builds closed, welded, finite, unit-normal, outward-CW multi-LOD meshes for all 5 body plans (#5228)', () => {
    const atlas = buildAllFaunaMeshes();
    expect(FAUNA_VERTEX_FLOATS).toBe(12);
    expect(FAUNA_VERTEX_BYTES).toBe(48);
    expect(FAUNA_LOD_COUNT).toBe(3);
    expect(FAUNA_LOD_DISTANCES_M).toEqual([35, 90]);
    expect(atlas.ranges).toHaveLength(FAUNA_BODY_PLANS.length);
    expect(atlas.lodRanges).toHaveLength(FAUNA_BODY_PLANS.length);

    let totalLod0Tris = 0;
    for (let p = 0; p < FAUNA_BODY_PLANS.length; p++) {
      const lodTuple = atlas.lodRanges[p];
      if (!lodTuple) throw new Error(`missing lodRanges ${p}`);
      expect(lodTuple).toHaveLength(FAUNA_LOD_COUNT);
      expect(atlas.ranges[p]).toEqual(lodTuple[0]);

      const lodTris: number[] = [];
      for (let lod = 0; lod < FAUNA_LOD_COUNT; lod++) {
        const r = lodTuple[lod];
        if (!r) throw new Error(`missing range ${p} lod ${lod}`);
        expect(r.planId).toBe(p);
        expect(r.lod).toBe(lod);
        expect(r.indexCount).toBeGreaterThan(24);
        expect(r.indexCount % 3).toBe(0);
        const triCount = r.indexCount / 3;
        lodTris.push(triCount);
        if (lod === 0) totalLod0Tris += triCount;

        const usedVerts = new Set<number>();
        const mats = new Set<number>();
        const partBounds = new Map<number, [number, number, number, number, number, number]>();
        let minZ = Number.POSITIVE_INFINITY;
        let minAo = Number.POSITIVE_INFINITY;
        let maxAo = Number.NEGATIVE_INFINITY;
        let badWinding = 0;
        let badVertexAttr = 0;

        for (let t = 0; t < r.indexCount; t += 3) {
          const i0 = (atlas.indices[r.firstIndex + t] ?? 0) + r.baseVertex;
          const i1 = (atlas.indices[r.firstIndex + t + 1] ?? 0) + r.baseVertex;
          const i2 = (atlas.indices[r.firstIndex + t + 2] ?? 0) + r.baseVertex;
          usedVerts.add(i0);
          usedVerts.add(i1);
          usedVerts.add(i2);

          const b0 = i0 * FAUNA_VERTEX_FLOATS;
          const b1 = i1 * FAUNA_VERTEX_FLOATS;
          const b2 = i2 * FAUNA_VERTEX_FLOATS;

          const v0x = atlas.vertices[b0] ?? 0;
          const v0y = atlas.vertices[b0 + 1] ?? 0;
          const v0z = atlas.vertices[b0 + 2] ?? 0;
          const v1x = atlas.vertices[b1] ?? 0;
          const v1y = atlas.vertices[b1 + 1] ?? 0;
          const v1z = atlas.vertices[b1 + 2] ?? 0;
          const v2x = atlas.vertices[b2] ?? 0;
          const v2y = atlas.vertices[b2 + 1] ?? 0;
          const v2z = atlas.vertices[b2 + 2] ?? 0;

          // Verify outward CW winding invariant matching frontFace: 'cw' on all 3 corners.
          const e1x = v1x - v0x;
          const e1y = v1y - v0y;
          const e1z = v1z - v0z;
          const e2x = v2x - v0x;
          const e2y = v2y - v0y;
          const e2z = v2z - v0z;
          const cx = e1y * e2z - e1z * e2y;
          const cy = e1z * e2x - e1x * e2z;
          const cz = e1x * e2y - e1y * e2x;

          const n0x = atlas.vertices[b0 + 4] ?? 0;
          const n0y = atlas.vertices[b0 + 5] ?? 0;
          const n0z = atlas.vertices[b0 + 6] ?? 0;
          const n1x = atlas.vertices[b1 + 4] ?? 0;
          const n1y = atlas.vertices[b1 + 5] ?? 0;
          const n1z = atlas.vertices[b1 + 6] ?? 0;
          const n2x = atlas.vertices[b2 + 4] ?? 0;
          const n2y = atlas.vertices[b2 + 5] ?? 0;
          const n2z = atlas.vertices[b2 + 6] ?? 0;
          if (
            !(cx * n0x + cy * n0y + cz * n0z > 0) ||
            !(cx * n1x + cy * n1y + cz * n1z > 0) ||
            !(cx * n2x + cy * n2y + cz * n2z > 0)
          ) {
            badWinding++;
          }
        }

        for (const vi of usedVerts) {
          const b = vi * FAUNA_VERTEX_FLOATS;
          for (let k = 0; k < FAUNA_VERTEX_FLOATS; k++) {
            if (!Number.isFinite(atlas.vertices[b + k])) badVertexAttr++;
          }
          const x = atlas.vertices[b] ?? 0;
          const y = atlas.vertices[b + 1] ?? 0;
          const z = atlas.vertices[b + 2] ?? 0;
          const tone = atlas.vertices[b + 3] ?? -1;
          const nx = atlas.vertices[b + 4] ?? 0;
          const ny = atlas.vertices[b + 5] ?? 0;
          const nz = atlas.vertices[b + 6] ?? 0;
          const partId = atlas.vertices[b + 7] ?? -1;
          const u = atlas.vertices[b + 8] ?? -1;
          const v = atlas.vertices[b + 9] ?? -1;
          const ao = atlas.vertices[b + 10] ?? -1;
          const matId = atlas.vertices[b + 11] ?? -1;

          const nLen = Math.hypot(nx, ny, nz);
          if (
            tone < 0 ||
            tone > 1 ||
            Math.abs(nLen - 1) > 1e-4 ||
            !Number.isInteger(partId) ||
            partId < 0 ||
            partId > 5 ||
            u < 0 ||
            u > 1 ||
            v < 0 ||
            v > 1 ||
            ao < 0 ||
            ao > 1 ||
            !Number.isInteger(matId) ||
            matId < 0 ||
            matId > FAUNA_MATERIAL_ID.trim
          ) {
            badVertexAttr++;
          }

          if (z < minZ) minZ = z;
          if (ao < minAo) minAo = ao;
          if (ao > maxAo) maxAo = ao;
          mats.add(matId);

          let box = partBounds.get(partId);
          if (!box) {
            box = [
              Number.POSITIVE_INFINITY,
              Number.NEGATIVE_INFINITY,
              Number.POSITIVE_INFINITY,
              Number.NEGATIVE_INFINITY,
              Number.POSITIVE_INFINITY,
              Number.NEGATIVE_INFINITY,
            ];
            partBounds.set(partId, box);
          }
          if (x < box[0]) box[0] = x;
          if (x > box[1]) box[1] = x;
          if (y < box[2]) box[2] = y;
          if (y > box[3]) box[3] = y;
          if (z < box[4]) box[4] = z;
          if (z > box[5]) box[5] = z;
        }

        expect(badWinding).toBe(0);
        expect(badVertexAttr).toBe(0);

        // Welded smooth normals share vertices across adjacent faces.
        expect(usedVerts.size).toBeLessThan(r.indexCount);

        // Grounded terrestrial species rest cleanly on z = 0 across all LODs.
        const planName = FAUNA_BODY_PLANS[p];
        if (planName === 'grazer' || planName === 'burrower') {
          expect(minZ).toBeCloseTo(0, 4);
        }

        // Every articulated sub-part touches or overlaps the torso (zero floating parts).
        const torso = partBounds.get(0);
        expect(torso).toBeDefined();
        if (torso) {
          for (const [partId, box] of partBounds) {
            if (partId === 0) continue;
            const overlapsTorso =
              box[1] >= torso[0] - 1e-4 &&
              box[0] <= torso[1] + 1e-4 &&
              box[3] >= torso[2] - 1e-4 &&
              box[2] <= torso[3] + 1e-4 &&
              box[5] >= torso[4] - 1e-4 &&
              box[4] <= torso[5] + 1e-4;
            expect(overlapsTorso).toBe(true);
          }
        }

        // Rich anatomical materials and crevice AO shading on LOD0.
        if (lod === 0) {
          expect(mats.size).toBeGreaterThanOrEqual(4);
          expect(minAo).toBeLessThan(0.75);
          expect(maxAo).toBeGreaterThan(0.9);
        }
      }

      // Per-species LOD triangle budgets and strict geometric simplification.
      expect(lodTris[0]).toBeGreaterThanOrEqual(1200);
      expect(lodTris[0]).toBeLessThanOrEqual(2800);
      expect(lodTris[1]).toBeGreaterThanOrEqual(250);
      expect(lodTris[1]).toBeLessThanOrEqual(650);
      expect(lodTris[2]).toBeGreaterThanOrEqual(90);
      expect(lodTris[2]).toBeLessThanOrEqual(260);
      expect(lodTris[0] ?? 0).toBeGreaterThan(lodTris[1] ?? 0);
      expect(lodTris[1] ?? 0).toBeGreaterThan(lodTris[2] ?? 0);
    }
    expect(totalLod0Tris).toBeGreaterThanOrEqual(6000);
  });

  it('wraps s = 0 on Great Ring float64, culls far/behind, buckets by bodyPlan, and clamps PBR albedos', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const camTs0 = Math.round(great.circumferenceM / 64) - 1;
    const cam = { ts0: camTs0, s: 58, u: 0, h: 10 };

    const batch = buildFaunaBatchFromItems('great-test', [
      // Ahead across the s = 0 seam (`ts0 = 0`, 18 m ahead of camera).
      {
        ts0: 0,
        s: 12,
        u: 4,
        h: 10,
        yawRad: 0.2,
        speedMps: 4,
        bodyPlan: 'grazer',
        baseRgb: [1.5, 0.0, 0.5], // clamped into [0.02, 0.65]
      },
      // Close ahead glider + construct.
      { ts0: camTs0, s: 80, u: -10, h: 25, yawRad: 0, speedMps: 10, bodyPlan: 'glider' },
      { ts0: camTs0, s: 75, u: 8, h: 10, yawRad: 1.1, speedMps: 2, bodyPlan: 'construct' },
      // Far behind camera (must be culled).
      { ts0: camTs0, s: 10, u: 0, h: 10, yawRad: 0, speedMps: 3, bodyPlan: 'burrower' },
      // Out of max draw range (must be culled).
      { ts0: camTs0 + 20, s: 0, u: 0, h: 10, yawRad: 0, speedMps: 3, bodyPlan: 'shoaler' },
    ]);

    const scratch = createFaunaPackScratch(64);
    const packed = packFaunaBatchInto(batch, cam, 0, great, scratch, 420, 64);
    expect(packed).toBe(3);
    expect(scratch.bucketLens[0]).toBe(1); // grazer
    expect(scratch.bucketLens[1]).toBe(1); // glider
    expect(scratch.bucketLens[2]).toBe(0); // shoaler culled
    expect(scratch.bucketLens[3]).toBe(0); // burrower behind culled
    expect(scratch.bucketLens[4]).toBe(1); // construct

    // Verify s = 0 seam delta (`+18 m`) and clamped linear PBR channels [0.02, 0.65].
    const grazerBase = (scratch.bucketOffsets[0] ?? 0) * FAUNA_INSTANCE_FLOATS;
    expect(scratch.outInstances[grazerBase + 0]).toBeCloseTo(18, 2);
    expect(scratch.outInstances[grazerBase + 1]).toBeCloseTo(4, 2);
    expect(scratch.outInstances[grazerBase + 8]).toBeCloseTo(0.65, 4);
    expect(scratch.outInstances[grazerBase + 9]).toBeCloseTo(0.02, 4);
    expect(scratch.outInstances[grazerBase + 10]).toBeCloseTo(0.5, 4);
  });

  it('accepts zero-copy sim-fauna typed-array layout (Float64 ts0, Float32 s, velS/velU, gaitPhase)', () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const scratch = createFaunaPackScratch(16);
    const batch = {
      ringKey: 'sim-layout',
      count: 1,
      ts0: new Float64Array([10]),
      s: new Float32Array([12]),
      u: new Float64Array([-4]),
      h: new Float32Array([6]),
      yawRad: new Float32Array([0.5]),
      velS: new Float32Array([6]),
      velU: new Float32Array([8]),
      gaitPhase: new Float32Array([1.25]),
      speciesId: new Uint16Array([0]),
      species: [
        {
          id: 0,
          bodyPlan: 'shoaler' as const,
          bodyLengthM: 2.0,
          shoulderHeightM: 1.0,
          cruiseSpeedMps: 5,
          baseRgb: [0.2, 0.3, 0.4] as const,
          accentRgb: [0.4, 0.5, 0.6] as const,
        },
      ],
    };

    const packed = packFaunaBatchInto(batch, { ts0: 10, s: 0, u: 0, h: 6 }, 0, small, scratch);
    expect(packed).toBe(1);
    const off = (scratch.bucketOffsets[2] ?? 0) * FAUNA_INSTANCE_FLOATS;
    expect(scratch.outInstances[off + 0]).toBeCloseTo(12, 3);
    expect(scratch.outInstances[off + 6]).toBeCloseTo(2.0, 3); // speed = hypot(6,8)=10 / 5
    expect(scratch.outInstances[off + 7]).toBeCloseTo(1.25, 3);
  });

  it('packs 1,024 mixed fauna well within CPU frame budget via measureBudget', async () => {
    const tuned = ringSpecFromName('amber-hollow', presets.tuned).spec;
    const cam = { ts0: 20, s: 16, u: 0, h: 10 };
    const batch = generateProceduralFaunaBatch(tuned, 'tuned-bench', cam, 1024, 280);
    const scratch = createFaunaPackScratch();

    const m = await measureBudget(() => {
      packFaunaBatchInto(batch, cam, 0, tuned, scratch);
    });

    console.log(
      `[render-fauna #1304] pack 1024 fauna: ${m.ms.toFixed(4)} ms normalised=${m.normalisedMs.toFixed(4)} ms (factor=${m.runnerFactor.toFixed(2)}, real budget=0.250 ms)`,
    );
    expect(scratch.totalPacked).toBeGreaterThan(200);
    let bucketSum = 0;
    for (let p = 0; p < FAUNA_PLAN_COUNT; p++) bucketSum += scratch.bucketLens[p] ?? 0;
    expect(bucketSum).toBe(scratch.totalPacked);
    // AGENTS.md Rule 9: CI asserts at most 10x real 0.25 ms budget.
    expect(m.normalisedMs).toBeLessThan(2.5);
  });

  it('sets internal TAA dynres viewport/scissor when coalesced and clears standalone attachment views in finally (#1438)', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      RENDER_ATTACHMENT: 0x10,
    });

    try {
      const mockDevice = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({
          createView: () => ({}),
          destroy() {},
        }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {}, writeTexture() {} },
      } as unknown as GPUDevice;

      const pass = new FaunaPass();
      await pass.init(mockDevice, small);
      const cam = { ts0: 10, s: 0, u: 0, h: 10 };
      pass.setFaunaBatch(
        buildFaunaBatchFromItems('dynres-test', [
          { ts0: 10, s: 18, u: 2, h: 10, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
        ]),
      );

      // 1) Coalesced path under TAA dynamic resolution (1920x1080 output, 1280x720 internal).
      const viewports: number[][] = [];
      const scissors: number[][] = [];
      let sharedDraws = 0;
      let ownPassCalls = 0;
      const sharedEnc = {
        setViewport: (...args: number[]) => {
          viewports.push(args);
        },
        setScissorRect: (...args: number[]) => {
          scissors.push(args);
        },
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed() {
          sharedDraws++;
        },
        end() {},
      } as unknown as GPURenderPassEncoder;

      const baseCtx = {
        width: 1920,
        height: 1080,
        view: { ...cam, yaw: 0, pitch: 0, timeS: 0 },
        origin: cam,
        frameUniforms: {} as GPUBuffer,
        colorView: { id: 'color-1' } as unknown as GPUTextureView,
        depthView: { id: 'depth-1' } as unknown as GPUTextureView,
        encoder: {
          beginRenderPass: () => {
            ownPassCalls++;
            return sharedEnc;
          },
        } as unknown as GPUCommandEncoder,
        targets: { internalWidth: 1280, internalHeight: 720 },
        sharedColorPass: { encoder: sharedEnc, hasDepth: true },
      } as unknown as FrameContext & HifiFrameContext;

      pass.encode(baseCtx);
      expect(ownPassCalls).toBe(0);
      expect(sharedDraws).toBe(1);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(viewports).toEqual([[0, 0, 1280, 720, 0, 1]]);
      expect(scissors).toEqual([[0, 0, 1280, 720]]);

      // Fallback to ctx.width / ctx.height when targets is omitted.
      viewports.length = 0;
      scissors.length = 0;
      pass.encode({ ...baseCtx, targets: undefined } as unknown as FrameContext);
      expect(viewports).toEqual([[0, 0, 1920, 1080, 0, 1]]);
      expect(scissors).toEqual([[0, 0, 1920, 1080]]);

      let capturedDesc: GPURenderPassDescriptor | null = null;
      const assertViewsCleared = (desc: GPURenderPassDescriptor | null): void => {
        if (!desc) throw new Error('expected beginRenderPass descriptor');
        expect(Array.from(desc.colorAttachments)[0]?.view).toBeUndefined();
        expect(desc.depthStencilAttachment?.view).toBeUndefined();
      };

      // 1b) M1.5 prepassRan: true -> sharedColorPass has depthReadOnly: true, so depth-writing
      // FaunaPass must NOT coalesce into sharedColorPass (opens its own writable-depth pass).
      let prepassStandaloneBegins = 0;
      let prepassStandaloneEnds = 0;
      const prepassCtx = {
        ...baseCtx,
        prepassRan: true,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            prepassStandaloneBegins++;
            capturedDesc = desc;
            expect(desc.depthStencilAttachment?.depthReadOnly).toBeUndefined();
            expect(desc.depthStencilAttachment?.depthStoreOp).toBe('store');
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {},
              end() {
                prepassStandaloneEnds++;
              },
            } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext & HifiFrameContext;

      pass.encode(prepassCtx);
      expect(prepassStandaloneBegins).toBe(1);
      expect(prepassStandaloneEnds).toBe(1);
      expect(pass.stats.lastCoalesced).toBe(false);
      assertViewsCleared(capturedDesc);

      // 2) Standalone path: normal exit clears color/depth attachment views and ends pass.
      capturedDesc = null;
      let standaloneEnds = 0;
      const standaloneCtx = {
        ...baseCtx,
        sharedColorPass: undefined,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            expect(Array.from(desc.colorAttachments)[0]?.view).toBe(baseCtx.colorView);
            expect(desc.depthStencilAttachment?.view).toBe(baseCtx.depthView);
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {},
              end() {
                standaloneEnds++;
              },
            } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext;

      pass.encode(standaloneCtx);
      expect(standaloneEnds).toBe(1);
      assertViewsCleared(capturedDesc);

      // 3) Standalone path: draw throw still ends pass and clears attachment views.
      let throwEnds = 0;
      const drawThrowCtx = {
        ...standaloneCtx,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            return {
              setPipeline() {},
              setBindGroup() {},
              setVertexBuffer() {},
              setIndexBuffer() {},
              drawIndexed() {
                throw new Error('injected draw failure');
              },
              end() {
                throwEnds++;
              },
            } as unknown as GPURenderPassEncoder;
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext;

      expect(() => pass.encode(drawThrowCtx)).toThrow('injected draw failure');
      expect(throwEnds).toBe(1);
      assertViewsCleared(capturedDesc);

      // 4) Standalone path: beginRenderPass throw still clears attachment views.
      const beginThrowCtx = {
        ...standaloneCtx,
        encoder: {
          beginRenderPass: (desc: GPURenderPassDescriptor) => {
            capturedDesc = desc;
            throw new Error('injected beginRenderPass failure');
          },
        } as unknown as GPUCommandEncoder,
      } as unknown as FrameContext;

      expect(() => pass.encode(beginThrowCtx)).toThrow('injected beginRenderPass failure');
      assertViewsCleared(capturedDesc);

      // 5) Partial/non-finite targets.internalWidth/Height fall back independently to ctx.width/height.
      const fallbackViewports: number[][] = [];
      const fallbackScissors: number[][] = [];
      const partialTargetsCtx = {
        ...baseCtx,
        width: 1280,
        height: 720,
        targets: { internalWidth: Number.NaN, internalHeight: 0 },
        sharedColorPass: {
          hasDepth: true,
          encoder: {
            setViewport(...args: number[]) {
              fallbackViewports.push(args);
            },
            setScissorRect(...args: number[]) {
              fallbackScissors.push(args);
            },
            setPipeline() {},
            setBindGroup() {},
            setVertexBuffer() {},
            setIndexBuffer() {},
            drawIndexed() {},
          },
        },
      } as unknown as FrameContext & HifiFrameContext;

      pass.encode(partialTargetsCtx);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(fallbackViewports).toEqual([[0, 0, 1280, 720, 0, 1]]);
      expect(fallbackScissors).toEqual([[0, 0, 1280, 720]]);

      // 6) WGSL guards against pow(0) UB, zero-length normal/sunDir, partial internalSize, fragment discard,
      // and packs f16 varyings/shading conditionally without changing f32 baseline parity (#736).
      expect(FAUNA_SHADER_WGSL).toContain('sunLenSq > 1e-12');
      expect(FAUNA_SHADER_WGSL).toContain('nLenSq > 1e-12');
      expect(FAUNA_SHADER_WGSL).toContain('approxDistSq > fadeStart * fadeStart');
      expect(FAUNA_SHADER_WGSL).toContain('let invR = 1.0 / max(1000.0, frame.ring.x);');
      expect(FAUNA_SHADER_WGSL).toContain('normRough: fvec4');
      expect(FAUNA_SHADER_WGSL).toContain('albedoGlow: fvec4');
      expect(FAUNA_SHADER_WGSL).toContain(
        'frame.internalSize.x > 0.5 && frame.internalSize.y > 0.5',
      );
      expect(FAUNA_SHADER_WGSL).toContain('let fresnel = omv * omv * omv;');
      expect(FAUNA_SHADER_WGSL).toContain('if (distFade <= 0.01)');
      expect(FAUNA_SHADER_WGSL).toContain('ambientSampleParams.x > 0.0');
      expect(FAUNA_SHADER_WGSL).toContain('rawNdotL > -0.35');
      expect(FAUNA_SHADER_WGSL).not.toContain('discard;');
      expect(FAUNA_SHADER_WGSL).not.toContain(
        'pow(clamp(1.0 - max(dot(N, V), 0.0), 0.0, 1.0), 3.0)',
      );
      expect(FAUNA_SHADER_WGSL.startsWith('alias ff16 = f32;')).toBe(true);
      expect(FAUNA_SHADER_WGSL).not.toContain('enable f16;');

      const f16Shader = buildFaunaShaderWgsl(true);
      expect(f16Shader.startsWith('enable f16;\nalias ff16 = f16;')).toBe(true);
      expect(f16Shader).toContain('alias fvec4 = vec4<f16>;');

      // 6b) FaunaPass.init() activates enable f16; only when device.features.has('shader-f16').
      const shaderCodes: string[] = [];
      const f16Device = {
        ...mockDevice,
        features: new Set(['shader-f16']),
        createShaderModule(desc: GPUShaderModuleDescriptor) {
          shaderCodes.push(desc.code);
          return {};
        },
      } as unknown as GPUDevice;
      const f16Pass = new FaunaPass();
      await f16Pass.init(f16Device, small);
      expect(shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);
      f16Pass.destroy();

      pass.destroy();

      // 7) Sync createRenderPipeline fallback + lost-device destroy() resilience.
      let syncPipelineCalls = 0;
      let faunaBuffersDestroyed = 0;
      const syncDevice = {
        ...mockDevice,
        createRenderPipelineAsync: undefined,
        createRenderPipeline() {
          syncPipelineCalls++;
          return {} as GPURenderPipeline;
        },
        createBuffer(desc: GPUBufferDescriptor) {
          const isFauna = typeof desc.label === 'string' && desc.label.startsWith('fauna-');
          return {
            destroy() {
              if (isFauna) {
                faunaBuffersDestroyed++;
                if (desc.label === 'fauna-vertices') {
                  throw new Error('injected lost-device buffer destroy failure');
                }
              }
            },
          } as unknown as GPUBuffer;
        },
      } as unknown as GPUDevice;

      const syncPass = new FaunaPass();
      await syncPass.init(syncDevice, small);
      expect(syncPipelineCalls).toBeGreaterThanOrEqual(1);
      expect(() => syncPass.destroy()).not.toThrow();
      expect(faunaBuffersDestroyed).toBe(5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('caches fauna-params writes when inputs match and re-uploads after destroy()->re-init()', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      RENDER_ATTACHMENT: 0x10,
    });

    const paramsWrites: number[] = [];
    const makeDevice = () =>
      ({
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: (desc: GPUBufferDescriptor) => ({ label: desc.label ?? '', destroy() {} }),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        queue: {
          writeBuffer(buf: { label?: string }) {
            if (buf.label === 'fauna-params') {
              paramsWrites.push(1);
            }
          },
          writeTexture() {},
        },
      }) as unknown as GPUDevice;

    try {
      const dev1 = makeDevice();
      const pass = new FaunaPass();
      await pass.init(dev1, small);
      const cam = { ts0: 10, s: 0, u: 0, h: 10 };
      pass.setFaunaBatch(
        buildFaunaBatchFromItems('params-cache-test', [
          { ts0: 10, s: 18, u: 2, h: 10, yawRad: 0, speedMps: 3, bodyPlan: 'grazer' },
        ]),
      );

      const noopEnc = {
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed() {},
        end() {},
      } as unknown as GPURenderPassEncoder;
      const ctx = {
        width: 1280,
        height: 720,
        timeS: 4.5,
        view: { ...cam, yaw: 0, pitch: 0 },
        origin: cam,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        encoder: { beginRenderPass: () => noopEnc } as unknown as GPUCommandEncoder,
        sharedColorPass: { encoder: noopEnc, hasDepth: true },
      } as unknown as FrameContext;

      pass.encode(ctx);
      expect(paramsWrites.length).toBe(1);

      // Identical frame parameters must skip redundant fauna-params queue.writeBuffer.
      pass.encode(ctx);
      expect(paramsWrites.length).toBe(1);

      // Changing draw distance or reduced-motion invalidates cached params once.
      pass.setDrawDistanceM(260);
      pass.encode(ctx);
      expect(paramsWrites.length).toBe(2);

      pass.setReducedMotion(true);
      pass.encode(ctx);
      expect(paramsWrites.length).toBe(3);
      pass.encode(ctx);
      expect(paramsWrites.length).toBe(3);

      // Under reducedMotion, advancing timeS keeps animTime frozen at 0 (zero-byte upload).
      const pausedCtx = { ...ctx, timeS: 0.1 } as unknown as FrameContext;
      pass.encode(pausedCtx);
      expect(paramsWrites.length).toBe(3);

      // With motion enabled again, a paused clock at a non-exact f32 time (0.1 s) uploads once then hits cache.
      pass.setReducedMotion(false);
      pass.encode(pausedCtx);
      expect(paramsWrites.length).toBe(4);
      pass.encode(pausedCtx);
      pass.encode(pausedCtx);
      expect(paramsWrites.length).toBe(4);

      // destroy()->init() resets cache so identical params re-upload to fresh buffer.
      pass.destroy();
      const dev2 = makeDevice();
      await pass.init(dev2, small);
      pass.encode(ctx);
      expect(paramsWrites.length).toBe(5);

      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('builds organic multi-LOD silhouettes within Metal 3 VRAM budget and includes spine/wing articulation & twilight bioluminescence', () => {
    const atlas = buildAllFaunaMeshes();
    const totalVram = atlas.vertices.byteLength + atlas.indices.byteLength;
    expect(totalVram).toBeLessThan(1024 * 1024);
    for (const r of atlas.ranges) {
      expect(r.indexCount / 3).toBeGreaterThanOrEqual(1200);
      expect(r.indexCount / 3).toBeLessThanOrEqual(2800);
    }

    expect(FAUNA_SHADER_WGSL).toContain('let spineWave = sin(phase - p.x * 3.4);');
    expect(FAUNA_SHADER_WGSL).toContain('let wingPhase = phase - span * 0.72;');
    expect(FAUNA_SHADER_WGSL).toContain(
      'let twilight = clamp(ff16(1.0) - sunVisH * smoothstep(ff16(-0.02), ff16(0.24), L.z), ff16(0.0), ff16(1.0));',
    );
    expect(FAUNA_SHADER_WGSL).toContain('let bioEmissive =');
    expect(FAUNA_SHADER_WGSL).toContain('let subsurface =');
    expect(FAUNA_SHADER_WGSL).toContain('let sunRim =');
    expect(FAUNA_SHADER_WGSL).toContain('let hdrScale =');
    expect(FAUNA_SHADER_F16_WGSL).toContain('enable f16;');
    expect(FAUNA_SHADER_F16_WGSL).toContain('alias ff16 = f16;');
    expect(FAUNA_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(FAUNA_SHADER_F16_WGSL).not.toMatch(/\bpow\s*\(/);
    // #5648: derivative-TBN skin sampling uses uniform-safe `dpdx`/`dpdy` + `textureSampleGrad`
    // inside `if (!FAUNA_IS_FAR)` (never raw `textureSample` on faunaSkin textures).
    expect(FAUNA_SHADER_WGSL).toContain('perturbFaunaNormal(');
    expect(FAUNA_SHADER_WGSL).toContain('textureSampleGrad(');
    expect(FAUNA_SHADER_WGSL).not.toMatch(/\btextureSample\s*\(\s*faunaSkin/);
    expect(FAUNA_SHADER_F16_WGSL).toContain('textureSampleGrad(');
  });

  it('exposes usingF16/reducedMotion telemetry, applies scaled viewports on standalone passes, and guards missing resources', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      VERTEX: 0x20,
      INDEX: 0x10,
      UNIFORM: 0x40,
      STORAGE: 0x80,
      COPY_DST: 0x08,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_DST: 0x02,
      TEXTURE_BINDING: 0x04,
      RENDER_ATTACHMENT: 0x10,
    });

    const viewports: Array<[number, number, number, number]> = [];
    const scissors: Array<[number, number, number, number]> = [];
    let shaderCode = '';
    const makeDevice = (hasF16: boolean) =>
      ({
        features: new Set(hasF16 ? ['shader-f16'] : []),
        createShaderModule: (desc: { code: string }) => {
          shaderCode = desc.code;
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: async () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {}, writeTexture() {} },
      }) as unknown as GPUDevice;

    try {
      const pass = new FaunaPass({ reducedMotion: true });
      expect(pass.reducedMotion).toBe(true);
      expect(pass.usingF16).toBe(false);

      await pass.init(makeDevice(true), small);
      expect(pass.usingF16).toBe(true);
      expect(shaderCode).toContain('enable f16;');

      const cam = { ts0: 10, s: 0, u: 0, h: 10 };
      pass.setFaunaBatch(
        buildFaunaBatchFromItems('standalone-vp', [
          { ts0: 10, s: 18, u: 2, h: 10, yawRad: 0, speedMps: 3, bodyPlan: 'glider' },
        ]),
      );

      const recEnc = {
        setViewport(x: number, y: number, w: number, h: number) {
          viewports.push([x, y, w, h]);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          scissors.push([x, y, w, h]);
        },
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed() {},
        end() {},
      } as unknown as GPURenderPassEncoder;

      // Standalone pass under HiFi-TAA dynamic resolution (prepassRan: true forces standalone writable-depth pass).
      const scaledCtx = {
        width: 1920,
        height: 1080,
        timeS: 2.0,
        ring: small,
        view: { ...cam, yaw: 0, pitch: 0 },
        origin: cam,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        encoder: { beginRenderPass: () => recEnc } as unknown as GPUCommandEncoder,
        sharedColorPass: { encoder: recEnc, hasDepth: true },
        prepassRan: true,
        targets: { internalWidth: 1440, internalHeight: 810 },
      } as unknown as HifiFrameContext;

      pass.encode(scaledCtx);
      expect(pass.stats.lastCoalesced).toBe(false);
      expect(pass.stats.lastDrawCalls).toBe(1);
      expect(viewports).toEqual([[0, 0, 1440, 810]]);
      expect(scissors).toEqual([[0, 0, 1440, 810]]);

      // Defensive skip when frameUniforms or standalone depthView is missing.
      pass.encode({ ...scaledCtx, frameUniforms: undefined as unknown as GPUBuffer });
      expect(pass.stats.lastDrawCalls).toBe(0);
      pass.encode({ ...scaledCtx, depthView: undefined as unknown as GPUTextureView });
      expect(pass.stats.lastDrawCalls).toBe(0);

      pass.destroy();
      expect(pass.usingF16).toBe(false);
      await pass.init(makeDevice(false), small);
      expect(pass.usingF16).toBe(false);
      expect(shaderCode).not.toContain('enable f16;');
      pass.setReducedMotion(false);
      expect(pass.reducedMotion).toBe(false);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
