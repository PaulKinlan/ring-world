// Unit, lifecycle, fast-skip, WGSL contract, and Rule-9 CPU budget tests for ValleyMistPass (`?flags=valley-mist`).
import { type FrameContext, PASS_ORDER, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  computeValleyMistStrength,
  packValleyMistUniforms,
  shouldSkipValleyMist,
} from './model.ts';
import createValleyMistPass, {
  buildValleyMistShaderWgsl,
  flag,
  VALLEY_MIST_PASS_ORDER,
  VALLEY_MIST_SHADER_WGSL,
  type ValleyMistPass,
} from './pass.ts';
import {
  VALLEY_MIST_CEILING_M,
  VALLEY_MIST_FLAG,
  VALLEY_MIST_MAX_ALPHA,
  VALLEY_MIST_MAX_CAM_H_M,
  VALLEY_MIST_MAX_SUN_Z,
  VALLEY_MIST_UNIFORM_FLOATS,
} from './types.ts';

function makeSpec(seed = 4455667n): RingSpec {
  const base = ringSpecFromName('valley-mist-test', { ringClass: 'small' }).spec;
  return {
    ...base,
    seed,
    oceanFraction: 0.45,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

describe('valley-mist model, fast-skip gates, and WCAG alpha cap', () => {
  it('auto-discovers strictly behind ?flags=valley-mist at order 302 (between atmosphere and waterfalls/clouds)', () => {
    expect(flag).toBe(VALLEY_MIST_FLAG);
    expect(VALLEY_MIST_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 2);
    expect(VALLEY_MIST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(VALLEY_MIST_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds);

    const discovered = discoverPasses();
    expect(enabledPasses(discovered, new Set()).some((p) => p.id === 'valley-mist')).toBe(false);
    const entry = enabledPasses(discovered, new Set([VALLEY_MIST_FLAG])).find(
      (p) => p.id === 'valley-mist',
    );
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.order).toBe(VALLEY_MIST_PASS_ORDER);
    pass?.destroy();
  });

  it('fast-skips airless worlds, dry deserts, bright high noon, and extreme orbit altitudes', () => {
    const spec = makeSpec();
    expect(shouldSkipValleyMist(spec, VALLEY_MIST_MAX_SUN_Z + 0.02, 80)).toBe(true);
    expect(shouldSkipValleyMist(spec, 0.85, 80)).toBe(true);
    expect(shouldSkipValleyMist(spec, 0.12, VALLEY_MIST_MAX_CAM_H_M + 1)).toBe(true);
    expect(shouldSkipValleyMist(spec, 0.12, Number.NaN)).toBe(true);
    expect(
      shouldSkipValleyMist(
        { ...spec, atmosphere: { ...spec.atmosphere, density: 0.01 } },
        0.12,
        80,
      ),
    ).toBe(true);
    expect(shouldSkipValleyMist({ ...spec, oceanFraction: 0.005 }, 0.12, 80)).toBe(true);

    // Golden dawn / cool blue-hour dusk activate cleanly and burn off monotonically toward noon.
    expect(shouldSkipValleyMist(spec, 0.12, 80)).toBe(false);
    expect(shouldSkipValleyMist(spec, -0.05, 320)).toBe(false);
    const dawn = computeValleyMistStrength(0.12, 0.9, 0.7, 1.0);
    const midMorning = computeValleyMistStrength(0.42, 1.0, 0.9, 1.0);
    const noon = computeValleyMistStrength(0.65, 1.0, 1.0, 1.0);
    expect(dawn).toBeGreaterThan(0.7);
    expect(midMorning).toBeGreaterThan(0);
    expect(dawn).toBeGreaterThan(midMorning);
    expect(noon).toBe(0);
    expect(computeValleyMistStrength(0.12, 0.9, 0.7, 0.01)).toBe(0);
  });

  it('sanitizes non-finite uniforms and runs well under CPU budget via measureBudget', async () => {
    const buf = new Float32Array(VALLEY_MIST_UNIFORM_FLOATS);
    packValleyMistUniforms(buf, {
      camAbsS: Number.NaN,
      camU: Number.POSITIVE_INFINITY,
      camH: Number.NEGATIVE_INFINITY,
      animTimeS: Number.NaN,
      mistStrength: Number.NaN,
      sunDir: [Number.NaN, Number.POSITIVE_INFINITY, Number.NaN],
      sunVis: Number.NaN,
      starRGB: [Number.NaN, -1, Number.POSITIVE_INFINITY],
      warmth: Number.NaN,
      tintRGB: [Number.NaN, Number.NaN, -5],
      skyLight: Number.NaN,
      windS: Number.NaN,
      windU: Number.NaN,
      radiusM: -100,
      reducedMotion: true,
    });
    for (let i = 0; i < buf.length; i++) {
      expect(Number.isFinite(buf[i])).toBe(true);
    }
    expect(buf[3]).toBe(0); // reducedMotion freezes wrapped time to 0
    expect(buf[5]).toBe(VALLEY_MIST_CEILING_M);
    expect(buf[7]).toBeCloseTo(VALLEY_MIST_MAX_ALPHA, 5);
    expect(buf[23]).toBe(1);

    const n = 25_000;
    const m = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          packValleyMistUniforms(buf, {
            camAbsS: k * 19.1,
            camU: (k % 17) * 14,
            camH: 95,
            animTimeS: k * 0.05,
            mistStrength: 0.85,
            sunDir: [0.95, 0.1, 0.14],
            sunVis: 0.85,
            starRGB: [1, 0.96, 0.9],
            warmth: 0.75,
            tintRGB: [0.45, 0.65, 0.95],
            skyLight: 0.65,
            windS: 2.4,
            windU: -0.5,
            radiusM: 120_000,
            reducedMotion: false,
          });
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const nsPerFrame = (m.normalisedMs * 1e6) / n;
    // Real budget <= 1,500 ns per frame; CI 10x cap 15,000 ns.
    console.log(`ValleyMistPass CPU pack: ${nsPerFrame.toFixed(0)} ns/frame (norm)`);
    expect(nsPerFrame).toBeLessThan(15_000);
  });
});

describe('ValleyMistPass lifecycle, coalescing, and WGSL safety (Node mock GPU)', () => {
  it('skips high noon with 0 draws, coalesces at dawn/dusk, cancels stale async init, and guards rp.end', async () => {
    expect(VALLEY_MIST_SHADER_WGSL).toContain('if (depth <= 1e-6)');
    expect(VALLEY_MIST_SHADER_WGSL).toContain(
      'if (camH > ceilingM * 1.8 && hitH > ceilingM * 1.25)',
    );
    expect(VALLEY_MIST_SHADER_WGSL).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('dpdx(');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('dpdy(');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('fwidth(');
    expect(VALLEY_MIST_SHADER_WGSL).not.toContain('pow(');

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      let createBufCalls = 0;
      const pending: Array<() => void> = [];
      let drawCalls = 0;
      let sharedDraws = 0;
      let passEnded = 0;
      let rpThrow = false;

      const device = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => {
          createBufCalls++;
          return { destroy: () => {} } as unknown as GPUBuffer;
        },
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((resolve) => {
            pending.push(() => resolve({} as GPURenderPipeline));
          }),
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: { writeBuffer: () => {} },
      } as unknown as GPUDevice;

      const ring = makeSpec();
      const pass = createValleyMistPass() as ValleyMistPass;

      // Cancel mid-async compile: must not allocate paramsBuffer on stale resolve.
      const init1 = pass.init(device, ring);
      pass.destroy();
      pending.shift()?.();
      await init1;
      expect(createBufCalls).toBe(0);

      // Normal init resolves depthless + read-only-depth pipelines.
      const init2 = pass.init(device, ring);
      pending.shift()?.();
      await Promise.resolve();
      pending.shift()?.();
      await init2;
      expect(createBufCalls).toBe(1);

      const encoder = {
        beginRenderPass: () => ({
          setPipeline: () => {},
          setBindGroup: () => {},
          draw: () => {
            drawCalls++;
            if (rpThrow) throw new Error('boom');
          },
          end: () => {
            passEnded++;
          },
        }),
      } as unknown as GPUCommandEncoder;

      const baseCtx: FrameContext = {
        device,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: {
          ts0: 0,
          s: 0,
          u: 0,
          h: 90,
          yaw: 0,
          pitch: -0.1,
          fovRad: 1,
          timeS: 0,
        } as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 90 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      };

      // High noon (sunDirZ > 0.55) -> 0 GPU draws.
      pass.setDebugOverride({ sunDirZ: 0.85 });
      pass.encode(baseCtx);
      expect(pass.lastDrawn).toBe(false);
      expect(drawCalls).toBe(0);

      // Golden dawn (sunDirZ = 0.12) -> draws standalone and closes rp cleanly.
      pass.setDebugOverride({ sunDirZ: 0.12 });
      pass.encode(baseCtx);
      expect(pass.lastDrawn).toBe(true);
      expect(pass.lastCoalesced).toBe(false);
      expect(drawCalls).toBe(1);
      expect(passEnded).toBe(1);

      // Shared color pass -> coalesces cleanly with 0 extra render passes.
      pass.encode({
        ...baseCtx,
        sharedColorPass: {
          hasDepth: false,
          encoder: {
            setViewport: () => {},
            setScissorRect: () => {},
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              sharedDraws++;
            },
          } as unknown as GPURenderPassEncoder,
        },
      } as unknown as FrameContext);
      expect(pass.lastDrawn).toBe(true);
      expect(pass.lastCoalesced).toBe(true);
      expect(sharedDraws).toBe(1);

      // Exception during standalone draw still runs rp.end() via finally.
      rpThrow = true;
      expect(() => pass.encode(baseCtx)).toThrow('boom');
      expect(passEnded).toBe(2);

      pass.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });

  it('gates shader-f16 on device.features, preserves pure-f32 fallback, and specializes early-Z read-only depth', async () => {
    const f32Wgsl = buildValleyMistShaderWgsl(false);
    const f16Wgsl = buildValleyMistShaderWgsl(true);

    expect(f32Wgsl).toBe(VALLEY_MIST_SHADER_WGSL);
    expect(f32Wgsl.startsWith('enable f16;')).toBe(false);
    expect(f32Wgsl).not.toContain('discard;');
    expect(f32Wgsl).toContain('alias vm_f = f32;');
    expect(f32Wgsl).toContain('override VM_EARLY_Z: bool = false;');

    expect(f16Wgsl.startsWith('enable f16;\n')).toBe(true);
    expect(f16Wgsl).toContain('alias vm_f = f16;');
    expect(f16Wgsl).toContain('bitcast<vec2<f16>>');
    expect(f16Wgsl).toContain('if (depth <= 1e-6)');
    expect(f16Wgsl).toContain('if (camH > ceilingM * 1.8 && hitH > ceilingM * 1.25)');
    expect(f16Wgsl).toContain('if (dims.x <= 0 || dims.y <= 0)');
    expect(f16Wgsl).not.toContain('dpdx(');
    expect(f16Wgsl).not.toContain('dpdy(');
    expect(f16Wgsl).not.toContain('fwidth(');
    expect(f16Wgsl).not.toContain('pow(');
    expect(f16Wgsl).not.toContain('discard;');

    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevBuf = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 64, COPY_DST: 8 };

    try {
      const makeMockDevice = (hasF16: boolean) => {
        const shaderCodes: string[] = [];
        const pipeDescs: GPURenderPipelineDescriptor[] = [];
        let bglEntries: readonly GPUBindGroupLayoutEntry[] = [];
        const device = {
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createShaderModule: (desc: GPUShaderModuleDescriptor) => {
            shaderCodes.push(desc.code);
            return {} as GPUShaderModule;
          },
          createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
            bglEntries = [...desc.entries];
            return {} as GPUBindGroupLayout;
          },
          createPipelineLayout: () => ({}) as GPUPipelineLayout,
          createBuffer: () => ({ destroy: () => {} }) as unknown as GPUBuffer,
          createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
            pipeDescs.push(desc);
            return { label: desc.label } as unknown as GPURenderPipeline;
          },
          createBindGroup: () => ({}) as GPUBindGroup,
          queue: { writeBuffer: () => {} },
        } as unknown as GPUDevice;
        return { device, shaderCodes, pipeDescs, getBglEntries: () => bglEntries };
      };

      const ring = makeSpec();

      // 1. Device with shader-f16 -> compiles enable f16 WGSL and early-Z read-only-depth pipeline.
      const m16 = makeMockDevice(true);
      const pass16 = createValleyMistPass() as ValleyMistPass;
      await pass16.init(m16.device, ring);
      expect(pass16.lastShaderF16).toBe(true);
      expect(m16.shaderCodes[0]?.startsWith('enable f16;\n')).toBe(true);
      expect(m16.getBglEntries()[0]?.visibility).toBe(1 | 2);
      expect(m16.pipeDescs.length).toBe(2);
      expect(m16.pipeDescs[0]?.fragment?.constants?.VM_EARLY_Z).toBe(0);
      expect(m16.pipeDescs[0]?.depthStencil).toBeUndefined();
      expect(m16.pipeDescs[1]?.fragment?.constants?.VM_EARLY_Z).toBe(1);
      expect(m16.pipeDescs[1]?.depthStencil).toEqual({
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'less',
      });

      // Standalone draw attaches read-only depth stencil and uses the early-Z pipeline.
      let seenDesc: GPURenderPassDescriptor | undefined;
      let seenPipeLabel: string | undefined;
      const standaloneEnc = {
        beginRenderPass: (d: GPURenderPassDescriptor) => {
          seenDesc = d;
          return {
            setPipeline: (p: GPURenderPipeline) => {
              seenPipeLabel = (p as unknown as { label?: string }).label;
            },
            setBindGroup: () => {},
            draw: () => {},
            end: () => {},
          };
        },
      } as unknown as GPUCommandEncoder;
      const depthView = {} as GPUTextureView;
      pass16.setDebugOverride({ sunDirZ: 0.12 });
      pass16.encode({
        device: m16.device,
        encoder: standaloneEnc,
        colorView: {} as GPUTextureView,
        depthView,
        frameUniforms: {} as GPUBuffer,
        view: {
          ts0: 0,
          s: 0,
          u: 0,
          h: 90,
          yaw: 0,
          pitch: -0.1,
          fovRad: 1,
          timeS: 0,
        } as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 90 },
        ring,
        timeS: 0,
        quality: 'high',
        width: 1280,
        height: 720,
      });
      expect(seenDesc?.depthStencilAttachment?.depthReadOnly).toBe(true);
      expect(seenPipeLabel).toBe('valley-mist (ro-depth)');
      // View references are cleared in finally.
      expect(seenDesc?.depthStencilAttachment?.view).toBeUndefined();

      pass16.destroy();
      expect(pass16.lastShaderF16).toBe(false);

      // 2. Device without shader-f16 -> pure-f32 fallback.
      const m32 = makeMockDevice(false);
      const pass32 = createValleyMistPass() as ValleyMistPass;
      await pass32.init(m32.device, ring);
      expect(pass32.lastShaderF16).toBe(false);
      expect(m32.shaderCodes[0]).toBe(VALLEY_MIST_SHADER_WGSL);
      pass32.destroy();
    } finally {
      if (prevStage === undefined) delete g.GPUShaderStage;
      else g.GPUShaderStage = prevStage;
      if (prevBuf === undefined) delete g.GPUBufferUsage;
      else g.GPUBufferUsage = prevBuf;
    }
  });
});
