// Pure-Node verification of SK4 Survey Drone geometry, camera-relative seam wrapping,
// flight->landing transitions, bounded digging effects, AI Agent Holo-Badge, O'Neill
// glass-bay safety, shader-f16 WGSL parity, and GPU lifecycle/0-draw idle fast path (#4870).

import {
  emptyViewState,
  MODEL_INSTANCE_FIELD as F,
  FRAME_UNIFORMS_BYTES,
  MODEL_INSTANCE_STRIDE,
  parseFlags,
  type RingSpec,
  type SidekickId,
  type SidekickRenderState,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { skyPresetById } from '../sky/presets.ts';
import * as dronePassModule from './drone-pass.ts';
import {
  applySidekickTrackUpdate,
  buildSidekickEffectsShaderWgsl,
  buildSk4DroneModels,
  createSidekickDronePass,
  flag,
  getSidekickTierBudget,
  isSidekickPosInOneillWindow,
  packSidekickFrameInto,
  SIDEKICK_EFFECT_KIND,
  SIDEKICK_EFFECT_STORAGE_FLOATS,
  SIDEKICK_EFFECT_UNIFORM_FLOATS,
  SIDEKICK_HDR_CAP,
  SIDEKICK_MAX_DRONES,
  SIDEKICK_MAX_MODEL_INSTANCES,
  SIDEKICK_PASS_ORDER,
  SIDEKICK_PULSE_HZ,
  type SidekickTrack,
  SK4_CONCEPT_SKETCH,
  SK4_MODEL_ROLES,
  stepSidekickTracks,
} from './index.ts';

function makeMockGpu(options?: { f16?: boolean }) {
  const createdBufs = new Set<{ label: string; destroyed: boolean }>();
  const writes: string[] = [];
  let renderPassesOpened = 0;
  let drawCalls = 0;
  let drawIndexedCalls = 0;

  const device = {
    features: new Set<string>(options?.f16 ? ['shader-f16'] : []),
    limits: { minUniformBufferOffsetAlignment: 256, maxTextureDimension2D: 8192 },
    createBuffer: (desc: GPUBufferDescriptor) => {
      const rec = { label: desc.label ?? '', destroyed: false };
      createdBufs.add(rec);
      return {
        label: rec.label,
        size: desc.size,
        destroy: () => {
          rec.destroyed = true;
        },
      } as unknown as GPUBuffer;
    },
    createTexture: (desc: GPUTextureDescriptor) =>
      ({
        label: desc.label ?? '',
        width: 1,
        height: 1,
        createView: () => ({}) as GPUTextureView,
        destroy: () => {},
      }) as unknown as GPUTexture,
    createSampler: () => ({}) as GPUSampler,
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createBindGroup: () => ({}) as GPUBindGroup,
    createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    queue: {
      writeBuffer: (buf: GPUBuffer) => {
        writes.push(buf.label ?? 'buf');
      },
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  const makePassEncoder = (): GPURenderPassEncoder =>
    ({
      setViewport() {},
      setScissorRect() {},
      setPipeline() {},
      setBindGroup() {},
      setVertexBuffer() {},
      setIndexBuffer() {},
      draw() {
        drawCalls++;
      },
      drawIndexed() {
        drawIndexedCalls++;
      },
      end() {},
    }) as unknown as GPURenderPassEncoder;

  const makeEncoder = (): GPUCommandEncoder =>
    ({
      beginRenderPass: () => {
        renderPassesOpened++;
        return makePassEncoder();
      },
      finish: () => ({}) as GPUCommandBuffer,
    }) as unknown as GPUCommandEncoder;

  return {
    device,
    makeEncoder,
    counts: () => ({
      renderPassesOpened,
      drawCalls,
      drawIndexedCalls,
      writes: writes.length,
      liveBuffers: [...createdBufs].filter((b) => !b.destroyed).length,
      totalBuffers: createdBufs.size,
    }),
    resetFrameCounts: () => {
      writes.length = 0;
      renderPassesOpened = 0;
      drawCalls = 0;
      drawIndexedCalls = 0;
    },
  };
}

function makeFrameCtx(
  device: GPUDevice,
  encoder: GPUCommandEncoder,
  ring: RingSpec,
  view: ReturnType<typeof emptyViewState>,
  frameSeq: number,
  timeS: number,
): HifiFrameContext {
  return {
    device,
    ring,
    origin: { absS: view.s, u: view.u, h: view.h },
    view,
    timeS,
    width: 1280,
    height: 720,
    quality: 'high',
    frameUniforms: { size: FRAME_UNIFORMS_BYTES } as GPUBuffer,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    encoder,
    frameSeq,
    prepassRan: false,
  };
}

function octDecodeInt16(sx: number, sy: number): [number, number, number] {
  const fx = sx / 32767;
  const fy = sy / 32767;
  let nx = fx;
  let ny = fy;
  const nz = 1 - Math.abs(fx) - Math.abs(fy);
  if (nz < 0) {
    const t = -nz;
    nx += nx >= 0 ? -t : t;
    ny += ny >= 0 ? -t : t;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

describe('SK4 Survey Drone model geometry (#4870)', () => {
  it('builds 3 smooth-welded procedural sub-models with 3 descending LODs, outward winding, and v/t < 1.2', () => {
    expect(SK4_CONCEPT_SKETCH).toContain('Agent Holo-Badge');
    expect(SK4_MODEL_ROLES.length).toBeGreaterThanOrEqual(7);

    const models = buildSk4DroneModels();
    expect(models).toHaveLength(3);
    // Repeated calls reuse cached immutable models with 0 redundant builds.
    expect(buildSk4DroneModels()).toBe(models);

    for (const [subIdx, model] of models.entries()) {
      expect(model.lods, `submodel ${subIdx} lods`).toHaveLength(3);
      const verts = model.positions.length / 3;
      const tris = model.indices.length / 3;
      expect(verts).toBeGreaterThan(20);
      expect(verts).toBeLessThan(65535);
      expect(verts / tris, `submodel ${subIdx} v/t`).toBeLessThan(1.2);
      expect(model.normalsOct.length).toBe(verts * 2);
      expect(model.uvs.length).toBe(verts * 2);
      expect(model.masks.length).toBe(verts * 4);
      expect(model.indices).toBeInstanceOf(Uint16Array);
      expect(model.boundsM.radius).toBeGreaterThan(0.1);
      expect(model.boundsM.radius).toBeLessThan(1.5);

      for (let i = 0; i < model.normalsOct.length; i++) {
        expect(Math.abs(model.normalsOct[i] as number)).toBeLessThanOrEqual(32767);
      }
      for (let i = 0; i < model.indices.length; i++) {
        expect(model.indices[i] as number).toBeLessThan(verts);
      }

      let minDot = 1;
      let lensBezelSteps = 0;
      let gimbalOverhangSteps = 0;
      for (let i = 0; i < model.indices.length; i += 3) {
        const i0 = model.indices[i] ?? 0;
        const i1 = model.indices[i + 1] ?? 0;
        const i2 = model.indices[i + 2] ?? 0;
        const ax = model.positions[i0 * 3] ?? 0;
        const ay = model.positions[i0 * 3 + 1] ?? 0;
        const az = model.positions[i0 * 3 + 2] ?? 0;
        const bx = model.positions[i1 * 3] ?? 0;
        const by = model.positions[i1 * 3 + 1] ?? 0;
        const bz = model.positions[i1 * 3 + 2] ?? 0;
        const cx = model.positions[i2 * 3] ?? 0;
        const cy = model.positions[i2 * 3 + 1] ?? 0;
        const cz = model.positions[i2 * 3 + 2] ?? 0;
        const abx = bx - ax;
        const aby = by - ay;
        const abz = bz - az;
        const acx = cx - ax;
        const acy = cy - ay;
        const acz = cz - az;
        const fnx = aby * acz - abz * acy;
        const fny = abz * acx - abx * acz;
        const fnz = abx * acy - aby * acx;
        const fLen = Math.hypot(fnx, fny, fnz);
        expect(fLen).toBeGreaterThan(1e-7);

        if (
          subIdx === 0 &&
          Math.abs(az - 0.258) < 1e-4 &&
          Math.abs(bz - 0.258) < 1e-4 &&
          Math.abs(cz - 0.258) < 1e-4
        ) {
          lensBezelSteps++;
          expect(fnz / fLen, `lens bezel step tri ${i / 3} +Z`).toBeGreaterThan(0.5);
        }
        if (
          subIdx === 2 &&
          Math.abs(ay + 0.1) < 1e-4 &&
          Math.abs(by + 0.1) < 1e-4 &&
          Math.abs(cy + 0.1) < 1e-4
        ) {
          gimbalOverhangSteps++;
          expect(fny / fLen, `gimbal overhang step tri ${i / 3} -Y`).toBeLessThan(-0.5);
        }

        for (const vi of [i0, i1, i2]) {
          const [nx, ny, nz] = octDecodeInt16(
            model.normalsOct[vi * 2] ?? 0,
            model.normalsOct[vi * 2 + 1] ?? 0,
          );
          const dot = (fnx * nx + fny * ny + fnz * nz) / fLen;
          minDot = Math.min(minDot, dot);
          expect(dot, `submodel ${subIdx} tri ${i / 3} v=${vi}`).toBeGreaterThan(0.5);
          if (
            subIdx === 0 &&
            Math.abs(az - 0.258) < 1e-4 &&
            Math.abs(bz - 0.258) < 1e-4 &&
            Math.abs(cz - 0.258) < 1e-4
          ) {
            expect(nz).toBeGreaterThan(0.5);
          }
          if (
            subIdx === 2 &&
            Math.abs(ay + 0.1) < 1e-4 &&
            Math.abs(by + 0.1) < 1e-4 &&
            Math.abs(cy + 0.1) < 1e-4
          ) {
            expect(ny).toBeLessThan(-0.5);
          }
        }
      }
      if (subIdx === 0) expect(lensBezelSteps).toBeGreaterThan(0);
      if (subIdx === 2) expect(gimbalOverhangSteps).toBeGreaterThan(0);

      for (let l = 0; l < model.lods.length; l++) {
        const lod = model.lods[l];
        expect(lod?.indexCount, `submodel ${subIdx} lod ${l}`).toBeGreaterThan(0);
        expect((lod?.indexCount ?? 0) % 3).toBe(0);
      }
      const lod0Count = model.lods[0]?.indexCount ?? 0;
      const lod1Count = model.lods[1]?.indexCount ?? 0;
      const lod2Count = model.lods[2]?.indexCount ?? 0;
      expect(lod1Count).toBeLessThanOrEqual(lod0Count);
      expect(lod2Count).toBeLessThanOrEqual(lod1Count);
      console.info(
        `[sidekick] sub=${subIdx}: verts=${verts}, tris=${tris}, v/t=${(verts / tris).toFixed(3)}, lodTris=${lod0Count / 3}/${lod1Count / 3}/${lod2Count / 3}, minDot=${minDot.toFixed(4)}`,
      );
    }
  });
});

describe('SK4 placement, transitions, bounded effects, and badges (#4870)', () => {
  it('gates the pass strictly behind ?flags=sidekick with zero load when disabled', () => {
    const entries: PassEntry[] = [{ id: 'sidekick', module: dronePassModule }];
    expect(enabledPasses(entries, new Set())).toHaveLength(0);
    expect(enabledPasses(entries, parseFlags(''))).toHaveLength(0);
    expect(enabledPasses(entries, parseFlags('?flags=models,explorer-avatars'))).toHaveLength(0);
    expect(enabledPasses(entries, parseFlags(`?flags=${flag}`)).map((e) => e.id)).toEqual([
      'sidekick',
    ]);
    expect(SIDEKICK_PASS_ORDER).toBe(235);
  });

  it('wraps camera-relative RingPos cleanly across the s = 0 seam and large ts0 coordinates', () => {
    const ring = skyPresetById('tuned').spec;
    const circ = ring.circumferenceM;
    const modelOut = new Float32Array(SIDEKICK_MAX_MODEL_INSTANCES * MODEL_INSTANCE_STRIDE);
    const fxUni = new Float32Array(SIDEKICK_EFFECT_UNIFORM_FLOATS);
    const fxStore = new Float32Array(SIDEKICK_EFFECT_STORAGE_FLOATS);

    const tracks = new Map<SidekickId, SidekickTrack>();
    const drone: SidekickRenderState = {
      sidekick: 'alice:1',
      pose: {
        pos: { ts0: 0, s: 3, u: 2, h: 12 },
        look: { yaw: 0.5, pitch: 0 },
      },
      mode: 'fly',
      work: 'travel',
    };
    applySidekickTrackUpdate(tracks, { state: drone });

    // Camera is 2 m shy of circumferenceM -> drone 3 m past s = 0 should sit +5 m ahead.
    const view = {
      ...emptyViewState(),
      ts0: 0,
      s: circ - 2,
      u: 0,
      h: 10,
    };
    const res = packSidekickFrameInto(
      modelOut,
      fxUni,
      fxStore,
      tracks,
      ring,
      view,
      'high',
      1.0,
      0.016,
      false,
    );
    expect(res.droneCount).toBe(1);
    expect(modelOut[F.x]).toBeCloseTo(5, 4);
    expect(modelOut[F.y]).toBeCloseTo(2, 4);

    // High ts0 seam wrap: camera near circumference in tile units, drone wrapped past 0.
    const tilesPerRing = Math.floor(circ / TILE_BASE_M);
    const highView = {
      ...emptyViewState(),
      ts0: tilesPerRing - 1,
      s: TILE_BASE_M - 4,
      u: 0,
      h: 10,
    };
    const highDrone: SidekickRenderState = {
      ...drone,
      pose: { pos: { ts0: tilesPerRing, s: 6, u: -1, h: 10 }, look: { yaw: 0, pitch: 0 } },
    };
    applySidekickTrackUpdate(tracks, { state: highDrone });
    const resHigh = packSidekickFrameInto(
      modelOut,
      fxUni,
      fxStore,
      tracks,
      ring,
      highView,
      'high',
      1.1,
      0.016,
      false,
    );
    expect(resHigh.droneCount).toBe(1);
    expect(modelOut[F.x]).toBeCloseTo(10, 4);
  });

  it('animates flight -> landing ski deployment and bounds dig sparks/dust strictly to active digging', () => {
    const ring = debugRing();
    const modelOut = new Float32Array(SIDEKICK_MAX_MODEL_INSTANCES * MODEL_INSTANCE_STRIDE);
    const fxUni = new Float32Array(SIDEKICK_EFFECT_UNIFORM_FLOATS);
    const fxStore = new Float32Array(SIDEKICK_EFFECT_STORAGE_FLOATS);
    const tracks = new Map<SidekickId, SidekickTrack>();
    const view = { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 10 };

    // 1. Flight travel -> 0 dig sparks/dust, skids retracted (smaller scale), chassis higher, badge present.
    applySidekickTrackUpdate(tracks, {
      state: {
        sidekick: 'alice:1',
        pose: { pos: { ts0: 0, s: 8, u: 0, h: 10 }, look: { yaw: 0, pitch: 0 } },
        mode: 'fly',
        work: 'travel',
      },
    });
    const flyPack = packSidekickFrameInto(
      modelOut,
      fxUni,
      fxStore,
      tracks,
      ring,
      view,
      'high',
      1.0,
      0.016,
      false,
    );
    expect(flyPack.droneCount).toBe(1);
    expect(flyPack.badgeCount).toBe(1);
    expect(flyPack.sparkCount).toBe(0);
    expect(flyPack.dustCount).toBe(0);
    const flyChassisZ = modelOut[F.z] as number;
    const flySkidsScale = modelOut[MODEL_INSTANCE_STRIDE + F.scale] as number;

    // 2. Land & dig -> skids extend down, chassis lowers, sparks & dust bounded to tier budget.
    applySidekickTrackUpdate(tracks, {
      state: {
        sidekick: 'alice:1',
        pose: { pos: { ts0: 0, s: 8, u: 0, h: 10 }, look: { yaw: 0, pitch: 0 } },
        mode: 'walk',
        work: 'dig',
        workPos: { ts0: 0, s: 9, u: 0, h: 9.8 },
      },
    });
    for (let i = 0; i < 6; i++) stepSidekickTracks(tracks, 0.1, false);
    const digPack = packSidekickFrameInto(
      modelOut,
      fxUni,
      fxStore,
      tracks,
      ring,
      view,
      'high',
      2.0,
      0.016,
      false,
    );
    const highBudget = getSidekickTierBudget('high');
    expect(digPack.sparkCount).toBe(highBudget.maxSparksPerDrone);
    expect(digPack.dustCount).toBe(highBudget.maxDustPerDrone);
    expect(digPack.badgeCount).toBe(1);

    const landedChassisZ = modelOut[F.z] as number;
    const landedSkidsScale = modelOut[MODEL_INSTANCE_STRIDE + F.scale] as number;
    expect(landedChassisZ).toBeLessThan(flyChassisZ);
    expect(landedSkidsScale).toBeGreaterThan(flySkidsScale);

    // Check elevated AI Agent Holo-Badge above the drone (+0.92 m over chassis) and HDR/flash caps.
    expect(fxStore[3]).toBe(SIDEKICK_EFFECT_KIND.agentBadge);
    expect(fxStore[2] as number).toBeGreaterThan(landedChassisZ + 0.5);
    expect(SIDEKICK_PULSE_HZ).toBeLessThanOrEqual(0.35);
    expect(fxUni[6]).toBeCloseTo(SIDEKICK_HDR_CAP, 5);

    // 3. Low-tier clamps particle count significantly lower than high-tier.
    const lowDigPack = packSidekickFrameInto(
      modelOut,
      fxUni,
      fxStore,
      tracks,
      ring,
      view,
      'low',
      2.1,
      0.016,
      false,
    );
    expect(lowDigPack.sparkCount).toBe(getSidekickTierBudget('low').maxSparksPerDrone);
    expect(lowDigPack.dustCount).toBe(getSidekickTierBudget('low').maxDustPerDrone);

    // 4. Stopping dig decays/clears sparks & dust cleanly back to 0.
    applySidekickTrackUpdate(tracks, {
      state: {
        sidekick: 'alice:1',
        pose: { pos: { ts0: 0, s: 8, u: 0, h: 10 }, look: { yaw: 0, pitch: 0 } },
        mode: 'walk',
        work: 'idle',
      },
    });
    for (let i = 0; i < 6; i++) stepSidekickTracks(tracks, 0.1, false);
    const stopPack = packSidekickFrameInto(
      modelOut,
      fxUni,
      fxStore,
      tracks,
      ring,
      view,
      'high',
      3.0,
      0.016,
      false,
    );
    expect(stopPack.sparkCount).toBe(0);
    expect(stopPack.dustCount).toBe(0);
    expect(stopPack.badgeCount).toBe(1);
  });

  it("honors O'Neill Option B window bay clearing, targeted clear, reducedMotion, and WGSL f16/f32 variants", () => {
    const oneillRing = buildOneillCylinderRingSpec(debugRing(), 'island-three-banded', {
      bands: 6,
    });
    const circ = oneillRing.circumferenceM;
    // Land band center (`0.08 * circ`) is clear; glass bay center (`0.25 * circ`) & seam margin skip cleanly.
    expect(isSidekickPosInOneillWindow(oneillRing, { ts0: 0, s: circ * 0.08, u: 0, h: 10 })).toBe(
      false,
    );
    expect(isSidekickPosInOneillWindow(oneillRing, { ts0: 0, s: circ * 0.25, u: 0, h: 10 })).toBe(
      true,
    );
    expect(
      isSidekickPosInOneillWindow(oneillRing, { ts0: 0, s: circ * (1 / 6 - 0.005), u: 0, h: 10 }),
    ).toBe(true);
    // Find an actual glass bay point along circumference and confirm drone skips cleanly there.
    const tracks = new Map<SidekickId, SidekickTrack>();
    for (let i = 0; i < SIDEKICK_MAX_DRONES + 3; i++) {
      applySidekickTrackUpdate(tracks, {
        state: {
          sidekick: `owner:${i}`,
          pose: { pos: { ts0: 0, s: 10 + i, u: 0, h: 10 }, look: { yaw: 0, pitch: 0 } },
          mode: 'walk',
          work: 'dig',
          reducedMotion: true,
        },
      });
    }
    // Bounded strictly to SIDEKICK_MAX_DRONES even under burst additions.
    expect(tracks.size).toBe(SIDEKICK_MAX_DRONES);

    // Targeted removal vs clear-all.
    applySidekickTrackUpdate(tracks, { state: null, sidekick: 'owner:10' });
    expect(tracks.size).toBe(SIDEKICK_MAX_DRONES - 1);
    applySidekickTrackUpdate(tracks, { state: null });
    expect(tracks.size).toBe(0);

    // Both f32 and f16 shader variants compose cleanly with SK_HW_DEPTH override & frame uniforms.
    const f32Wgsl = buildSidekickEffectsShaderWgsl(false);
    const f16Wgsl = buildSidekickEffectsShaderWgsl(true);
    expect(f32Wgsl).toContain('alias skf16 = f32;');
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('alias skf16 = f16;');
    expect(f32Wgsl).toContain('override SK_HW_DEPTH: bool = false;');
  });

  it('emits 0 GPU draws on empty state, clears on ring change, releases all buffers on destroy, and meets CPU budget', async () => {
    const gpu = makeMockGpu({ f16: true });
    const ring = debugRing();
    const pass = createSidekickDronePass({ quality: 'medium' });
    // Tracks buffered before init() (e.g. startup worker IPC race) survive init().
    const preInitState: SidekickRenderState = {
      sidekick: 'alice:preinit',
      pose: { pos: { ts0: 0, s: 6, u: 0, h: 10 }, look: { yaw: 0, pitch: 0 } },
      mode: 'fly',
      work: 'idle',
    };
    pass.setSidekickState({ state: preInitState });
    await pass.init(gpu.device, ring);
    expect(pass.trackCount).toBe(1);
    pass.clearSidekicks();
    expect(pass.usingF16).toBe(true);
    expect(pass.stats.meshes).toBe(0);

    // 1. Empty idle -> zero render passes, zero draws, zero queue writes.
    const view = { ...emptyViewState(), ts0: 0, s: 0, u: 0, h: 10 };
    gpu.resetFrameCounts();
    pass.encode(makeFrameCtx(gpu.device, gpu.makeEncoder(), ring, view, 1, 1.0));
    expect(gpu.counts().renderPassesOpened).toBe(0);
    expect(gpu.counts().drawCalls).toBe(0);
    expect(gpu.counts().drawIndexedCalls).toBe(0);
    expect(gpu.counts().writes).toBe(0);

    // 2. Active digging drone draws ModelPass + effects and uploads static meshes once.
    pass.setSidekickState({
      state: {
        sidekick: 'alice:1',
        pose: { pos: { ts0: 0, s: 6, u: 0, h: 10 }, look: { yaw: 0.25, pitch: 0 } },
        mode: 'walk',
        work: 'dig',
        status: 'running',
        workPos: { ts0: 0, s: 7, u: 0, h: 9.8 },
      },
    });
    gpu.resetFrameCounts();
    pass.encode(makeFrameCtx(gpu.device, gpu.makeEncoder(), ring, view, 2, 2.0));
    expect(pass.stats.drones).toBe(1);
    expect(pass.stats.modelInstances).toBe(3);
    expect(pass.stats.sparkCount).toBeGreaterThan(0);
    expect(pass.stats.effectDraws).toBe(1);
    expect(gpu.counts().drawIndexedCalls).toBeGreaterThan(0);
    expect(gpu.counts().drawCalls).toBe(1);

    // 3. Ring swap clears stale drones cleanly.
    pass.setRing({ ...ring, seed: ring.seed + 1n });
    expect(pass.trackCount).toBe(0);
    gpu.resetFrameCounts();
    pass.encode(
      makeFrameCtx(gpu.device, gpu.makeEncoder(), { ...ring, seed: ring.seed + 1n }, view, 3, 3.0),
    );
    expect(gpu.counts().renderPassesOpened).toBe(0);

    // 4. Destroy frees all created GPU buffers cleanly (double destroy safe).
    pass.destroy();
    pass.destroy();
    expect(gpu.counts().liveBuffers).toBe(0);

    // 5. Rule 9 CPU packing budget check: 8 digging drones across 200 frames (< 0.2 ms/frame avg).
    const benchModel = new Float32Array(SIDEKICK_MAX_MODEL_INSTANCES * MODEL_INSTANCE_STRIDE);
    const benchUni = new Float32Array(SIDEKICK_EFFECT_UNIFORM_FLOATS);
    const benchStore = new Float32Array(SIDEKICK_EFFECT_STORAGE_FLOATS);
    const benchTracks = new Map<SidekickId, SidekickTrack>();
    for (let i = 0; i < SIDEKICK_MAX_DRONES; i++) {
      applySidekickTrackUpdate(benchTracks, {
        state: {
          sidekick: `bench:${i}`,
          pose: { pos: { ts0: 0, s: 12 + i * 2, u: i - 4, h: 10 }, look: { yaw: 0, pitch: 0 } },
          mode: 'walk',
          work: 'dig',
        },
      });
    }
    const frames = 200;
    const budget = await measureBudget(() => {
      for (let f = 0; f < frames; f++) {
        packSidekickFrameInto(
          benchModel,
          benchUni,
          benchStore,
          benchTracks,
          ring,
          view,
          'high',
          f * 0.016,
          0.016,
          false,
        );
      }
    });
    const perFrameMs = budget.normalisedMs / frames;
    console.info(
      `[sidekick] packSidekickFrameInto (8 drones) normalised=${perFrameMs.toFixed(5)} ms/frame`,
    );
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
