import type { FrameContext, RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { TELEPORT_RESET_M } from '../frame/hifi-hooks.ts';
import {
  computeFroxelCamDeltaM,
  computeFroxelTemporalStep,
  DEFAULT_VOLUMETRIC_FROXEL_H,
  DEFAULT_VOLUMETRIC_FROXEL_W,
  evalCloudShadowCpu,
  FROXEL_TELEPORT_RESET_M,
  type FroxelCamPose,
  FroxelVolumeManager,
  haltonFroxelJitter,
  packFroxelVolumetricUniforms,
  reprojectFroxelPointCpu,
  setIdentityMat4,
} from './froxel-temporal.ts';
import { HIFI_ATMOS_QUALITY_SETTINGS } from './tiers.ts';

function makePerspectiveMat4(fovYRad: number, aspect: number, nearM: number): Float32Array {
  // Matches typical reversed-Z camera matrix used in FrameUniforms.
  const f = 1 / Math.tan(0.5 * fovYRad);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[11] = -1;
  m[14] = nearM;
  return m;
}

function makeMockGpu() {
  const createdTextures: Array<{ label?: string; size?: unknown }> = [];
  const createdBuffers: Array<{ label?: string; size?: number }> = [];
  let bindGroupCount = 0;
  let writeBufferCount = 0;
  let compileCount = 0;

  const device = {
    createBindGroupLayout: ({ label }: { label?: string }) => ({ label }),
    createPipelineLayout: ({ bindGroupLayouts }: { bindGroupLayouts: unknown[] }) => ({
      bindGroupLayouts,
    }),
    createBuffer: (desc: { label?: string; size?: number }) => {
      createdBuffers.push(desc);
      return { label: desc.label, size: desc.size, destroy: vi.fn() };
    },
    createTexture: (desc: { label?: string; size?: unknown }) => {
      createdTextures.push(desc);
      const views: Array<{ label?: string }> = [];
      return {
        label: desc.label,
        createView: () => {
          const v = { label: `${desc.label ?? 'tex'}:view:${views.length}` };
          views.push(v);
          return v;
        },
        destroy: vi.fn(),
      };
    },
    createBindGroup: ({ label }: { label?: string }) => {
      bindGroupCount += 1;
      return { id: bindGroupCount, label };
    },
    createComputePipeline: ({ label }: { label?: string }) => {
      compileCount += 1;
      return { id: compileCount, label };
    },
    queue: {
      writeBuffer: () => {
        writeBufferCount += 1;
      },
      writeTexture: vi.fn(),
    },
  } as unknown as GPUDevice;

  return {
    device,
    createdTextures,
    createdBuffers,
    getBindGroupCount: () => bindGroupCount,
    getWriteBufferCount: () => writeBufferCount,
    getCompileCount: () => compileCount,
  };
}

const TEST_RING = {
  circumferenceM: 1_000_000,
  radiusM: 159_155,
  widthM: 20_000,
} as RingSpec;

function makeCtx(
  pose: Partial<FroxelCamPose> & { cloudShadowView?: GPUTextureView },
): FrameContext {
  return {
    view: {
      ts0: pose.ts0 ?? 0,
      s: pose.s ?? 100,
      u: pose.u ?? 0,
      h: pose.h ?? 200,
      yaw: pose.yaw ?? 0,
      pitch: pose.pitch ?? 0,
    },
    ...(pose.cloudShadowView ? { cloudShadowView: pose.cloudShadowView } : {}),
  } as unknown as FrameContext;
}

describe('froxel-temporal volumetric math & resource lifecycle (#5376)', () => {
  it('computes bounded Halton sub-slice jitter with safe fallback', () => {
    expect(haltonFroxelJitter(-1)).toBe(0.5);
    expect(haltonFroxelJitter(Number.NaN)).toBe(0.5);
    const seen = new Set<number>();
    for (let i = 0; i < 16; i++) {
      const j = haltonFroxelJitter(i);
      expect(j).toBeGreaterThanOrEqual(0.1);
      expect(j).toBeLessThanOrEqual(0.9);
      seen.add(Math.round(j * 1000));
    }
    expect(seen.size).toBe(16);
  });

  it('computes ring-wrap-safe camera deltas and cut/teleport resets', () => {
    const c = 10_000;
    const dForward = computeFroxelCamDeltaM(
      { ts0: 0, s: c - 15, u: 10, h: 100, yaw: 0, pitch: 0 },
      { ts0: 0, s: 10, u: 14, h: 95, yaw: 0, pitch: 0 },
      c,
    );
    expect(dForward[0]).toBeCloseTo(25, 5);
    expect(dForward[1]).toBeCloseTo(4, 5);
    expect(dForward[2]).toBeCloseTo(-5, 5);

    const dBackward = computeFroxelCamDeltaM(
      { ts0: 0, s: 5, u: 0, h: 100, yaw: 0, pitch: 0 },
      { ts0: 0, s: c - 10, u: 0, h: 100, yaw: 0, pitch: 0 },
      c,
    );
    expect(dBackward[0]).toBeCloseTo(-15, 5);

    const off = computeFroxelTemporalStep({
      temporalEnabled: false,
      baseBlend: 0.88,
      frameIndex: 3,
      prevPose: { ts0: 0, s: 10, u: 0, h: 100, yaw: 0, pitch: 0 },
      curPose: { ts0: 0, s: 10, u: 0, h: 100, yaw: 0, pitch: 0 },
      ringCircumferenceM: c,
      forceReset: false,
    });
    expect(off.historyReset).toBe(1);
    expect(off.effectiveBlend).toBe(0);
    expect(off.jitterPhase).toBe(0.5);

    const steady = computeFroxelTemporalStep({
      temporalEnabled: true,
      baseBlend: 0.88,
      frameIndex: 2,
      prevPose: { ts0: 0, s: 100, u: 0, h: 100, yaw: 3.1, pitch: 0 },
      curPose: { ts0: 0, s: 100, u: 0, h: 100, yaw: -3.1, pitch: 0 }, // 0.083 rad across pi wrap
      ringCircumferenceM: c,
      forceReset: false,
    });
    expect(steady.historyReset).toBe(0);
    expect(steady.effectiveBlend).toBeGreaterThan(0.6);

    expect(FROXEL_TELEPORT_RESET_M).toBe(TELEPORT_RESET_M);
    expect(FROXEL_TELEPORT_RESET_M).toBe(1000);

    // High-speed continuous flight (120 m/frame) must reproject smoothly instead of wiping history (#6280).
    const fastFlight = computeFroxelTemporalStep({
      temporalEnabled: true,
      baseBlend: 0.88,
      frameIndex: 4,
      prevPose: { ts0: 0, s: 100, u: 0, h: 100, yaw: 0, pitch: 0 },
      curPose: { ts0: 0, s: 220, u: 0, h: 100, yaw: 0, pitch: 0 },
      ringCircumferenceM: c,
      forceReset: false,
    });
    expect(fastFlight.historyReset).toBe(0);
    expect(fastFlight.effectiveBlend).toBeGreaterThan(0.2);

    const teleport = computeFroxelTemporalStep({
      temporalEnabled: true,
      baseBlend: 0.88,
      frameIndex: 4,
      prevPose: { ts0: 0, s: 100, u: 0, h: 100, yaw: 0, pitch: 0 },
      curPose: { ts0: 0, s: 1200, u: 0, h: 100, yaw: 0, pitch: 0 },
      ringCircumferenceM: c,
      forceReset: false,
    });
    expect(teleport.historyReset).toBe(1);
    expect(teleport.effectiveBlend).toBe(0);

    const rapidCut = computeFroxelTemporalStep({
      temporalEnabled: true,
      baseBlend: 0.88,
      frameIndex: 5,
      prevPose: { ts0: 0, s: 100, u: 0, h: 100, yaw: 0, pitch: 0 },
      curPose: { ts0: 0, s: 100, u: 0, h: 100, yaw: 1.2, pitch: 0 },
      ringCircumferenceM: c,
      forceReset: false,
    });
    expect(rapidCut.historyReset).toBe(1);
    expect(rapidCut.effectiveBlend).toBe(0);
  });

  it('reprojects froxel sample points, clamps OOB UVs, and mirrors cloud shadows', () => {
    const proj = makePerspectiveMat4(Math.PI / 3, 16 / 9, 0.5);
    const center = reprojectFroxelPointCpu([0, 0, -500], proj, [0, 0, 0], 8000, 32);
    expect(center.valid).toBe(true);
    expect(center.uv[0]).toBeCloseTo(0.5, 4);
    expect(center.uv[1]).toBeCloseTo(0.5, 4);
    expect(center.weight).toBe(1);
    expect(center.zUv).toBeGreaterThan(0);
    expect(center.zUv).toBeLessThan(1);

    const behind = reprojectFroxelPointCpu([0, 0, 100], proj, [0, 0, 0], 8000, 32);
    expect(behind.valid).toBe(false);
    expect(behind.weight).toBe(0);

    const oob = reprojectFroxelPointCpu([10000, 0, -100], proj, [0, 0, 0], 8000, 32);
    expect(oob.valid).toBe(false);
    expect(oob.uv[0]).toBe(1);
    expect(oob.weight).toBe(0);

    const tooFar = reprojectFroxelPointCpu([0, 0, -9000], proj, [0, 0, 0], 8000, 32);
    expect(tooFar.valid).toBe(false);
    expect(tooFar.weight).toBe(0);

    const id = new Float32Array(16);
    setIdentityMat4(id, 0);
    expect(evalCloudShadowCpu([0.5, 0.5, 0], id, false, 0.08, 0.85, () => 0.1)).toBe(1);
    expect(evalCloudShadowCpu([0.5, 0.5, 0], id, true, 0.08, 0.85, () => 0.2)).toBeCloseTo(0.32, 4);
    expect(evalCloudShadowCpu([1.5, 0.5, 0], id, true, 0.08, 0.85, () => 0.0)).toBe(1);
  });

  it('keeps zero volumetric overhead when disabled and swaps ping-pong BGs with zero churn', () => {
    const gpu = makeMockGpu();
    const retire = { retire: vi.fn() };
    const cfg = HIFI_ATMOS_QUALITY_SETTINGS.hero;

    // 1. Default disabled path: 0 extra buffers, only 1 3D texture, 0 pipeline overrides.
    const baseMgr = new FroxelVolumeManager(retire, false);
    baseMgr.initResources(gpu.device, cfg);
    expect(gpu.createdBuffers.length).toBe(0);
    expect(gpu.createdTextures.length).toBe(1);
    const frameBuf = {} as GPUBuffer;
    const paramsBuf = {} as GPUBuffer;
    const sampler = {} as GPUSampler;
    const transView = {} as GPUTextureView;
    const msView = {} as GPUTextureView;

    const d0 = baseMgr.prepareBindGroupAndUniforms({
      device: gpu.device,
      frameUniforms: frameBuf,
      paramsBuffer: paramsBuf,
      sampler,
      transView,
      msView,
      ctx: makeCtx({ s: 100 }),
      ring: TEST_RING,
      cfg,
    });
    expect(d0?.pipelineOverride).toBeNull();
    expect(gpu.createdBuffers.length).toBe(0);
    expect(gpu.createdTextures.length).toBe(1);

    // 2. Volumetric mode: ping-pong allocates 2 froxels at 64x36x32 & caches both BGs cleanly.
    const volMgr = new FroxelVolumeManager(retire, true);
    volMgr.initResources(gpu.device, cfg);
    const froxMod = {} as GPUShaderModule;
    volMgr.bindVolumetricPipeline(froxMod, gpu.device.createComputePipeline({} as never));
    expect(volMgr.allocatedW).toBe(DEFAULT_VOLUMETRIC_FROXEL_W);
    expect(volMgr.allocatedH).toBe(DEFAULT_VOLUMETRIC_FROXEL_H);
    expect(volMgr.allocatedSlices).toBe(cfg.froxelSlices);

    const bgsBefore = gpu.getBindGroupCount();
    const seenOutputs = new Set<GPUTextureView | null>();
    for (let f = 0; f < 6; f++) {
      volMgr.prepareBindGroupAndUniforms({
        device: gpu.device,
        frameUniforms: frameBuf,
        paramsBuffer: paramsBuf,
        sampler,
        transView,
        msView,
        ctx: makeCtx({ s: 100 }),
        ring: TEST_RING,
        cfg,
      });
      seenOutputs.add(volMgr.outputView);
    }
    expect(seenOutputs.size).toBe(2);
    expect(gpu.getBindGroupCount() - bgsBefore).toBe(2);

    // High-speed flight step (250 m) preserves temporal reprojection without resetting history (#6280).
    const resetsBefore = volMgr.historyResets;
    volMgr.prepareBindGroupAndUniforms({
      device: gpu.device,
      frameUniforms: frameBuf,
      paramsBuffer: paramsBuf,
      sampler,
      transView,
      msView,
      ctx: makeCtx({ s: 350 }),
      ring: TEST_RING,
      cfg,
    });
    expect(volMgr.historyResets).toBe(resetsBefore);

    // Jump >= 1000 m triggers clean history reset.
    volMgr.prepareBindGroupAndUniforms({
      device: gpu.device,
      frameUniforms: frameBuf,
      paramsBuffer: paramsBuf,
      sampler,
      transView,
      msView,
      ctx: makeCtx({ s: 1500 }),
      ring: TEST_RING,
      cfg,
    });
    expect(volMgr.historyResets).toBe(resetsBefore + 1);

    const buf = new Float32Array(32);
    const prev = new Float32Array(32);
    expect(
      packFroxelVolumetricUniforms(buf, prev, false, {
        cloudMode: 2,
        cloudMatrix: null,
        cloudEdgeFade: 0.08,
        cloudShaftStrength: 0.9,
        valleyMistDensity: 0.4,
        valleyMistScaleH: 200,
        step: {
          historyReset: 0,
          effectiveBlend: 0.8,
          stepM: 0,
          angularDeltaRad: 0,
          jitterPhase: 0.5,
          camDeltaS: 0,
          camDeltaU: 0,
          camDeltaH: 0,
        },
        prevMaxDistM: 12000,
        prevDims: [64, 36, 32],
        frameIndex: 1,
      }),
    ).toBe(true);
    prev.set(buf);
    expect(buf[16]).toBe(2);

    baseMgr.destroy();
    volMgr.destroy();
  });
});
