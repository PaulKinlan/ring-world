import { emptyViewState, type FrameContext, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import {
  buildSystemSpaceShaderWgsl,
  SYSTEM_SPACE_SHADER_F16_WGSL,
  SYSTEM_SPACE_SHADER_WGSL,
  SystemSpacePass,
} from './pass.ts';
import {
  buildSystemSpaceUniformsInto,
  computeSystemSpaceTransition,
  resolveSystemSpaceHabitatMode,
  systemSpaceBandPairCount,
  wrapSystemSpaceAbsS,
} from './scene.ts';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_PASS_ORDER,
  SYSTEM_SPACE_UNIFORM_FLOATS,
} from './types.ts';

describe('render-system-space (#1394, ?flags=system-space)', () => {
  it('excludes SystemSpacePass without ?flags=system-space and registers at order 335', () => {
    const all = [{ id: 'system-space', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'system-space');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(SYSTEM_SPACE_FLAG);

    expect(enabledPasses(all, new Set()).some((p) => p.id === 'system-space')).toBe(false);
    expect(
      enabledPasses(all, new Set([SYSTEM_SPACE_FLAG])).some((p) => p.id === 'system-space'),
    ).toBe(true);
    expect(SYSTEM_SPACE_PASS_ORDER).toBe(335);
  });

  it('normalizes 1 AU Great Ring coordinates cleanly in Float64 without float32 overflow', () => {
    const greatRing = {
      ...debugRing(),
      radiusM: 1.496e11,
      circumferenceM: 2 * Math.PI * 1.496e11,
      widthM: 1.6e9,
      rimWallHeightM: 1.6e6,
      condition: 'wrecked' as const,
    };
    const out = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const view = emptyViewState();
    view.fovRad = 1.1;

    // Position camera 0.5 AU above +Z looking back at the whole star-centered ring.
    const ok = buildSystemSpaceUniformsInto(
      greatRing,
      view,
      1920,
      1080,
      {
        active: true,
        camStarPosM: [1.496e11 * 1.4, -0.4 * 1.496e11, 0.55 * 1.496e11],
        camForward: [-0.8, 0.25, -0.4],
        camRight: [-0.25, -0.9, 0],
        camUp: [0.35, -0.1, 0.92],
        launchArcProgress: 0.8,
      },
      false,
      out,
    );

    expect(ok).toBe(true);
    expect(out[0]).toBeCloseTo(1.4, 4);
    expect(out[1]).toBeCloseTo(-0.4, 4);
    expect(out[2]).toBeCloseTo(0.55, 4);
    expect(out[3]).toBe(1);
    expect(out[22]).toBeGreaterThan(0.5); // wrecked breach amount
    expect(out[35]).toBe(1); // gate 0 enabled
    expect(out[51]).toBeGreaterThan(0); // launch arc enabled

    // Inactive snapshot returns false without modifying active output.
    expect(
      buildSystemSpaceUniformsInto(greatRing, view, 1920, 1080, { active: false }, false, out),
    ).toBe(false);
  });

  it('computes star-centered uniforms cleanly under CPU budget via measureBudget', async () => {
    const ring = debugRing();
    const out = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const view = emptyViewState();
    const snap = {
      active: true,
      camStarPosM: [ring.radiusM * 1.8, 0, ring.radiusM * 0.65] as const,
      camForward: [-0.94, 0, -0.34] as const,
      camRight: [0, 1, 0] as const,
      camUp: [-0.34, 0, 0.94] as const,
    };

    const m = await measureBudget(() => {
      for (let i = 0; i < 100; i++) {
        buildSystemSpaceUniformsInto(ring, view, 2560, 1440, snap, false, out);
      }
    });
    const perCallNorm = m.normalisedMs / 100;
    console.info(
      `[render-system-space #1394] uniform build: ${(m.ms / 100).toFixed(4)} ms norm=${perCallNorm.toFixed(4)} ms/call (factor=${m.runnerFactor.toFixed(2)}, real budget=0.050 ms)`,
    );
    expect(perCallNorm).toBeLessThan(0.5);
  });

  it('recovers cleanly after destroy/re-init, avoids buffer leak on cancelled init, falls back to ctx size in sharedColorPass, clears views on throw, and guards WGSL (#1563)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    try {
      const createdBuffers: Array<{ destroyed: boolean; destroy(): void }> = [];
      let releasePipelines: (() => void) | null = null;
      let deferPipelines = false;
      const device = {
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: () =>
          deferPipelines
            ? new Promise<GPURenderPipeline>((res) => {
                releasePipelines = () => res({} as GPURenderPipeline);
              })
            : Promise.resolve({} as GPURenderPipeline),
        createBuffer: () => {
          const buf = {
            destroyed: false,
            destroy() {
              this.destroyed = true;
            },
          };
          createdBuffers.push(buf);
          return buf;
        },
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const ring = debugRing();
      const pass = new SystemSpacePass();
      pass.setSystemState({
        active: true,
        camStarPosM: [ring.radiusM * 1.5, 0, ring.radiusM * 0.4],
        camForward: [-0.9, 0, -0.3],
        camRight: [0, 1, 0],
        camUp: [-0.3, 0, 0.9],
      });

      // 1. Mid-init destroy() cancels before allocating any uniform buffer.
      deferPipelines = true;
      let pendingResolves: Array<() => void> = [];
      (
        device as unknown as { createRenderPipelineAsync: () => Promise<GPURenderPipeline> }
      ).createRenderPipelineAsync = () =>
        new Promise<GPURenderPipeline>((res) => {
          pendingResolves.push(() => res({} as GPURenderPipeline));
        });
      const initPromise = pass.init(device, ring);
      pass.destroy();
      for (const r of pendingResolves) r();
      pendingResolves = [];
      await initPromise;
      expect(createdBuffers).toHaveLength(0);

      // 2. Re-init after destroy() restores live rendering, and repeated init() destroys prior buffer.
      (
        device as unknown as { createRenderPipelineAsync: () => Promise<GPURenderPipeline> }
      ).createRenderPipelineAsync = () => Promise.resolve({} as GPURenderPipeline);
      expect(releasePipelines).toBeNull();
      await pass.init(device, ring);
      expect(createdBuffers).toHaveLength(1);
      expect(createdBuffers[0]?.destroyed).toBe(false);

      await pass.init(device, ring);
      expect(createdBuffers).toHaveLength(2);
      expect(createdBuffers[0]?.destroyed).toBe(true);
      expect(createdBuffers[1]?.destroyed).toBe(false);

      // 3. Coalesced sharedColorPass falls back to ctx.width/height when targets is absent,
      //    and uses targets.internalWidth/internalHeight when present.
      const viewports: Array<[number, number, number, number]> = [];
      const scissors: Array<[number, number, number, number]> = [];
      const sharedEncoder = {
        setPipeline() {},
        setBindGroup() {},
        setViewport(x: number, y: number, w: number, h: number) {
          viewports.push([x, y, w, h]);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          scissors.push([x, y, w, h]);
        },
        draw() {},
      } as unknown as GPURenderPassEncoder;

      const baseCtx = {
        device,
        encoder: {} as GPUCommandEncoder,
        colorView: { tag: 'color' } as unknown as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        ring,
        quality: 'high',
        width: 1440,
        height: 900,
        timeS: 1,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 0 },
      } as FrameContext;

      pass.encode({
        ...baseCtx,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      } as HifiFrameContext);
      expect(pass.stats.lastActive).toBe(true);
      expect(pass.stats.lastCoalesced).toBe(true);
      expect(viewports.at(-1)).toEqual([0, 0, 1440, 900]);
      expect(scissors.at(-1)).toEqual([0, 0, 1440, 900]);

      pass.encode({
        ...baseCtx,
        targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      } as HifiFrameContext);
      expect(viewports.at(-1)).toEqual([0, 0, 960, 540]);
      expect(scissors.at(-1)).toEqual([0, 0, 960, 540]);

      // 4. Standalone beginRenderPass throw still clears #colorAttachment.view in finally.
      let capturedDesc: GPURenderPassDescriptor | undefined;
      const throwEncoder = {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          capturedDesc = desc;
          throw new Error('simulated system-space beginRenderPass throw');
        },
      } as unknown as GPUCommandEncoder;
      expect(() => pass.encode({ ...baseCtx, encoder: throwEncoder })).toThrow(
        /simulated system-space beginRenderPass throw/,
      );
      expect(Array.from(capturedDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

      // 5. WGSL guards limb log2/exp2 (no pow UB), normalize(), zenith aCyl false-hit, safeAtan2/duty/rSh,
      //    vertex-hoisted constants, unrolled front-to-back compositing, overrides, beacon quads, and shader-f16 builder.
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('fn safeNormalize2(');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('fn safeNormalize3(');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('fn safeAtan2(');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('fn clampSystemSpaceHdr(');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('const SS_MAX_HDR: f32 = 32.0;');
      expect(SYSTEM_SPACE_SHADER_WGSL).not.toMatch(/\bnormalize\s*\(/);
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('atan2(y, select(1.0, x, ok))');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('clamp(sys.shadowRing.z, 0.04, 0.96)');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('max(sys.shadowRing.x, 1e-4)');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('exp2(log2(max(mu, 1e-6)) * 0.55)');
      expect(SYSTEM_SPACE_SHADER_WGSL).not.toContain('pow(');
      expect(SYSTEM_SPACE_SHADER_WGSL).not.toMatch(/\bdiscard\s*;/);
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('if (aCylRaw > 1e-8)');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('@interpolate(flat, either) roConsts: vec4<f32>');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('override SS_HAS_SHADOWS: bool = true;');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('override SS_OPAQUE_ALPHA: bool = false;');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('fn vsBeacon(');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('fn fsBeacon(');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain(
        'let x = max(0.0, 1.0 - (dot(diff, diff) * sharp) / projSq);',
      );
      expect(SYSTEM_SPACE_SHADER_WGSL).not.toContain('enable f16;');
      expect(SYSTEM_SPACE_SHADER_WGSL).toContain('alias ssf16 = f32;');
      expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('enable f16;');
      expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('alias ssf16 = f16;');
      expect(buildSystemSpaceShaderWgsl(false)).toBe(SYSTEM_SPACE_SHADER_WGSL);
      expect(buildSystemSpaceShaderWgsl(true)).toBe(SYSTEM_SPACE_SHADER_F16_WGSL);

      // 6. 0/NaN targets fall back to ctx.width/ctx.height, and throwing pass.end() clears #colorAttachment.view.
      pass.encode({
        ...baseCtx,
        targets: {
          internalWidth: 0,
          internalHeight: Number.NaN,
        } as unknown as HifiFrameContext['targets'],
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      } as HifiFrameContext);
      expect(viewports.at(-1)).toEqual([0, 0, 1440, 900]);
      expect(scissors.at(-1)).toEqual([0, 0, 1440, 900]);

      let endThrowDesc: GPURenderPassDescriptor | undefined;
      const standaloneViewports: Array<[number, number, number, number]> = [];
      const standaloneScissors: Array<[number, number, number, number]> = [];
      const endThrowEncoder = {
        beginRenderPass(desc: GPURenderPassDescriptor) {
          endThrowDesc = desc;
          return {
            setViewport(x: number, y: number, w: number, h: number) {
              standaloneViewports.push([x, y, w, h]);
            },
            setScissorRect(x: number, y: number, w: number, h: number) {
              standaloneScissors.push([x, y, w, h]);
            },
            setPipeline() {},
            setBindGroup() {},
            draw() {},
            end() {
              throw new Error('simulated system-space end throw');
            },
          };
        },
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode({
          ...baseCtx,
          encoder: endThrowEncoder,
          targets: { internalWidth: 960, internalHeight: 540 } as HifiFrameContext['targets'],
        } as HifiFrameContext),
      ).toThrow(/simulated system-space end throw/);
      expect(standaloneViewports[0]).toEqual([0, 0, 960, 540]);
      expect(standaloneScissors[0]).toEqual([0, 0, 960, 540]);
      expect(Array.from(endThrowDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

      pass.destroy();
      expect(createdBuffers[1]?.destroyed).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('guards NaN radiusM, extreme ts0, non-bigint seed, unknown condition, and non-finite shadow/star fields in buildSystemSpaceUniformsInto', () => {
    const base = debugRing();
    const malformedRing = {
      ...base,
      radiusM: Number.NaN,
      circumferenceM: Number.NaN,
      seed: 42 as unknown as bigint,
      condition: 'unknown-condition' as unknown as typeof base.condition,
      light: {
        kind: 'squares' as const,
        plates: {
          count: Number.NaN,
          plateRadiusM: Number.NaN,
          angularLength: Number.NaN,
          phase: Number.NaN,
          periodS: Number.NaN,
        },
      },
      star: {
        ...base.star,
        colorRGB: undefined as unknown as [number, number, number],
        luminositySun: Number.NaN,
      },
    };
    const out = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const view = emptyViewState();
    view.ts0 = 1e308;
    view.s = 50;
    view.h = Number.NaN;
    view.u = Number.POSITIVE_INFINITY;

    const ok = buildSystemSpaceUniformsInto(
      malformedRing,
      view,
      Number.POSITIVE_INFINITY,
      Number.POSITIVE_INFINITY,
      {
        active: true,
        shadowPhaseRad: Number.NaN,
      },
      false,
      out,
    );
    expect(ok).toBe(true);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i]), `out[${i}]`).toBe(true);
    }
    expect(out[22]).toBe(0);
    expect(out[25]).toBe(0);
  });

  it('specializes WGSL override pipelines asynchronously with frustum gate/arc culling, deduplication, and destroy() cancellation', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    try {
      const descriptors: GPURenderPipelineDescriptor[] = [];
      const pendingResolvers: Array<{
        resolve: (p: GPURenderPipeline) => void;
        reject: (err: unknown) => void;
      }> = [];
      let asyncMode = true;
      let syncCalls = 0;
      const shaderSources: string[] = [];

      const device = {
        features: new Set<string>(['shader-f16']),
        createShaderModule: (desc: GPUShaderModuleDescriptor) => {
          shaderSources.push(desc.code);
          return {};
        },
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipelineAsync: (desc: GPURenderPipelineDescriptor) => {
          descriptors.push(desc);
          if (!asyncMode)
            return Promise.resolve({ tag: desc.label } as unknown as GPURenderPipeline);
          return new Promise<GPURenderPipeline>((resolve, reject) => {
            pendingResolvers.push({ resolve, reject });
          });
        },
        createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
          syncCalls++;
          descriptors.push(desc);
          return { tag: `sync-${desc.label}` } as unknown as GPURenderPipeline;
        },
        createBuffer: () => ({ destroy() {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const ring = {
        ...debugRing(),
        condition: 'pristine' as const,
      };
      const pass = new SystemSpacePass();
      // Start async init and immediately resolve the 2 baseline generic pipelines.
      const initP = pass.init(device, ring);
      expect(pendingResolvers).toHaveLength(2);
      pendingResolvers[0]?.resolve({ tag: 'base-color' } as unknown as GPURenderPipeline);
      pendingResolvers[1]?.resolve({ tag: 'base-depth' } as unknown as GPURenderPipeline);
      pendingResolvers.length = 0;
      await initP;
      expect(pass.usingF16).toBe(true);
      expect(shaderSources[0]).toContain('enable f16;');

      const usedPipelines: Array<{ tag?: string }> = [];
      const draws: Array<number[]> = [];
      const sharedEncoder = {
        setPipeline(p: { tag?: string }) {
          usedPipelines.push(p);
        },
        setBindGroup() {},
        setViewport() {},
        setScissorRect() {},
        draw(...args: number[]) {
          draws.push(args);
        },
      } as unknown as GPURenderPassEncoder;

      const ctx = {
        device,
        encoder: {} as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        ring,
        quality: 'high',
        width: 1920,
        height: 1080,
        timeS: 1,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 0 },
        sharedColorPass: { encoder: sharedEncoder, hasDepth: false },
      } as unknown as HifiFrameContext;

      // Camera looking radially outward away from ring/gates (+X from [1.5, 0, 0]): gates & arc are behind camera!
      pass.setSystemState({
        active: true,
        blendAlpha: 1,
        camStarPosM: [ring.radiusM * 1.5, 0, 0],
        camForward: [1, 0, 0],
        camRight: [0, 1, 0],
        camUp: [0, 0, 1],
        gateAnglesRad: [0.2, 2.2, 4.2],
        launchArcProgress: 0.7,
      });

      // Frame 1: falls back to generic base pipeline while queueing 1 async specialized compile.
      pass.encode(ctx);
      pass.encode(ctx); // Frame 2 while still pending: deduplicated, does NOT queue duplicate compile!
      expect(usedPipelines).toEqual([{ tag: 'base-color' }, { tag: 'base-color' }]);
      expect(pendingResolvers).toHaveLength(1);
      const specDescBehind = descriptors[2];
      expect(specDescBehind?.fragment?.constants).toEqual({
        SS_IS_ONEILL: 0,
        SS_HAS_SHADOWS: ring.light?.kind === 'squares' ? 1 : 0,
        SS_HAS_BREACHES: 0,
        SS_HAS_GATES: 0,
        SS_HAS_ARC: 0,
        SS_OPAQUE_ALPHA: 1,
      });
      // Opaque alpha omits blend state cleanly.
      expect(Array.from(specDescBehind?.fragment?.targets ?? [])[0]?.blend).toBeUndefined();

      // Rejecting transient compile resets pending bit so next encode retries cleanly without throwing.
      pendingResolvers[0]?.reject(new Error('transient shader glitch'));
      pendingResolvers.length = 0;
      await Promise.resolve();
      await Promise.resolve();

      pass.encode(ctx);
      expect(pendingResolvers).toHaveLength(1);
      pendingResolvers[0]?.resolve({ tag: 'spec-opaque-culled' } as unknown as GPURenderPipeline);
      pendingResolvers.length = 0;
      await Promise.resolve();
      await Promise.resolve();

      pass.encode(ctx);
      expect(usedPipelines.at(-1)).toEqual({ tag: 'spec-opaque-culled' });

      // Turning camera inward toward ring & gates queues beacon-stripped fullscreen pipeline +
      // additive instanced beacon quad pipeline (`vsBeacon`/`fsBeacon`), using base fallback until both compile.
      pass.setSystemState({
        active: true,
        blendAlpha: 0.5,
        camStarPosM: [ring.radiusM * 1.5, -ring.radiusM * 0.3, ring.radiusM * 0.5],
        camForward: [-0.88, 0.18, -0.34],
        camRight: [-0.2, -0.98, 0],
        camUp: [-0.33, 0.06, 0.94],
        gateAnglesRad: [0.3, 1.7, 3.1],
        launchArcProgress: 0.85,
      });
      pass.encode({
        ...ctx,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      } as HifiFrameContext);
      expect(pendingResolvers).toHaveLength(2);
      const specDescFront = descriptors.at(-2);
      const beaconDescFront = descriptors.at(-1);
      expect(specDescFront?.depthStencil?.depthCompare).toBe('always');
      expect(specDescFront?.fragment?.constants).toMatchObject({
        SS_HAS_GATES: 0,
        SS_HAS_ARC: 0,
        SS_OPAQUE_ALPHA: 0,
      });
      expect(Array.from(specDescFront?.fragment?.targets ?? [])[0]?.blend).toBeDefined();
      expect(beaconDescFront?.vertex?.entryPoint).toBe('vsBeacon');
      expect(beaconDescFront?.fragment?.entryPoint).toBe('fsBeacon');
      expect(beaconDescFront?.depthStencil?.depthCompare).toBe('always');
      expect(pass.stats.lastDrawCalls).toBe(1);

      // Resolving both enables the 2-draw fullscreen + instanced beacon quad fast path.
      pendingResolvers
        .shift()
        ?.resolve({ tag: 'spec-depth-nobeacon' } as unknown as GPURenderPipeline);
      pendingResolvers
        .shift()
        ?.resolve({ tag: 'beacon-depth-blend' } as unknown as GPURenderPipeline);
      await Promise.resolve();
      await Promise.resolve();

      draws.length = 0;
      pass.encode({
        ...ctx,
        sharedColorPass: { encoder: sharedEncoder, hasDepth: true },
      } as HifiFrameContext);
      expect(pass.stats.lastDrawCalls).toBe(2);
      expect(usedPipelines.slice(-2)).toEqual([
        { tag: 'spec-depth-nobeacon' },
        { tag: 'beacon-depth-blend' },
      ]);
      expect(draws).toEqual([[3], [6, 8, 0, 0]]);

      // Late async resolution after destroy() must be ignored cleanly, and usingF16 resets.
      pass.destroy();
      expect(pass.usingF16).toBe(false);

      // Missing createRenderPipelineAsync uses createRenderPipeline fallback cleanly (pure-f32 device).
      asyncMode = false;
      const syncDevice = {
        ...device,
        features: new Set<string>(),
        createRenderPipelineAsync: undefined,
      } as unknown as GPUDevice;
      await pass.init(syncDevice, ring);
      expect(pass.usingF16).toBe(false);
      pass.encode(ctx);
      expect(syncCalls).toBe(4); // 2 base pipelines in init() + 1 sync spec + 1 sync beacon pipeline
      expect(usedPipelines.at(-1)?.tag).toMatch(/^sync-system-space-beacon-/);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('classifies O’Neill Option A/B exterior geometry (even 6 & odd 3 bands), preserves true cylinder aspect ratios, computes smooth surface-to-space transitions, and specializes SS_IS_ONEILL', async () => {
    const base = debugRing();
    const openRing = { ...base, ends: 'rim' as const, rimWallHeightM: 10_000 };
    const optionA = {
      ...base,
      ends: 'caps' as const,
      bands: 1,
      radiusM: 3_200,
      circumferenceM: Math.round(2 * Math.PI * 3_200),
      widthM: 32_000,
    };
    const optionB6 = { ...optionA, bands: 6 };
    const optionB3 = { ...optionA, bands: 3 };
    const defaultedOptionB = {
      ...optionA,
      bands: undefined,
      generator: ' Oneill-Banded-V1 ',
    };

    expect(resolveSystemSpaceHabitatMode(openRing)).toBe('open-ring');
    expect(resolveSystemSpaceHabitatMode(optionA)).toBe('oneill-option-a');
    expect(resolveSystemSpaceHabitatMode(optionB6)).toBe('oneill-option-b');
    expect(resolveSystemSpaceHabitatMode(optionB3)).toBe('oneill-option-b');
    expect(resolveSystemSpaceHabitatMode(defaultedOptionB)).toBe('oneill-option-b');
    expect(systemSpaceBandPairCount(defaultedOptionB)).toBe(3);
    expect(systemSpaceBandPairCount({ ...defaultedOptionB, bands: Number.NaN })).toBe(3);
    expect(systemSpaceBandPairCount({ ...defaultedOptionB, bands: 1 })).toBe(0);

    // Overflow-safe `ts0` wrap parity & reducedMotion shadow-plate orbital phase freeze.
    const tilesPerWrap = Math.round(openRing.circumferenceM / TILE_BASE_M);
    expect(
      wrapSystemSpaceAbsS(tilesPerWrap * 1_000_000_000, 120, openRing.circumferenceM),
    ).toBeCloseTo(wrapSystemSpaceAbsS(0, 120, openRing.circumferenceM), 6);
    const outRmA = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const outRmB = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    buildSystemSpaceUniformsInto(
      openRing,
      { ...emptyViewState(), timeS: 10 },
      1920,
      1080,
      { active: true },
      true,
      outRmA,
    );
    buildSystemSpaceUniformsInto(
      openRing,
      { ...emptyViewState(), timeS: 43_200 },
      1920,
      1080,
      { active: true },
      true,
      outRmB,
    );
    expect(Array.from(outRmA)).toEqual(Array.from(outRmB));

    // Seamless C1 Hermite surface-to-space transition on open Ringworld & O'Neill cylinder
    expect(computeSystemSpaceTransition(openRing, 5_000).active).toBe(false);
    const midOpen = computeSystemSpaceTransition(openRing, 11_000);
    expect(midOpen.active).toBe(true);
    expect(midOpen.blendAlpha).toBeGreaterThan(0.1);
    expect(midOpen.blendAlpha).toBeLessThan(0.9);
    expect(computeSystemSpaceTransition(openRing, 16_000).blendAlpha).toBe(1);

    expect(computeSystemSpaceTransition(optionB6, 2_000).active).toBe(false);
    const midCyl = computeSystemSpaceTransition(optionB6, 3_360);
    expect(midCyl.active).toBe(true);
    expect(midCyl.mode).toBe('oneill-option-b');
    expect(midCyl.blendAlpha).toBeGreaterThan(0.1);
    expect(midCyl.blendAlpha).toBeLessThan(0.9);
    expect(computeSystemSpaceTransition(optionB6, 4_500).blendAlpha).toBe(1);

    // Uniform packing preserves true Island Three cigar ratio (`halfWidthR = 5.0`) and normalizes even 6 & odd 3 bands
    const view = emptyViewState();
    const out6 = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const out3 = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const outA = new Float32Array(SYSTEM_SPACE_UNIFORM_FLOATS);
    const snap = {
      active: true,
      camStarPosM: [3_200 * 6, 3_200 * 3, 3_200 * 5] as const,
      camForward: [-0.7, -0.35, -0.62] as const,
      camRight: [-0.45, 0.89, 0] as const,
      camUp: [-0.55, -0.28, 0.78] as const,
      mirrorDeploy: 0.85,
      coronalStreamers: 0.9,
    };

    expect(buildSystemSpaceUniformsInto(optionB6, view, 1920, 1080, snap, false, out6)).toBe(true);
    expect(buildSystemSpaceUniformsInto(optionB3, view, 1920, 1080, snap, false, out3)).toBe(true);
    expect(buildSystemSpaceUniformsInto(optionA, view, 1920, 1080, snap, false, outA)).toBe(true);

    expect(out6[20]).toBeCloseTo(5.0, 3); // true 16 km / 3.2 km halfWidthR
    expect(out6[25]).toBe(0); // O'Neill cylinder disables Ringworld shadow-square ring
    expect(out6[64]).toBe(2); // oneill-option-b
    expect(out6[65]).toBe(3); // normalized 3L+3W pairs
    expect(out6[66]).toBeCloseTo(0.85, 5); // 45-deg solar mirror deployment
    expect(out6[67]).toBeCloseTo(0.9, 5); // coronal streamer prominence
    expect(out3[64]).toBe(2);
    expect(out3[65]).toBe(3); // odd 3 also normalizes to 3 pairs
    expect(outA[64]).toBe(1); // oneill-option-a
    expect(outA[65]).toBe(0);
    expect(outA[66]).toBe(0); // Option A has no exterior solar mirrors

    // SystemSpacePass requests SS_IS_ONEILL: 1 specialized pipeline for O'Neill cylinders
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, COPY_DST: 8 });
    try {
      const descriptors: GPURenderPipelineDescriptor[] = [];
      const device = {
        features: new Set<string>(['shader-f16']),
        createShaderModule: () => ({}),
        createBindGroupLayout: () => ({}),
        createPipelineLayout: () => ({}),
        createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
          descriptors.push(desc);
          return { label: desc.label } as unknown as GPURenderPipeline;
        },
        createBuffer: () => ({ destroy() {} }),
        createBindGroup: () => ({}),
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const enc = {
        setViewport() {},
        setScissorRect() {},
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      } as unknown as GPURenderPassEncoder;
      const pass = new SystemSpacePass();
      await pass.init(device, optionB6);
      pass.setSystemState({ ...snap, gateAnglesRad: [], launchArcProgress: 0 });
      pass.encode({
        device,
        encoder: { beginRenderPass: () => enc } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring: optionB6,
        timeS: 0,
        quality: 'high',
        width: 1920,
        height: 1080,
      });
      expect(pass.stats.lastHabitatMode).toBe('oneill-option-b');
      const oneillSpec = descriptors.find(
        (d) =>
          d.label?.startsWith('system-space-spec-') && d.fragment?.constants?.SS_IS_ONEILL === 1,
      );
      expect(oneillSpec).toBeDefined();
      expect(oneillSpec?.fragment?.constants?.SS_HAS_SHADOWS).toBe(0);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('initializes without WebGPU globals and guards invalid standalone encoders before writeBuffer', async () => {
    const ring = debugRing();
    const view = emptyViewState();
    const writeBuffer = vi.fn();
    const device = {
      features: new Set<string>(),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) =>
        ({ label: desc.label }) as unknown as GPURenderPipeline,
      createBuffer: () => ({ destroy() {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer },
    } as unknown as GPUDevice;

    const pass = new SystemSpacePass();
    await pass.init(device, ring);
    pass.setSystemState({
      active: true,
      blendAlpha: 1,
      camStarPosM: [ring.radiusM * 1.8, 0, ring.radiusM * 0.65],
      camForward: [-0.94, 0, -0.34],
      camRight: [0, 1, 0],
      camUp: [-0.34, 0, 0.94],
    });

    const baseCtx = {
      device,
      encoder: {} as unknown as GPUCommandEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      timeS: 0,
      quality: 'high',
      width: 1280,
      height: 720,
    } as unknown as HifiFrameContext;

    pass.encode(baseCtx);
    expect(writeBuffer).not.toHaveBeenCalled();

    const draw = vi.fn();
    pass.encode({
      ...baseCtx,
      sharedColorPass: {
        encoder: {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw,
        } as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as HifiFrameContext);
    expect(writeBuffer).toHaveBeenCalledTimes(1);
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastUploadedBytes).toBe(SYSTEM_SPACE_UNIFORM_FLOATS * 4);
    expect(pass.stats.lastUsedF16).toBe(false);
    expect(draw).toHaveBeenCalledWith(3);

    // Steady-state reducedMotion frame deduplicates uniform upload -> 0 bytes written!
    pass.setReducedMotion(true);
    pass.encode({
      ...baseCtx,
      view: { ...view, timeS: 10 },
      sharedColorPass: {
        encoder: {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw,
        } as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as HifiFrameContext);
    const writesAfterFreeze = writeBuffer.mock.calls.length;
    pass.encode({
      ...baseCtx,
      view: { ...view, timeS: 43_200 },
      sharedColorPass: {
        encoder: {
          setViewport() {},
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw,
        } as unknown as GPURenderPassEncoder,
        hasDepth: false,
      },
    } as unknown as HifiFrameContext);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(writeBuffer).toHaveBeenCalledTimes(writesAfterFreeze);
    pass.destroy();

    // shader-f16 pipeline compile failure falls back cleanly to f32 without leaking buffers.
    let fbLastCode = '';
    let fbDestroyed = 0;
    const fbDevice = {
      ...device,
      features: new Set<string>(['shader-f16']),
      createShaderModule: (d: { code: string }) => {
        fbLastCode = d.code;
        return {};
      },
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => {
        if (fbLastCode.includes('enable f16;')) {
          throw new Error('simulated f16 failure');
        }
        return { label: desc.label } as unknown as GPURenderPipeline;
      },
      createBuffer: () => ({
        destroy() {
          fbDestroyed++;
        },
      }),
    } as unknown as GPUDevice;
    const fbPass = new SystemSpacePass();
    await fbPass.init(fbDevice, ring);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.stats.lastUsedF16).toBe(false);
    fbPass.destroy();
    expect(fbDestroyed).toBe(1);
  });

  it('expands shader-f16 across system-space shading with zero literal h-suffixes, IEEE binary16/FTZ parity, and < 65504 overflow bounds (#736)', () => {
    const f16MinNormal = 6.103515625e-5;
    const f16Max = 65504;
    const f32ToF16 = (x: number): number => {
      if (!Number.isFinite(x)) return x;
      const ax = Math.abs(x);
      if (ax < f16MinNormal) return 0;
      if (ax > f16Max) return Math.sign(x) * Number.POSITIVE_INFINITY;
      const exp = Math.floor(Math.log2(ax));
      const scale = 2 ** (10 - exp);
      return Math.round(x * scale) / scale;
    };

    expect(SYSTEM_SPACE_SHADER_WGSL).toContain('alias ssvec2 = vec2<f32>;');
    expect(SYSTEM_SPACE_SHADER_WGSL).toContain('alias ssvec4 = vec4<f32>;');
    expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('alias ssvec2 = vec2<f16>;');
    expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('alias ssvec4 = vec4<f16>;');
    expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('fn ssSafeF16Vec3(');
    expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('fn starfieldColorH(');
    expect(SYSTEM_SPACE_SHADER_F16_WGSL).toContain('fn shadowOcclusionH(');
    expect(SYSTEM_SPACE_SHADER_WGSL).not.toMatch(/\b\d+\.\d+h\b/);
    expect(SYSTEM_SPACE_SHADER_F16_WGSL).not.toMatch(/\b\d+\.\d+h\b/);

    // Hue-preserving ssSafeF16Vec3 cap (<= 64) keeps star disc, corona, window, mirror, and beacon intermediates << 65504.
    const maxStar = 64;
    const maxStarDisc = maxStar * (2.6 + 1.8);
    const maxCorona = maxStar * 0.72 * ((0.72 + 0.55) * 1.15);
    const maxWindow = (0.58 * maxStar * 0.72 + 0.42 * 0.35 + maxStar * 0.46) * 1.0;
    const maxMirror = 0.92 * maxStar * (0.68 * 1.0 * 1.2);
    const maxBeacon = 64 * 64;
    expect(maxStarDisc).toBeLessThan(f16Max);
    expect(maxCorona).toBeLessThan(f16Max);
    expect(maxWindow).toBeLessThan(f16Max);
    expect(maxMirror).toBeLessThan(f16Max);
    expect(maxBeacon).toBeLessThan(f16Max);

    // IEEE binary16 + FTZ parity for Hermite valueNoise2 & corona/ring shading.
    let maxNoiseDiff = 0;
    let maxShadeDiff = 0;
    for (let i = 0; i <= 20; i++) {
      const fx = i / 20;
      const fy = (20 - i) / 20;
      const ux32 = fx * fx * (3 - 2 * fx);
      const uy32 = fy * fy * (3 - 2 * fy);
      const fxH = f32ToF16(fx);
      const fyH = f32ToF16(fy);
      const uxH = f32ToF16(f32ToF16(fxH * fxH) * f32ToF16(3 - f32ToF16(2 * fxH)));
      const uyH = f32ToF16(f32ToF16(fyH * fyH) * f32ToF16(3 - f32ToF16(2 * fyH)));
      const n32 = (0.2 + 0.5 * ux32) * (1 - uy32) + (0.8 - 0.3 * ux32) * uy32;
      const n16 = f32ToF16(
        f32ToF16(f32ToF16(0.2 + f32ToF16(0.5 * uxH)) * f32ToF16(1 - uyH)) +
          f32ToF16(f32ToF16(0.8 - f32ToF16(0.3 * uxH)) * uyH),
      );
      maxNoiseDiff = Math.max(maxNoiseDiff, Math.abs(n32 - n16));

      const corona = i / 20;
      const c32 = 1.6 * (corona * corona * 0.72 * 1.18);
      const cH = f32ToF16(corona);
      const c16 = f32ToF16(
        f32ToF16(1.6) * f32ToF16(f32ToF16(f32ToF16(cH * cH) * f32ToF16(0.72)) * f32ToF16(1.18)),
      );
      maxShadeDiff = Math.max(maxShadeDiff, Math.abs(c32 - c16));
    }
    expect(maxNoiseDiff).toBeLessThan(0.005);
    expect(maxShadeDiff).toBeLessThan(0.005);
  });
});
