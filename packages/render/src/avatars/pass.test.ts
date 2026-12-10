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
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { skyPresetById } from '../sky/presets.ts';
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
import * as localPassModule from './pass.ts';
import {
  buildExplorerAvatarsShaderWgsl,
  createExplorerAvatarsPass,
  EXPLORER_AVATARS_SHADER_F16_WGSL,
  EXPLORER_AVATARS_SHADER_WGSL,
  flag,
} from './pass.ts';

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
    expect(EXPLORER_AVATARS_SHADER_F16_WGSL).toContain('alias avvec3 = vec3<f16>;');

    for (const src of [EXPLORER_AVATARS_SHADER_WGSL, EXPLORER_AVATARS_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).toContain('override AV_HW_DEPTH: bool = false;');
      expect(noComments).toContain('const AVATAR_HDR_CAP: f32 = 2.4;');
      expect(noComments).toContain('fn clampAvatarHdr(rgb: vec3<f32>) -> vec3<f32>');
      expect(noComments).toContain(
        'let baseH = avvec3(clamp(in.color, vec3<f32>(0.0), vec3<f32>(64.0)));',
      );
      expect(noComments).toContain('cylinderCamRelPos(');
      expect(noComments).toContain('cylinderRotateNormal(');
      expect(noComments).toContain('textureLoad(depthTex, px, 0)');
      expect(noComments).toContain('outerDiamond');
      expect(noComments).not.toContain('discard;');
      expect(noComments).not.toContain('exp(');
      expect(noComments).not.toMatch(/\bpow\s*\(/);
      expect(noComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      for (const m of noComments.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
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
});
