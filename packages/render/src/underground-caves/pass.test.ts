import type { FrameContext, RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  flag,
  UNDERGROUND_CAVES_PASS_ORDER,
  UNDERGROUND_CAVES_SHADER_WGSL,
  UndergroundCavesPass,
} from './pass.ts';

function makeMockDevice(failPipeline = false): {
  device: GPUDevice;
  destroyedBuffers: string[];
} {
  const destroyedBuffers: string[] = [];
  let seq = 0;
  const device = {
    createShaderModule: () => ({}) as GPUShaderModule,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createBuffer(desc: GPUBufferDescriptor) {
      const id = `${desc.label ?? 'buf'}-${++seq}`;
      return {
        label: id,
        destroy() {
          destroyedBuffers.push(id);
        },
      } as unknown as GPUBuffer;
    },
    createRenderPipeline() {
      if (failPipeline) throw new Error('simulated pipeline error');
      return {} as GPURenderPipeline;
    },
    queue: { writeBuffer() {} },
  } as unknown as GPUDevice;
  return { device, destroyedBuffers };
}

describe('UndergroundCavesPass lifecycle (Node)', () => {
  it('exports the underground-caves flag and releases uniform buffers on destroy or init error', async () => {
    expect(flag).toBe('underground-caves');
    expect(UNDERGROUND_CAVES_PASS_ORDER).toBeGreaterThan(310);
    expect(UNDERGROUND_CAVES_PASS_ORDER).toBeLessThan(800);

    const ring = debugRing();
    const ok = makeMockDevice(false);
    const pass = new UndergroundCavesPass();
    // Ensure GPUShaderStage / GPUBufferUsage exist in Node fake-device run.
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevUsage = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      await pass.init(ok.device, ring);
      pass.destroy();
      expect(ok.destroyedBuffers).toEqual(['underground-caves-uniforms-1']);

      const failing = makeMockDevice(true);
      await expect(pass.init(failing.device, ring)).rejects.toThrow(/simulated pipeline error/);
      expect(failing.destroyedBuffers).toEqual(['underground-caves-uniforms-1']);
    } finally {
      g.GPUShaderStage = prevStage;
      g.GPUBufferUsage = prevUsage;
    }
  });

  it('sizes coalesced viewport/scissor from internal targets under TAA dynres, cancels stale async init, and closes standalone pass on throw (#1290)', async () => {
    const ring = debugRing();
    const pass = new UndergroundCavesPass();
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevUsage = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      // 1. Stale async init destroyed mid-flight releases its paramsBuffer cleanly.
      let resolveStale!: (p: GPURenderPipeline) => void;
      const staleDestroyed: string[] = [];
      const asyncDevice = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer(desc: GPUBufferDescriptor) {
          return {
            destroy() {
              staleDestroyed.push(desc.label ?? 'buf');
            },
          } as unknown as GPUBuffer;
        },
        createRenderPipelineAsync() {
          return new Promise<GPURenderPipeline>((res) => {
            resolveStale = res;
          });
        },
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const pendingInit = pass.init(asyncDevice, ring);
      pass.destroy();
      resolveStale({} as GPURenderPipeline);
      await pendingInit;
      expect(staleDestroyed).toEqual(['underground-caves-uniforms']);

      // 2. Coalesced sharedColorPass uses targets.internalWidth/Height instead of output ctx.width/Height.
      const ok = makeMockDevice(false);
      (ok.device as unknown as { createBindGroup: () => GPUBindGroup }).createBindGroup = () =>
        ({}) as GPUBindGroup;
      await pass.init(ok.device, ring);
      pass.setDebugOverride({ depthBelowM: 25, enclosure: 0.9 });
      const sharedCalls: string[] = [];
      const sharedPass = {
        setViewport(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`viewport:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`scissor:${x},${y},${w},${h}`);
        },
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      } as unknown as GPURenderPassEncoder;

      pass.encode({
        device: ok.device,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -25 },
        quality: 'high',
        width: 2560,
        height: 1440,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: -25, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
        targets: {
          internalWidth: 1280,
          internalHeight: 720,
          outputWidth: 2560,
          outputHeight: 1440,
        },
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext);
      expect(sharedCalls).toEqual(['viewport:0,0,1280,720', 'scissor:0,0,1280,720']);

      // 3. Standalone beginRenderPass closes pass and clears #colorAttachment.view on draw throw.
      let ended = 0;
      let lastDesc: GPURenderPassDescriptor | undefined;
      expect(() =>
        pass.encode({
          device: ok.device,
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          ring,
          origin: { absS: 0, u: 0, h: -25 },
          quality: 'high',
          width: 1280,
          height: 720,
          timeS: 10,
          view: { ts0: 0, s: 0, u: 0, h: -25, yaw: 0, pitch: 0 },
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              lastDesc = desc;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {
                  throw new Error('simulated cave draw throw');
                },
                end() {
                  ended++;
                },
              };
            },
          } as unknown as GPUCommandEncoder,
        } as unknown as FrameContext),
      ).toThrow(/simulated cave draw throw/);
      expect(ended).toBe(1);
      const att = Array.from(lastDesc?.colorAttachments ?? [])[0];
      expect(att?.view).toBeUndefined();

      // 4. Partial `targets` falls back to ctx.width/ctx.height, and beginRenderPass throw clears #colorAttachment.view (#1596).
      sharedCalls.length = 0;
      pass.encode({
        device: ok.device,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -25 },
        quality: 'high',
        width: 1920,
        height: 1080,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: -25, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
        targets: {} as unknown as HifiFrameContext['targets'],
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext);
      expect(sharedCalls).toEqual(['viewport:0,0,1920,1080', 'scissor:0,0,1920,1080']);

      let throwDesc: GPURenderPassDescriptor | undefined;
      expect(() =>
        pass.encode({
          device: ok.device,
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color-throw' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          ring,
          origin: { absS: 0, u: 0, h: -25 },
          quality: 'high',
          width: 1280,
          height: 720,
          timeS: 10,
          view: { ts0: 0, s: 0, u: 0, h: -25, yaw: 0, pitch: 0 },
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              throwDesc = desc;
              throw new Error('simulated beginRenderPass throw');
            },
          } as unknown as GPUCommandEncoder,
        } as unknown as FrameContext),
      ).toThrow(/simulated beginRenderPass throw/);
      const throwAtt = Array.from(throwDesc?.colorAttachments ?? [])[0];
      expect(throwAtt?.view).toBeUndefined();

      // 5. WGSL guards box divisors, singular centerClip.w, empty depthDims, u32 cast & freq clamp (#1596, #2068).
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('max(cave.box.x, 1e-4)');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('max(cave.box.y, 1e-4)');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('centerClip.w <= 1e-6');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('depthDims.x > 0 && depthDims.y > 0');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('dims.x <= 0 || dims.y <= 0');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('u32(clamp(cave.box.z, 0.0, 1.0) * 65535.0)');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('clamp(cave.box.w / 0.45, 0.0, 1.0)');

      pass.destroy();
    } finally {
      g.GPUShaderStage = prevStage;
      g.GPUBufferUsage = prevUsage;
    }
  });

  it('releases paramsBuffer on createPipelineLayout throw, isolates destroy/end throws, and handles 0/NaN targets + extreme ts0 (#2068)', async () => {
    const ring = debugRing();
    const pass = new UndergroundCavesPass();
    const g = globalThis as Record<string, unknown>;
    const prevStage = g.GPUShaderStage;
    const prevUsage = g.GPUBufferUsage;
    g.GPUShaderStage = { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x08 };
    try {
      // 1. Throwing createPipelineLayout destroys paramsBuffer even when buffer.destroy() also throws.
      let destroyCalls = 0;
      const layoutFailDevice = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout() {
          throw new Error('simulated pipelineLayout error');
        },
        createBuffer() {
          return {
            destroy() {
              destroyCalls++;
              throw new Error('simulated destroy throw');
            },
          } as unknown as GPUBuffer;
        },
        createRenderPipeline: () => ({}) as GPURenderPipeline,
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      await expect(pass.init(layoutFailDevice, ring)).rejects.toThrow(
        /simulated pipelineLayout error/,
      );
      expect(destroyCalls).toBe(1);

      // 2. Zero/NaN targets.internalWidth/Height fall back to ctx.width/ctx.height, and extreme ts0 wraps finitely.
      const written: Float32Array[] = [];
      let destroyThrows = 0;
      const okDevice = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer() {
          return {
            destroy() {
              destroyThrows++;
              throw new Error('device lost during destroy');
            },
          } as unknown as GPUBuffer;
        },
        createRenderPipeline: () => ({}) as GPURenderPipeline,
        createBindGroup: () => ({}) as GPUBindGroup,
        queue: {
          writeBuffer(_buf: GPUBuffer, _offset: number, data: ArrayBufferView) {
            written.push(new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4));
          },
        },
      } as unknown as GPUDevice;

      await pass.init(okDevice, ring);
      pass.setDebugOverride({ depthBelowM: 30, enclosure: 0.9 });
      const sharedCalls: string[] = [];
      const sharedPass = {
        setViewport(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`viewport:${x},${y},${w},${h}`);
        },
        setScissorRect(x: number, y: number, w: number, h: number) {
          sharedCalls.push(`scissor:${x},${y},${w},${h}`);
        },
        setPipeline() {},
        setBindGroup() {},
        draw() {},
        end() {},
      } as unknown as GPURenderPassEncoder;

      pass.encode({
        device: okDevice,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -30 },
        quality: 'high',
        width: 1440,
        height: 900,
        timeS: 12,
        view: { ts0: 1e308, s: 12, u: 0, h: -30, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
        targets: {
          internalWidth: 0,
          internalHeight: Number.NaN,
          outputWidth: 1440,
          outputHeight: 900,
        },
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext);
      expect(sharedCalls).toEqual(['viewport:0,0,1440,900', 'scissor:0,0,1440,900']);
      expect(written.length).toBe(1);
      const uBuf = written[0];
      expect(uBuf).toBeDefined();
      expect(Number.isFinite(uBuf?.[0])).toBe(true);
      expect(uBuf?.[0]).toBeGreaterThanOrEqual(0);
      expect(uBuf?.[0]).toBeLessThan(1);

      // 3. Throwing rp.end() still clears #colorAttachment.view.
      let endThrowDesc: GPURenderPassDescriptor | undefined;
      expect(() =>
        pass.encode({
          device: okDevice,
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'end-throw' } as unknown as GPUTextureView,
          depthView: {} as GPUTextureView,
          ring,
          origin: { absS: 0, u: 0, h: -30 },
          quality: 'high',
          width: 1280,
          height: 720,
          timeS: 12,
          view: { ts0: 0, s: 0, u: 0, h: -30, yaw: 0, pitch: 0 },
          encoder: {
            beginRenderPass(desc: GPURenderPassDescriptor) {
              endThrowDesc = desc;
              return {
                setPipeline() {},
                setBindGroup() {},
                draw() {},
                end() {
                  throw new Error('simulated rp.end throw');
                },
              };
            },
          } as unknown as GPUCommandEncoder,
        } as unknown as FrameContext),
      ).toThrow(/simulated rp.end throw/);
      expect(Array.from(endThrowDesc?.colorAttachments ?? [])[0]?.view).toBeUndefined();

      // 4. destroy() isolates throwing buffer.destroy(), resets lastInstanceCount/lastCoalesced, and remains idempotent.
      expect(() => pass.destroy()).not.toThrow();
      expect(destroyThrows).toBe(1);
      expect(pass.lastInstanceCount).toBe(0);
      expect(pass.lastCoalesced).toBe(false);
      expect(() => pass.destroy()).not.toThrow();

      // 5. Early dist2/absRelZ WGSL culls + defensive null/NaN viewport/ctx/override guards (#736).
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('if (absRelZ >= maxRelZ)');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain(
        'if (dist2 <= 0.25 || dist2 >= maxDist * maxDist)',
      );
      written.length = 0;
      const guardPass = new UndergroundCavesPass();
      await guardPass.init(okDevice, ring);
      expect(() => guardPass.setRing(null as unknown as RingSpec)).not.toThrow();
      expect(() => guardPass.encode(null as unknown as FrameContext)).not.toThrow();
      expect(() => guardPass.encode({} as unknown as FrameContext)).not.toThrow();

      // Zero/NaN output dimensions skip buffer uploads and draws on both standalone and shared paths.
      guardPass.setDebugOverride({ depthBelowM: 30, enclosure: 0.9 });
      guardPass.encode({
        device: okDevice,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -30 },
        quality: 'high',
        width: Number.NaN,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: -30, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
      } as unknown as FrameContext);
      guardPass.encode({
        device: okDevice,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -30 },
        quality: 'high',
        width: 1280,
        height: 0,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: -30, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext);
      expect(written.length).toBe(0);
      expect(guardPass.lastInstanceCount).toBe(0);

      // Non-finite override falls back to terrain depth rather than poisoning depthBelowM with 0.
      guardPass.setCaveContext(30, 0.9);
      guardPass.setDebugOverride({ depthBelowM: Number.NaN, enclosure: Number.NaN });
      guardPass.encode({
        device: okDevice,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: 0 },
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: 0, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext);
      expect(guardPass.lastInstanceCount).toBeGreaterThan(0);
      guardPass.destroy();

      // 6. Specialization overrides, packed flat VOut, deferred sqrt, and async slot caching (#736).
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('override CAVE_HAS_FUNGAL: bool = true;');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('override CAVE_HAS_MINERAL: bool = true;');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('override CAVE_HAS_EMBER: bool = true;');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain(
        '@location(1) @interpolate(flat) colorShape: vec4<f32>',
      );
      expect(UNDERGROUND_CAVES_SHADER_WGSL).toContain('let invBoxXY = 1.0 / boxXY;');
      expect(UNDERGROUND_CAVES_SHADER_WGSL).not.toContain('discard;');

      const compiledSpecs: Array<Record<string, number> | undefined> = [];
      const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
      const usedPipes: unknown[] = [];
      const specDevice = {
        createShaderModule: () => ({}) as GPUShaderModule,
        createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as GPUPipelineLayout,
        createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
        createBindGroup: () => ({}) as GPUBindGroup,
        createRenderPipelineAsync(desc: GPURenderPipelineDescriptor) {
          compiledSpecs.push(desc.vertex.constants as Record<string, number> | undefined);
          const tag = `pipe-${compiledSpecs.length}`;
          return new Promise<GPURenderPipeline>((res) => {
            if (compiledSpecs.length === 1) {
              res({ tag } as unknown as GPURenderPipeline);
            } else {
              pendingResolvers.push(() => res({ tag } as unknown as GPURenderPipeline));
            }
          });
        },
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;

      const specPass = new UndergroundCavesPass();
      await specPass.init(specDevice, ring);
      expect(compiledSpecs).toEqual([
        { CAVE_HAS_FUNGAL: 1, CAVE_HAS_MINERAL: 1, CAVE_HAS_EMBER: 1 },
      ]);

      // Shallow cave (emberGain <= 0.002) triggers slot 6 async compile once without blocking frame 1.
      specPass.setDebugOverride({ depthBelowM: 16, enclosure: 0.85 });
      const specSharedPass = {
        setViewport() {},
        setScissorRect() {},
        setPipeline(p: unknown) {
          usedPipes.push(p);
        },
        setBindGroup() {},
        draw() {},
        end() {},
      } as unknown as GPURenderPassEncoder;
      const shallowCtx = {
        device: specDevice,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        ring,
        origin: { absS: 0, u: 0, h: -16 },
        quality: 'high',
        width: 1280,
        height: 720,
        timeS: 10,
        view: { ts0: 0, s: 0, u: 0, h: -16, yaw: 0, pitch: 0 },
        encoder: {} as GPUCommandEncoder,
        sharedColorPass: { encoder: specSharedPass, hasDepth: false },
      } as unknown as HifiFrameContext;

      specPass.encode(shallowCtx);
      specPass.encode(shallowCtx);
      expect(compiledSpecs).toEqual([
        { CAVE_HAS_FUNGAL: 1, CAVE_HAS_MINERAL: 1, CAVE_HAS_EMBER: 1 },
        { CAVE_HAS_FUNGAL: 1, CAVE_HAS_MINERAL: 1, CAVE_HAS_EMBER: 0 },
      ]);
      expect(usedPipes[0]).toEqual({ tag: 'pipe-1' });
      expect(usedPipes[1]).toEqual({ tag: 'pipe-1' });

      pendingResolvers[0]?.({} as GPURenderPipeline);
      await Promise.resolve();
      await Promise.resolve();
      specPass.encode(shallowCtx);
      expect(usedPipes[2]).toEqual({ tag: 'pipe-2' });

      // Vacuum ring (fungalGain == 0, emberGain == 0) cancelled by destroy() ignores late resolve.
      const vacRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
      specPass.setRing(vacRing);
      specPass.encode({ ...shallowCtx, ring: vacRing });
      expect(compiledSpecs.length).toBe(3);
      expect(compiledSpecs[2]).toEqual({
        CAVE_HAS_FUNGAL: 0,
        CAVE_HAS_MINERAL: 1,
        CAVE_HAS_EMBER: 0,
      });
      specPass.destroy();
      pendingResolvers[1]?.({} as GPURenderPipeline);
      await Promise.resolve();
    } finally {
      g.GPUShaderStage = prevStage;
      g.GPUBufferUsage = prevUsage;
    }
  });
});
