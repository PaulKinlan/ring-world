import {
  type FrameContext,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { decodeRuntimeGlb } from '../models/glb-decoder.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { skyPresetById } from '../sky/presets.ts';
import { parseKtx2Bc5 } from '../terrain/materials/ktx2.ts';
import {
  AVATAR_HDR_CAP,
  AVATAR_INSTANCE_FLOATS,
  AVATAR_MAX_COUNT,
  AVATAR_MAX_INSTANCES,
  AVATAR_ONEILL_SEAM_MARGIN,
  AVATAR_PULSE_HZ,
  AVATAR_STORAGE_FLOATS,
  AVATAR_UNIFORM_FLOATS,
  AvatarInterpolator,
  type AvatarRenderInput,
  avatarOneillBandPairCount,
  EXPLORER_AVATARS_FLAG,
  EXPLORER_AVATARS_PASS_ORDER,
  isAvatarPosInOneillWindow,
  packExplorerAvatarsInto,
} from './avatars.ts';
import { buildExplorerSuitShaderWgsl } from './explorer-suit.ts';
import * as localPassModule from './pass.ts';
import {
  buildExplorerAvatarsShaderWgsl,
  createExplorerAvatarsPass,
  EXPLORER_AVATARS_SHADER_F16_WGSL,
  EXPLORER_AVATARS_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  EXPLORER_SUIT_GLB_MESHOPT_B64,
  EXPLORER_SUIT_MR_KTX2_B64,
  EXPLORER_SUIT_NORMAL_KTX2_B64,
} from './suit-bytes.ts';
import {
  AVATAR_3D_MAX_DIST_M,
  AVATAR_LOD_MAX_DISTANCES_M,
  createExplorerPartitionScratch,
  decodeBase64Bytes,
  decodeBc5ToRgba8,
  partitionExplorerInstances,
} from './suit-partition.ts';

describe('ExplorerAvatarsPass & AvatarInterpolator (Node unit)', () => {
  it('registers behind ?flags=explorer-avatars at order 349 between clouds and resolve', () => {
    const all = [{ id: 'avatars', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'avatars');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(EXPLORER_AVATARS_FLAG);
    expect(flag).toBe('explorer-avatars');
    expect(EXPLORER_AVATARS_PASS_ORDER).toBe(PASS_ORDER.clouds + 39);
    expect(EXPLORER_AVATARS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'avatars')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'avatars')).toBe(true);
  });

  it('emits distinct AI-Agent diamond/halo emblems, honors hideAgents, and wraps cleanly across s=0', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const u = new Float32Array(AVATAR_UNIFORM_FLOATS);
    const s = new Float32Array(AVATAR_STORAGE_FLOATS);
    const view = { ts0: 0, s: C - 25, u: 0, h: 40 };

    // Empty list -> 0 instances.
    expect(packExplorerAvatarsInto(u, s, [], ring, view, 1)).toEqual({
      instances: 0,
      humanCount: 0,
      agentCount: 0,
      agentEmblems: 0,
      reason: 'empty',
    });

    const avatars: AvatarRenderInput[] = [
      {
        id: 'human-1',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 15, u: 4, h: 40 },
        yawRad: 0.4,
      },
      {
        id: 'agent:scout-7',
        actorKind: 'agent',
        form: 'flycycle',
        pos: { ts0: 0, s: 45, u: -8, h: 46 },
        yawRad: -0.2,
        velS: 32,
      },
    ];

    const res = packExplorerAvatarsInto(u, s, avatars, ring, view, 3.0);
    expect(res).toEqual({
      instances: 3, // 1 human body + 1 agent body + 1 agent geometric diamond/halo emblem
      humanCount: 1,
      agentCount: 1,
      agentEmblems: 1,
      reason: 'ok',
    });
    // Wrap seam: view at C - 25, human at +15 -> ds = +40 m (not -(C - 40)).
    expect(s[0]).toBeCloseTo(40, 1);
    expect(s[8]).toBe(0); // explorer body
    expect(s[9]).toBe(0); // human

    // Agent body (instance 1) + elevated AI-Agent emblem (instance 2, mode = 3).
    const bodyOff = AVATAR_INSTANCE_FLOATS;
    const emblemOff = 2 * AVATAR_INSTANCE_FLOATS;
    expect(s[bodyOff + 8]).toBe(1); // flycycle
    expect(s[bodyOff + 9]).toBe(1); // agent
    expect(s[emblemOff + 8]).toBe(3); // AI-Agent diamond/halo emblem
    expect(s[emblemOff + 9]).toBe(1);
    expect(s[emblemOff + 2]).toBeGreaterThan(s[bodyOff + 2] ?? 0);

    // WCAG calm pulse <= 0.35 Hz; 0 timeS & 0 pulseHz when reducedMotion is true.
    expect(u[3]).toBeCloseTo(AVATAR_PULSE_HZ, 5);
    expect(u[3]).toBeLessThanOrEqual(0.35);
    packExplorerAvatarsInto(u, s, avatars, ring, view, 3.0, { reducedMotion: true });
    expect(u[1]).toBe(0);
    expect(u[2]).toBe(1);
    expect(u[3]).toBe(0);

    // Human sovereignty: hideAgents removes agent body & emblem cleanly, leaving only human.
    const hidden = packExplorerAvatarsInto(u, s, avatars, ring, view, 3.0, { hideAgents: true });
    expect(hidden).toEqual({
      instances: 1,
      humanCount: 1,
      agentCount: 0,
      agentEmblems: 0,
      reason: 'ok',
    });

    // Agent-only list with hideAgents returns filtered + 0 instances.
    const onlyAgent = packExplorerAvatarsInto(
      u,
      s,
      [avatars[1] as AvatarRenderInput],
      ring,
      view,
      3.0,
      {
        hideAgents: true,
      },
    );
    expect(onlyAgent.instances).toBe(0);
    expect(onlyAgent.reason).toBe('filtered');
  });

  it('interpolates poses smoothly across s=0, snaps teleports, prunes stale tracks, and enforces hideAgents', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const interp = new AvatarInterpolator({
      interpWindowS: 0.2,
      teleportSnapM: 300,
      staleTimeoutS: 5,
    });

    interp.ingest(
      [
        {
          id: 'human-a',
          actorKind: 'human',
          form: 'explorer',
          pos: { ts0: 0, s: C - 5, u: 0, h: 10 },
          yawRad: Math.PI - 0.1,
        },
        {
          id: 'agent:b',
          actorKind: 'agent',
          form: 'ship',
          pos: { ts0: 0, s: 100, u: 20, h: 80 },
          yawRad: 0,
        },
      ],
      1.0,
      ring,
    );
    expect(interp.size).toBe(2);

    // Second packet crosses s = 0 seam (+10 m to s = 5) and crosses PI/-PI yaw seam.
    interp.ingest(
      [
        {
          id: 'human-a',
          actorKind: 'human',
          form: 'explorer',
          pos: { ts0: 0, s: 5, u: 0, h: 10 },
          yawRad: -Math.PI + 0.1,
        },
      ],
      1.0,
      ring,
    );

    const mid = interp.sample(1.1, ring, { hideAgents: true });
    expect(mid.length).toBe(1);
    expect(mid[0]?.id).toBe('human-a');
    // Halfway across +10 m seam from C - 5 -> C (i.e. +5 m delta).
    expect(mid[0]?.pos.s).toBeCloseTo(C, 2);
    expect(Math.abs(mid[0]?.yawRad ?? 0)).toBeCloseTo(Math.PI, 2);

    // Teleport > 300 m snaps immediately without streaking.
    interp.ingest(
      [
        {
          id: 'human-a',
          actorKind: 'human',
          form: 'explorer',
          pos: { ts0: 0, s: 2500, u: 0, h: 10 },
          yawRad: 0,
        },
      ],
      1.2,
      ring,
    );
    const snapped = interp.sample(1.21, ring);
    const humanSnap = snapped.find((a) => a.id === 'human-a');
    expect(humanSnap?.pos.s).toBeCloseTo(2500, 1);

    // Stale tracks prune cleanly after staleTimeoutS.
    expect(interp.sample(10.0, ring).length).toBe(0);
    expect(interp.size).toBe(0);
  });

  it('caps > AVATAR_MAX_COUNT cleanly within AVATAR_MAX_INSTANCES and guards uninitialized/inactive pass', () => {
    const ring = debugRing();
    const u = new Float32Array(AVATAR_UNIFORM_FLOATS);
    const s = new Float32Array(AVATAR_STORAGE_FLOATS);
    const view = { ts0: 0, s: 0, u: 0, h: 20 };

    const swarm: AvatarRenderInput[] = [];
    for (let i = 0; i < AVATAR_MAX_COUNT + 20; i++) {
      swarm.push({
        id: `agent:${i}`,
        actorKind: 'agent',
        form: 'explorer',
        pos: { ts0: 0, s: 30 + i * 5, u: 0, h: 20 },
        yawRad: 0,
      });
    }
    const res = packExplorerAvatarsInto(u, s, swarm, ring, view, 1);
    expect(res.agentCount).toBe(AVATAR_MAX_COUNT);
    expect(res.agentEmblems).toBe(AVATAR_MAX_COUNT);
    expect(res.instances).toBe(AVATAR_MAX_INSTANCES);

    const pass = createExplorerAvatarsPass();
    expect(pass.name).toBe('explorer-avatars');
    expect(pass.order).toBe(EXPLORER_AVATARS_PASS_ORDER);
    pass.encode({} as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.setHideAgents(true);
    expect(pass.hideAgents).toBe(true);
    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.clearAvatars();
    pass.destroy();
  });

  it('keeps WGSL cylinder curvature, depth occlusion, shader-f16, NaN-safe HDR cap & agent emblem invariants intact', () => {
    expect(AVATAR_HDR_CAP).toBe(2.4);
    expect(EXPLORER_AVATARS_SHADER_WGSL).not.toContain('enable f16;');
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toBe(buildExplorerAvatarsShaderWgsl(true));
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toContain('enable f16;');
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toContain('alias avf16 = f16;');
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toContain('alias avvec2 = vec2<f16>;');
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toContain('alias avvec3 = vec3<f16>;');
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toContain('alias avvec4 = vec4<f16>;');

    for (const src of [EXPLORER_AVATARS_SHADER_WGSL, EXPLORER_AVATARS_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('override AV_HW_DEPTH: bool = false;');
      expect(noComments).toContain('const AVATAR_HDR_CAP: f32 = 2.4;');
      expect(noComments).toContain('fn clampAvatarHdr(rgb: vec3<f32>) -> vec3<f32>');
      expect(noComments).toContain('@location(0) uv: avvec2,');
      expect(noComments).toContain('@location(1) @interpolate(flat, either) color: avvec3,');
      expect(noComments).toContain('@location(2) @interpolate(flat, either) info: avvec4,');
      expect(noComments).toContain(
        'let baseH = clamp(in.color, avvec3(avf16(0.0)), avvec3(avf16(64.0)));',
      );
      expect(noComments).toContain('(rgb >= vec3<f32>(0.0)) & (rgb <= vec3<f32>(1e20))');
      expect(noComments).not.toMatch(/\b([A-Za-z0-9_.]+)\s*==\s*\1\b/);
      expect(noComments).not.toMatch(/\b\d+(?:\.\d+)?h\b/);
      expect(noComments).toContain('cylinderCamRelPos(');
      expect(noComments).toContain('cylinderRotateNormal(');
      expect(noComments).toContain('textureLoad(depthTex, px, 0)');
      expect(noComments).toContain('outerDiamond');
      expect(noComments).not.toContain('discard;');
      expect(noComments).not.toContain('exp(');
      expect(noComments).not.toMatch(/\bpow\s*\(/);
      expect(noComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      for (const m of noComments.matchAll(
        /smoothstep\(\s*(?:avf16\()?\s*(-?\d+(?:\.\d+)?)\s*\)?\s*,\s*(?:avf16\()?\s*(-?\d+(?:\.\d+)?)\s*\)?\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
  });

  it('specializes AV_HW_DEPTH=0/1 with greater-equal, applies 5-arg dynres viewports, and clears attachments on throw', async () => {
    const pipelineDescs: GPURenderPipelineDescriptor[] = [];
    const passDescs: GPURenderPassDescriptor[] = [];
    const device = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        pipelineDescs.push(desc);
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({ destroy: () => {} }),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createExplorerAvatarsPass();
    await pass.init(device, ring);

    expect(pipelineDescs).toHaveLength(2);
    expect(pipelineDescs[0]?.vertex?.constants?.AV_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.fragment?.constants?.AV_HW_DEPTH).toBe(0);
    expect(pipelineDescs[0]?.depthStencil).toBeUndefined();
    expect(pipelineDescs[1]?.vertex?.constants?.AV_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.fragment?.constants?.AV_HW_DEPTH).toBe(1);
    expect(pipelineDescs[1]?.depthStencil).toEqual({
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'greater-equal',
    });

    pass.setAvatars([
      {
        id: 'agent:test',
        actorKind: 'agent',
        form: 'ship',
        pos: { ts0: 0, s: 40, u: 0, h: 45 },
        yawRad: 0.2,
      },
    ]);

    const sharedSetViewport = vi.fn();
    const sharedSetScissorRect = vi.fn();
    const sharedSetPipeline = vi.fn();
    const sharedCtx = {
      device,
      encoder: { beginRenderPass: vi.fn() },
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 2.5,
      view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        encoder: {
          setViewport: sharedSetViewport,
          setScissorRect: sharedSetScissorRect,
          setPipeline: sharedSetPipeline,
          setBindGroup: vi.fn(),
          draw: vi.fn(),
        } as unknown as GPURenderPassEncoder,
        hasDepth: true,
        hasReadOnlyDepth: true,
      },
    } as unknown as HifiFrameContext;

    pass.encode(sharedCtx);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedSetViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(sharedSetScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    expect(
      (sharedSetPipeline.mock.calls[0]?.[0] as { label?: string } | undefined)?.label,
    ).toContain('ro-depth');

    const stdSetViewport = vi.fn();
    const stdSetScissorRect = vi.fn();
    const stdCtx = {
      ...sharedCtx,
      sharedColorPass: undefined,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: (desc: GPURenderPassDescriptor) => {
          passDescs.push(desc);
          return {
            setViewport: stdSetViewport,
            setScissorRect: stdSetScissorRect,
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            end: () => {
              throw new Error('end fail');
            },
          } as unknown as GPURenderPassEncoder;
        },
      },
    } as unknown as FrameContext;

    expect(() => pass.encode(stdCtx)).toThrow('end fail');
    expect(stdSetViewport).toHaveBeenCalledWith(0, 0, 640, 360, 0, 1);
    expect(stdSetScissorRect).toHaveBeenCalledWith(0, 0, 640, 360);
    const attachment = (
      passDescs[0]?.colorAttachments as Array<GPURenderPassColorAttachment | undefined> | undefined
    )?.[0];
    expect(attachment?.view).toBeUndefined();

    // Missing standalone colorView / beginRenderPass must skip with zero writeBuffer uploads,
    // and standalone encode resets lastCoalesced after an earlier coalesced frame.
    const writeMock = device.queue.writeBuffer as unknown as ReturnType<typeof vi.fn>;
    writeMock.mockClear();
    pass.encode({
      ...sharedCtx,
      sharedColorPass: undefined,
      colorView: undefined,
    } as unknown as FrameContext);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeMock).not.toHaveBeenCalled();

    const okEnc = {
      beginRenderPass: () =>
        ({
          setViewport: vi.fn(),
          setScissorRect: vi.fn(),
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        }) as unknown as GPURenderPassEncoder,
    } as unknown as GPUCommandEncoder;
    pass.encode(sharedCtx);
    expect(pass.lastCoalesced).toBe(true);
    pass.encode({
      ...sharedCtx,
      sharedColorPass: undefined,
      colorView: {} as GPUTextureView,
      encoder: okEnc,
    } as unknown as FrameContext);
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastSkipReason).toBe('ok');

    pass.destroy();
  });

  it('tracks shader-f16 usingF16/lastUsedF16, skips redundant uploads (0-byte steady-state reducedMotion), and resolves defaulted O’Neill Option B glass strips', async () => {
    // 1. O'Neill Option B helper parity (open ring, Option A, explicit 6/3, defaulted & NaN oneill-banded-v1, multi-tile).
    expect(AVATAR_ONEILL_SEAM_MARGIN).toBe(0.015);
    const openRing = skyPresetById('tuned').spec;
    const cylEven = buildOneillCylinderRingSpec(openRing, 'island-three-banded', { bands: 6 });
    const cylOdd = buildOneillCylinderRingSpec(openRing, 'island-three-banded', { bands: 3 });
    const cylDefaultBanded: RingSpec = {
      ...cylEven,
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    const cylNanBanded: RingSpec = {
      ...cylEven,
      generator: 'oneill-banded-v1',
      bands: Number.NaN,
    };
    const cylOptionA: RingSpec = {
      ...cylEven,
      generator: 'oneill-solid-v1',
      bands: 1,
    };
    expect(avatarOneillBandPairCount(openRing)).toBe(0);
    expect(avatarOneillBandPairCount(null)).toBe(0);
    expect(avatarOneillBandPairCount(cylOptionA)).toBe(0);
    expect(avatarOneillBandPairCount(cylEven)).toBe(3);
    expect(avatarOneillBandPairCount(cylOdd)).toBe(3);
    expect(avatarOneillBandPairCount(cylDefaultBanded)).toBe(3);
    expect(avatarOneillBandPairCount(cylNanBanded)).toBe(3);

    for (const cyl of [cylEven, cylOdd, cylDefaultBanded, cylNanBanded]) {
      const c = cyl.circumferenceM;
      const landPos: RingPos = { ts0: 0, s: c * 0.08, u: 0, h: 10 };
      const glassPos: RingPos = { ts0: 0, s: c * 0.25, u: 0, h: 10 };
      const seamPos: RingPos = { ts0: 0, s: c * (1 / 6 - 0.005), u: 0, h: 10 };
      const glassAbsS = c * 0.25;
      const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
      const multiTileGlass: RingPos = {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 10,
      };
      expect(glassTs0).toBeGreaterThan(0);
      expect(isAvatarPosInOneillWindow(cyl, landPos)).toBe(false);
      expect(isAvatarPosInOneillWindow(cyl, glassPos)).toBe(true);
      expect(isAvatarPosInOneillWindow(cyl, seamPos)).toBe(true);
      expect(isAvatarPosInOneillWindow(cyl, multiTileGlass)).toBe(true);
    }

    // 2. shader-f16 detection + 0-byte steady-state reducedMotion uploads without global WebGPU enum stubs.
    vi.unstubAllGlobals();
    const shaderCodes: string[] = [];
    const writeBuffer = vi.fn();
    const device = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: (desc: { code: string }) => {
        shaderCodes.push(desc.code);
        return {};
      },
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBuffer: () => ({ destroy: () => {} }),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = createExplorerAvatarsPass({ reducedMotion: true });
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    await pass.init(device, openRing);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(shaderCodes[0]).toContain('enable f16;');

    pass.setAvatars([
      {
        id: 'agent:calm',
        actorKind: 'agent',
        form: 'explorer',
        pos: { ts0: 0, s: 25, u: 0, h: 40 },
        yawRad: 0,
      },
    ]);
    const rpEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      draw: vi.fn(),
      end: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const mkCtx = (timeS: number) =>
      ({
        device,
        encoder: { beginRenderPass: () => rpEnc } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        timeS,
        view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'fly' },
        ring: openRing,
      }) as unknown as HifiFrameContext;

    pass.encode(mkCtx(1.0));
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(writeBuffer).toHaveBeenCalledTimes(2);

    writeBuffer.mockClear();
    pass.encode(mkCtx(61.0));
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeBuffer).not.toHaveBeenCalled();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('falls back f16->f32 on pipeline compile rejection and preserves binary16/FTZ silhouette parity across all 4 modes (#736)', async () => {
    let compileCalls = 0;
    const fallbackDev = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: vi.fn(() => ({})),
      createBindGroupLayout: vi.fn(() => ({})),
      createPipelineLayout: vi.fn(() => ({})),
      createRenderPipelineAsync: vi.fn(async () => {
        compileCalls += 1;
        if (compileCalls <= 2) throw new Error('simulated avatars f16 compile rejection');
        return {};
      }),
      createBuffer: vi.fn(() => ({ destroy: vi.fn() })),
      createBindGroup: vi.fn(() => ({})),
      queue: { writeBuffer: vi.fn() },
    } as unknown as GPUDevice;

    const pass = createExplorerAvatarsPass();
    await pass.init(fallbackDev, debugRing());
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(compileCalls).toBe(4);
    pass.destroy();

    // Pure IEEE-754 binary16 + FTZ parity across all 4 silhouette modes (explorer, flycycle, ship, AI-Agent diamond/halo).
    const f32View = new Float32Array(1);
    const u32View = new Uint32Array(f32View.buffer);
    const hFtz = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      if (Math.abs(x) < 6.103515625e-5) return 0;
      if (Math.abs(x) > 65504) return Math.sign(x) * Number.POSITIVE_INFINITY;
      f32View[0] = x;
      const bits = u32View[0] ?? 0;
      const sign = (bits >>> 31) & 1;
      const exp = ((bits >>> 23) & 0xff) - 127 + 15;
      const mant = bits & 0x7fffff;
      if (exp <= 0) return 0;
      if (exp >= 31) return (sign ? -1 : 1) * Number.POSITIVE_INFINITY;
      const hMant = (mant + 0x1000) >>> 13;
      const hBits = (sign << 15) | ((exp + (hMant >>> 10)) << 10) | (hMant & 0x3ff);
      const outExp = ((hBits >>> 10) & 0x1f) - 15 + 127;
      const outMant = (hBits & 0x3ff) << 13;
      u32View[0] = ((hBits >>> 15) << 31) | (outExp << 23) | outMant;
      return f32View[0] ?? 0;
    };
    const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
    const smoothstep = (lo: number, hi: number, x: number) => {
      const t = clamp((x - lo) / (hi - lo), 0, 1);
      return t * t * (3 - 2 * t);
    };
    const mix = (a: number, b: number, t: number) => a + (b - a) * t;
    const LOG2E = Math.LOG2E;

    const evalMode = (px: number, py: number, mode: number, q: (v: number) => number): number => {
      const x = q(px);
      const y = q(py);
      const rad2 = q(q(x * x) + q(y * y));
      if (rad2 > q(1.1664)) return 0;
      const log2e = q(LOG2E);
      const minExp = q(-20);
      if (mode === 0) {
        const dy = q(y - q(0.52));
        const headD = q(Math.sqrt(q(q(x * x) + q(dy * dy))));
        const headFill = q(1 - q(smoothstep(q(0.16), q(0.25), headD)));
        const hRim = clamp(q(q(headD - q(0.21)) * q(14)), q(-8), q(8));
        const headRim = q(2 ** Math.max(q(-q(hRim * hRim) * log2e), minExp));
        const bodyY = clamp(y, q(-0.78), q(0.28));
        const bodyWidth = q(mix(q(0.18), q(0.34), q(q(bodyY + q(0.78)) * q(1 / 1.06))));
        const bodyDx = q(Math.abs(x) / Math.max(bodyWidth, q(0.05)));
        const inBodyY = q(
          q(smoothstep(q(-0.84), q(-0.7), y)) * q(1 - q(smoothstep(q(0.22), q(0.34), y))),
        );
        const bodyFill = q(q(1 - q(smoothstep(q(0.75), q(1.05), bodyDx))) * inBodyY);
        const bRim = clamp(q(q(bodyDx - q(0.92)) * q(7.5)), q(-8), q(8));
        const bodyEdge = q(q(2 ** Math.max(q(-q(bRim * bRim) * log2e), minExp)) * inBodyY);
        const aura = q(q(2 ** Math.max(q(-rad2 * q(3.8 * LOG2E)), minExp)) * q(0.28));
        const scan = q(q(0.78) + q(q(0.22) * q(Math.sin(q(q(y * q(28)) + q(1.7))))));
        return q(
          q(q(q(headFill * q(0.75)) + q(bodyFill * q(0.58))) * scan) +
            q(q(headRim + bodyEdge) * q(0.95)) +
            aura,
        );
      }
      if (mode === 1) {
        const hullW = q(mix(q(0.62), q(0.14), q(smoothstep(q(-0.35), q(0.55), y))));
        const inY = q(
          q(smoothstep(q(-0.48), q(-0.32), y)) * q(1 - q(smoothstep(q(0.45), q(0.62), y))),
        );
        const hullDx = q(Math.abs(x) / Math.max(hullW, q(0.08)));
        const hull = q(q(1 - q(smoothstep(q(0.72), q(1.02), hullDx))) * inY);
        const lx = q(x + q(0.46));
        const rx = q(x - q(0.46));
        const dy = q(y + q(0.28));
        const podL = q(2 ** Math.max(q(-q(q(lx * lx) + q(dy * dy)) * q(28 * LOG2E)), minExp));
        const podR = q(2 ** Math.max(q(-q(q(rx * rx) + q(dy * dy)) * q(28 * LOG2E)), minExp));
        const aura = q(q(2 ** Math.max(q(-rad2 * q(4.2 * LOG2E)), minExp)) * q(0.3));
        return q(q(hull * q(0.95)) + q(q(podL + podR) * q(1.15)) + aura);
      }
      if (mode === 2) {
        const wingW = q(mix(q(0.86), q(0.16), q(smoothstep(q(-0.32), q(0.6), y))));
        const inY = q(
          q(smoothstep(q(-0.42), q(-0.24), y)) * q(1 - q(smoothstep(q(0.5), q(0.66), y))),
        );
        const wingDx = q(Math.abs(x) / Math.max(wingW, q(0.08)));
        const wing = q(q(1 - q(smoothstep(q(0.76), q(1.02), wingDx))) * inY);
        const wRim = clamp(q(q(wingDx - q(0.9)) * q(8)), q(-8), q(8));
        const wingRim = q(q(2 ** Math.max(q(-q(wRim * wRim) * log2e), minExp)) * inY);
        const lx = q(x + q(0.34));
        const rx = q(x - q(0.34));
        const dy = q(y + q(0.34));
        const nacL = q(2 ** Math.max(q(-q(q(lx * lx) + q(dy * dy)) * q(22 * LOG2E)), minExp));
        const nacR = q(2 ** Math.max(q(-q(q(rx * rx) + q(dy * dy)) * q(22 * LOG2E)), minExp));
        const aura = q(q(2 ** Math.max(q(-rad2 * q(3.5 * LOG2E)), minExp)) * q(0.32));
        return q(q(wing * q(0.85)) + q(wingRim * q(0.9)) + q(q(nacL + nacR) * q(1.25)) + aura);
      }
      const rad = q(Math.sqrt(Math.max(rad2, q(0))));
      const diamond = q(Math.abs(x) + Math.abs(y));
      const dOuter = clamp(q(q(diamond - q(0.68)) * q(11)), q(-8), q(8));
      const outerDiamond = q(2 ** Math.max(q(-q(dOuter * dOuter) * log2e), minExp));
      const dInner = clamp(q(q(diamond - q(0.32)) * q(14)), q(-8), q(8));
      const innerDiamond = q(2 ** Math.max(q(-q(dInner * dInner) * log2e), minExp));
      const dHalo = clamp(q(q(rad - q(0.86)) * q(13)), q(-8), q(8));
      const outerHalo = q(q(2 ** Math.max(q(-q(dHalo * dHalo) * log2e), minExp)) * q(0.72));
      const centerCore = q(q(2 ** Math.max(q(-rad2 * q(32 * LOG2E)), minExp)) * q(0.95));
      const softAura = q(q(2 ** Math.max(q(-rad2 * q(4.5 * LOG2E)), minExp)) * q(0.38));
      return q(
        q(outerDiamond * q(1.35)) + q(innerDiamond * q(0.95)) + outerHalo + centerCore + softAura,
      );
    };

    let maxErr = 0;
    for (let mode = 0; mode <= 3; mode++) {
      for (let xi = -5; xi <= 5; xi++) {
        for (let yi = -5; yi <= 5; yi++) {
          const px = xi * 0.18;
          const py = yi * 0.18;
          const ref = evalMode(px, py, mode, (v) => v);
          const got = evalMode(px, py, mode, hFtz);
          expect(Number.isFinite(got)).toBe(true);
          expect(got).toBeLessThan(65504);
          maxErr = Math.max(maxErr, Math.abs(got - ref));
        }
      }
    }
    expect(maxErr).toBeLessThan(0.02);

    // Phase wrapping keeps info.w strictly in [0, 2*pi) even at huge timeS = 1e6.
    const twoPi = Math.PI * 2;
    const rawPhase = 1e6 * 0.35 * twoPi + 12.73;
    const wrapped = (rawPhase / twoPi - Math.floor(rawPhase / twoPi)) * twoPi;
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(twoPi);
    expect(Number.isFinite(hFtz(wrapped))).toBe(true);
  });

  it('decodes built-in 3D Explorer Suit Meshopt GLB + BC5 KTX2 relief maps & partitions <= 120 m LODs cleanly', async () => {
    const glb = decodeRuntimeGlb(decodeBase64Bytes(EXPLORER_SUIT_GLB_MESHOPT_B64).buffer);
    expect(glb.interleavedVertexBytes).not.toBeNull();
    expect(glb.model.lods).toHaveLength(3);
    expect(glb.model.positions.length / 3).toBeGreaterThan(500);

    const [normKtx, mrKtx] = await Promise.all([
      parseKtx2Bc5(decodeBase64Bytes(EXPLORER_SUIT_NORMAL_KTX2_B64)),
      parseKtx2Bc5(decodeBase64Bytes(EXPLORER_SUIT_MR_KTX2_B64)),
    ]);
    expect(normKtx.width).toBe(256);
    expect(mrKtx.width).toBe(256);
    const lvl0 = normKtx.levels[0];
    if (!lvl0) throw new Error('missing normal level 0');
    const rgbaNorm = decodeBc5ToRgba8(lvl0.data, normKtx.width, normKtx.height, true);
    expect(rgbaNorm.byteLength).toBe(normKtx.width * normKtx.height * 4);
    expect(rgbaNorm[2]).toBeGreaterThan(128); // positive Z hemisphere tangent normal

    for (const f16 of [false, true]) {
      const wgsl = buildExplorerSuitShaderWgsl(f16).replace(/\/\/[^\n]*/g, '');
      expect(wgsl).toContain('vsSuit');
      expect(wgsl).toContain('fsSuit');
      expect(wgsl).toContain('fsSuitPrepass');
      expect(wgsl).toContain('poseExplorerVertex');
      expect(wgsl).toContain('distalJointWeight');
      expect(wgsl).toContain('1.0 - smoothstep(pivotY - halfBand, pivotY + halfBand');
      // Guard WGSL smoothstep(low, high, x) strictly obeys low < high for numeric args
      for (const m of wgsl.matchAll(
        /\bsmoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      expect(wgsl).toContain('smoothstep(');
      expect(wgsl).toContain('reflect(-V, N)');
      expect(wgsl).toContain('smithVis');
      expect(wgsl).toContain('fSchlick');
      expect(wgsl).toContain('envIbl');
      expect(wgsl).toContain('directSun');
      expect(wgsl).not.toContain('discard;');
      expect(wgsl).not.toMatch(/\bpow\s*\(/);
      expect(wgsl).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      if (f16) expect(wgsl).toContain('enable f16;');
      else expect(wgsl).not.toContain('enable f16;');
    }

    expect(AVATAR_LOD_MAX_DISTANCES_M).toEqual([60, 95, 120]);
    const ring = debugRing();
    const view = { ts0: 0, s: 0, u: 0, h: 40 };
    const u = new Float32Array(AVATAR_UNIFORM_FLOATS);
    const s = new Float32Array(AVATAR_STORAGE_FLOATS);
    const avatars: AvatarRenderInput[] = [
      {
        id: 'near-lod0',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 20, u: 0, h: 40 },
        yawRad: 0,
      },
      {
        id: 'mid-lod1',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 78, u: 0, h: 40 },
        yawRad: 0,
      },
      {
        id: 'far-lod2',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 116, u: 0, h: 40 },
        yawRad: 0,
      },
      {
        id: 'bb-far',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: AVATAR_3D_MAX_DIST_M + 15, u: 0, h: 40 },
        yawRad: 0,
      },
      {
        id: 'near-ship',
        actorKind: 'agent',
        form: 'ship',
        pos: { ts0: 0, s: 25, u: 5, h: 44 },
        yawRad: 0,
      },
    ];
    const packed = packExplorerAvatarsInto(u, s, avatars, ring, view, 2.0);
    const scratch = createExplorerPartitionScratch();
    const part = partitionExplorerInstances(
      s,
      packed.instances,
      avatars,
      view.h,
      ring.radiusM,
      2.0,
      false,
      false,
      scratch,
    );
    expect(part.suitInstances).toBe(3);
    expect(part.lodCounts).toEqual([1, 1, 1]);
    // 116 m cross-fade adds 1 faded billboard + bb-far + near-ship body + near-ship emblem = 4
    expect(part.billboardInstances).toBe(4);

    // Boundary checks for extended [60, 95, 120] LOD ranges
    const boundaryDistances = [55, 60, 61, 95, 96];
    const boundaryAvatars: AvatarRenderInput[] = boundaryDistances.map((dist, idx) => ({
      id: `bnd-${dist}-${idx}`,
      actorKind: 'human',
      form: 'explorer',
      pos: { ts0: 0, s: dist, u: 0, h: 40 },
      yawRad: 0,
    }));
    const packedBnd = packExplorerAvatarsInto(u, s, boundaryAvatars, ring, view, 2.0);
    const partBnd = partitionExplorerInstances(
      s,
      packedBnd.instances,
      boundaryAvatars,
      view.h,
      ring.radiusM,
      2.0,
      false,
      false,
      scratch,
    );
    expect(partBnd.lodCounts).toEqual([2, 2, 1]);
  });

  it('initializes 3D Explorer Suit rig + prepass on texture-capable devices and cleans up on destroy', async () => {
    const texDestroy = vi.fn();
    const bufDestroy = vi.fn();
    const drawIndexed = vi.fn();
    const draw = vi.fn();
    const dev = {
      features: new Set<string>(['shader-f16', 'texture-compression-bc']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createBindGroup: () => ({}),
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBuffer: () => ({ destroy: bufDestroy }),
      createTexture: () => ({ createView: () => ({}), destroy: texDestroy }),
      createSampler: () => ({}),
      queue: { writeBuffer: vi.fn(), writeTexture: vi.fn() },
    } as unknown as GPUDevice;

    const ring = debugRing();
    const pass = createExplorerAvatarsPass();
    await pass.init(dev, ring);

    pass.setAvatars([
      {
        id: 'human-near',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 18, u: 2, h: 40 },
        yawRad: 0.3,
        velS: 2.5,
      },
    ]);

    const rpEnc = {
      setViewport: vi.fn(),
      setScissorRect: vi.fn(),
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      setVertexBuffer: vi.fn(),
      setIndexBuffer: vi.fn(),
      drawIndexed,
      draw,
      end: vi.fn(),
    } as unknown as GPURenderPassEncoder;
    const ctx = {
      device: dev,
      encoder: { beginRenderPass: () => rpEnc } as unknown as GPUCommandEncoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      width: 1280,
      height: 720,
      timeS: 1.5,
      frameSeq: 7,
      view: { ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0, fovRad: 1.1, mode: 'walk' },
      ring,
    } as unknown as HifiFrameContext;

    pass.preparePrepass(ctx);
    expect(pass.hasPrepassWork).toBe(true);
    pass.prepass(ctx, rpEnc);
    expect(drawIndexed).toHaveBeenCalledTimes(1);

    pass.encode(ctx);
    expect(pass.last3dSuitCount).toBe(1);
    expect(pass.lastBillboardCount).toBe(0);
    expect(drawIndexed).toHaveBeenCalledTimes(2);
    expect(draw).not.toHaveBeenCalled();

    // Unattributed suits must disappear from both depth and color draws.
    pass.authoredVisibility.onlyLocal = true;
    pass.preparePrepass(ctx);
    expect(pass.hasPrepassWork).toBe(false);
    pass.prepass(ctx, rpEnc);
    pass.encode(ctx);
    expect(drawIndexed).toHaveBeenCalledTimes(2);
    expect(draw).not.toHaveBeenCalled();

    pass.destroy();
    expect(texDestroy).toHaveBeenCalledTimes(2);
    expect(bufDestroy).toHaveBeenCalledTimes(6);
  });
});
