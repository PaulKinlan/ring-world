import { type FrameContext, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  AURORA_SEGMENTS_PER_CURTAIN,
  createAuroraPackScratch,
  isRimAuroraPosInOneillWindow,
  MAX_AURORA_CURTAINS,
  packAuroraCurtainsInto,
  RIM_AURORA_STORAGE_FLOATS,
  RIM_AURORA_UNIFORM_FLOATS,
  rimAuroraOneillBandPairCount,
} from './aurora.ts';
import * as localPassModule from './pass.ts';
import defaultCreateRimAuroraPass, {
  buildRimAuroraShaderWgsl,
  createRimAuroraPass,
  flag,
  RIM_AURORA_HDR_CAP,
  RIM_AURORA_PASS_ORDER,
  RIM_AURORA_SHADER_F16_WGSL,
  RIM_AURORA_SHADER_WGSL,
  type RimAuroraPass,
} from './pass.ts';

describe('RimAuroraPass (Node unit)', () => {
  it('registers behind ?flags=rim-aurora at order 340 between clouds and resolve', () => {
    const all = [{ id: 'rim-aurora', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'rim-aurora');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(RIM_AURORA_PASS_ORDER).toBe(PASS_ORDER.clouds + 30);
    expect(RIM_AURORA_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'rim-aurora')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'rim-aurora')).toBe(true);
  });

  it('packs seam-wrapped cylindrical aurora curtains, skips bright noon / vacuum, and enforces WCAG shimmer & reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const uniforms = new Float32Array(RIM_AURORA_UNIFORM_FLOATS);
    const storage = new Float32Array(RIM_AURORA_STORAGE_FLOATS);

    const sampleCurtains = [
      {
        pos: { ts0: 0, s: 40, u: 1200, h: 0 },
        spanS: 4200,
        ribbonHeightM: 1800,
        baseAltitudeM: 1600,
        intensity: 0.9,
        palette: 'violet-magenta' as const,
      },
      {
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        spanS: 1000,
        ribbonHeightM: 1000,
        baseAltitudeM: 1200,
        intensity: 0.8,
        palette: 'emerald-teal' as const,
      },
    ];

    // Vacuum ring skips cleanly.
    const vac = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } },
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.2, eclipseBoost: 0, activityLevel: 0.8 },
      10,
      false,
    );
    expect(vac).toEqual({ instances: 0, reason: 'vacuum' });

    // Closed O'Neill cylinder (`ends === 'caps'`) skips cleanly (hull shields interior).
    const oneill = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      { ...ring, ends: 'caps', bands: 3 },
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.15, eclipseBoost: 0.6, activityLevel: 1.0 },
      10,
      false,
    );
    expect(oneill).toEqual({ instances: 0, reason: 'cylinder-shielded' });

    // Wrecked habitat skips cleanly.
    const wrecked = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      { ...ring, condition: 'wrecked' },
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.15, eclipseBoost: 0.6, activityLevel: 1.0 },
      10,
      false,
    );
    expect(wrecked).toEqual({ instances: 0, reason: 'wrecked' });

    // Bright midday skips cleanly when eclipseBoost <= 0.15.
    const noon = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      ring,
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.99, eclipseBoost: 0, activityLevel: 0.5 },
      10,
      false,
    );
    expect(noon).toEqual({ instances: 0, reason: 'bright-noon' });

    // Total eclipse overrides bright noon and wraps ds across s = 0 seam cleanly.
    const eclipseRes = packAuroraCurtainsInto(
      uniforms,
      storage,
      sampleCurtains,
      ring,
      { ts0: 0, s: C - 30, u: 0, h: 50 },
      { skyLight: 0.98, eclipseBoost: 0.85, activityLevel: 1.0 },
      10,
      true,
    );
    expect(eclipseRes).toEqual({ instances: AURORA_SEGMENTS_PER_CURTAIN, reason: 'ok' });
    expect(storage[0]).toBeCloseTo(70, 2);
    expect(uniforms[2]).toBe(1);
    expect(uniforms[3]).toBe(0);

    // Overflow clamps cleanly at MAX_AURORA_CURTAINS * AURORA_SEGMENTS_PER_CURTAIN.
    const many = Array.from({ length: MAX_AURORA_CURTAINS + 4 }, (_, i) => ({
      pos: { ts0: 0, s: i * 150, u: 800, h: 0 },
      spanS: 2200,
      ribbonHeightM: 1200,
      baseAltitudeM: 1500,
      intensity: 0.85,
      palette: 'solar-storm' as const,
    }));
    const capped = packAuroraCurtainsInto(
      uniforms,
      storage,
      many,
      ring,
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.25, eclipseBoost: 0.4, activityLevel: 0.9 },
      10,
      false,
    );
    expect(capped.instances).toBe(MAX_AURORA_CURTAINS * AURORA_SEGMENTS_PER_CURTAIN);
    expect(uniforms[3]).toBeGreaterThan(0);
    expect(uniforms[3]).toBeCloseTo(0.3, 5);
    expect(uniforms[3]).toBeLessThanOrEqual(0.4);
  });

  it('guards lifecycle, mid-init destroy cancellation, and WGSL cylinderCamRelPos + depthTex bindings', async () => {
    const pass = createRimAuroraPass() as RimAuroraPass;
    expect(RIM_AURORA_SHADER_WGSL).toContain('cylinderCamRelPos(');
    expect(RIM_AURORA_SHADER_WGSL).toContain('textureLoad(depthTex');
    expect(RIM_AURORA_SHADER_WGSL).toContain('AU_USE_HW_EARLY_Z');
    expect(RIM_AURORA_SHADER_WGSL).toContain('auSinT2(');
    expect(RIM_AURORA_SHADER_WGSL).toContain('fn fs(');
    expect(RIM_AURORA_SHADER_WGSL).toContain('AURORA_MAX_HDR_CAP: f32 = 0.30');
    expect(RIM_AURORA_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
    expect(RIM_AURORA_SHADER_WGSL).not.toContain('enable f16;');

    const f16Wgsl = buildRimAuroraShaderWgsl(true);
    expect(f16Wgsl).toContain('enable f16;');
    expect(f16Wgsl).toContain('vec4<f16>');
    expect(f16Wgsl).toContain('vec3<f16>');
    expect(f16Wgsl).not.toMatch(/\bpow\s*\(/);

    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.setActive(false);
    expect(pass.active).toBe(false);
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    pass.setCurtains(null as never);
    pass.setActivity(null);
    pass.destroy();
    pass.destroy();

    const ring = debugRing();
    const pendingResolves: Array<() => void> = [];
    const fakeDevice = {
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          pendingResolves.push(() => resolve({}));
        }),
      createBuffer: () => ({ destroy: () => {} }),
    } as unknown as GPUDevice;

    const initPromise = pass.init(fakeDevice, ring);
    pass.destroy();
    while (pendingResolves.length > 0) pendingResolves.pop()?.();
    await initPromise;
    pass.encode({} as never);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('coalesces depthless/ro-depth pipelines cleanly, packs zero-alloc via scratch, and selects f16 when supported', async () => {
    const pass = createRimAuroraPass() as RimAuroraPass;
    const ring = debugRing();
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    const draws: number[][] = [];
    const selectedLabels: string[] = [];

    const fakeDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async (desc: { label?: string }) => ({ label: desc?.label }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    await pass.init(fakeDevice, ring);
    expect(pass.lastUsedF16).toBe(true);
    pass.setCurtains([
      {
        pos: { ts0: 0, s: 800, u: 0, h: 0 },
        spanS: 2600,
        ribbonHeightM: 1200,
        baseAltitudeM: 1600,
        intensity: 0.9,
        palette: 'emerald-teal',
      },
    ]);
    pass.setActivity({ skyLight: 0.2, eclipseBoost: 0.4, activityLevel: 0.9 });

    pass.encode({
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: false,
        encoder: {
          setViewport: (...args: number[]) => viewports.push(args),
          setScissorRect: (...args: number[]) => scissors.push(args),
          setPipeline: (p: { label?: string }) => selectedLabels.push(p?.label ?? ''),
          setBindGroup: () => {},
          draw: (...args: number[]) => draws.push(args),
        },
      },
    } as never);

    expect(pass.lastCoalesced).toBe(true);
    expect(pass.lastInstanceCount).toBe(AURORA_SEGMENTS_PER_CURTAIN);
    expect(selectedLabels).toEqual(['rim-aurora (depthless)']);
    expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 640, 360]]);
    expect(draws).toEqual([[4, AURORA_SEGMENTS_PER_CURTAIN]]);

    // Coalesced read-only depth selects early-z pipeline (`AU_USE_HW_EARLY_Z = 1`).
    selectedLabels.length = 0;
    pass.encode({
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 1280,
      height: 720,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {} as GPUCommandEncoder,
      targets: { internalWidth: 640, internalHeight: 360 },
      sharedColorPass: {
        hasDepth: true,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport: () => {},
          setScissorRect: () => {},
          setPipeline: (p: { label?: string }) => selectedLabels.push(p?.label ?? ''),
          setBindGroup: () => {},
          draw: () => {},
        },
      },
    } as never);
    expect(selectedLabels).toEqual(['rim-aurora (early-z)']);

    // Zero-alloc scratch pack check + Rule-9 CPU budget.
    const u = new Float32Array(RIM_AURORA_UNIFORM_FLOATS);
    const s = new Float32Array(RIM_AURORA_STORAGE_FLOATS);
    const scratch = createAuroraPackScratch();
    const res = packAuroraCurtainsInto(
      u,
      s,
      [
        {
          pos: { ts0: 0, s: 800, u: 0, h: 0 },
          spanS: 2600,
          ribbonHeightM: 1200,
          baseAltitudeM: 1600,
          intensity: 0.9,
          palette: 'emerald-teal',
        },
      ],
      ring,
      { ts0: 0, s: 0, u: 0, h: 50 },
      { skyLight: 0.2, eclipseBoost: 0.4, activityLevel: 0.9 },
      10,
      false,
      scratch.result,
    );
    expect(res).toBe(scratch.result);
    const packBudget = await measureBudget(
      () => {
        packAuroraCurtainsInto(
          u,
          s,
          [],
          ring,
          { ts0: 0, s: 0, u: 0, h: 50 },
          { skyLight: 0.2, eclipseBoost: 0.4, activityLevel: 0.9 },
          10,
          false,
          scratch.result,
        );
      },
      { rounds: 6, warmups: 2, pauseMs: 1 },
    );
    console.info(`[rim-aurora pack node] normalised=${packBudget.normalisedMs.toFixed(4)} ms`);
    // Real budget < 0.05 ms; Rule-9 10x cap = 0.5 ms
    expect(packBudget.normalisedMs).toBeLessThan(0.5);

    pass.destroy();
    expect(pass.lastUsedF16).toBe(false);
  });

  it('wires VERTEX|FRAGMENT depthTex BGL, zero-discard Early-Z WGSL, standalone 640x360/fallback viewport, guards, and throw cleanup', async () => {
    expect(RIM_AURORA_SHADER_WGSL).not.toMatch(/\bdiscard\s*;/);
    expect(RIM_AURORA_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');

    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    let writeCount = 0;
    let lastPassDesc: GPURenderPassDescriptor | null = null;
    const readPassDesc = () => lastPassDesc as GPURenderPassDescriptor | null;
    let rpViewport: number[] | null = null;
    let rpScissor: number[] | null = null;
    let rpEndCount = 0;
    let throwOnDraw = false;
    let drawnPipe: GPURenderPipeline | null = null;
    const readDrawnLabel = () => (drawnPipe as GPURenderPipeline | null)?.label;

    const rpEnc = {
      setViewport(x: number, y: number, w: number, h: number) {
        rpViewport = [x, y, w, h];
      },
      setScissorRect(x: number, y: number, w: number, h: number) {
        rpScissor = [x, y, w, h];
      },
      setPipeline(p: GPURenderPipeline) {
        drawnPipe = p;
      },
      setBindGroup() {},
      draw() {
        if (throwOnDraw) throw new Error('boom-draw');
      },
      end() {
        rpEndCount++;
      },
    } as unknown as GPURenderPassEncoder;

    const device = {
      features: new Set(['shader-f16']),
      createShaderModule() {
        return {} as GPUShaderModule;
      },
      createBindGroupLayout(d: GPUBindGroupLayoutDescriptor) {
        bglEntries.push([...d.entries]);
        return {} as GPUBindGroupLayout;
      },
      createPipelineLayout() {
        return {} as GPUPipelineLayout;
      },
      createRenderPipelineAsync(d: GPURenderPipelineDescriptor) {
        return Promise.resolve({ label: d.label } as unknown as GPURenderPipeline);
      },
      createBuffer() {
        return { destroy() {} } as unknown as GPUBuffer;
      },
      createBindGroup() {
        return {} as GPUBindGroup;
      },
      queue: {
        writeBuffer() {
          writeCount++;
        },
      },
    } as unknown as GPUDevice;

    const pass = createRimAuroraPass() as RimAuroraPass;
    const ring = debugRing();
    await pass.init(device, ring);

    expect(bglEntries).toHaveLength(1);
    const depthEntry = bglEntries[0]?.find((e) => e.binding === 3);
    expect((depthEntry?.visibility ?? 0) & 0x3).toBe(0x3);

    pass.setCurtains([
      {
        pos: { ts0: 0, s: 800, u: 0, h: 0 },
        spanS: 2600,
        ribbonHeightM: 1200,
        baseAltitudeM: 1600,
        intensity: 0.9,
        palette: 'emerald-teal',
      },
    ]);
    pass.setActivity({ skyLight: 0.2, eclipseBoost: 0.4, activityLevel: 0.9 });

    const baseCtx = {
      ring,
      view: { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.1, fovRad: 1.1, timeS: 10 },
      width: 640,
      height: 360,
      timeS: 10,
      frameUniforms: {} as GPUBuffer,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      encoder: {
        beginRenderPass(d: GPURenderPassDescriptor) {
          lastPassDesc = d;
          return rpEnc;
        },
      } as unknown as GPUCommandEncoder,
      targets: { internalWidth: 320, internalHeight: 180 },
    } as unknown as FrameContext;

    pass.encode(baseCtx);
    expect(readDrawnLabel()).toBe('rim-aurora (early-z)');
    expect(rpViewport).toEqual([0, 0, 320, 180]);
    expect(rpScissor).toEqual([0, 0, 320, 180]);
    const descAfterDraw = readPassDesc();
    expect(descAfterDraw?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(
      (descAfterDraw?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterDraw?.depthStencilAttachment?.view).toBeUndefined();

    // Invalid internal dims fall back cleanly to 640x360 standalone & coalesced without requiring colorView
    pass.encode({
      ...baseCtx,
      targets: { internalWidth: Number.NaN, internalHeight: 0 },
    } as never);
    expect(rpViewport).toEqual([0, 0, 640, 360]);
    expect(rpScissor).toEqual([0, 0, 640, 360]);

    let sharedVp: number[] | null = null;
    pass.encode({
      ...baseCtx,
      colorView: undefined,
      targets: { internalWidth: 0, internalHeight: Number.NaN },
      sharedColorPass: {
        hasDepth: true,
        hasReadOnlyDepth: true,
        encoder: {
          setViewport(x: number, y: number, w: number, h: number) {
            sharedVp = [x, y, w, h];
          },
          setScissorRect() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
        },
      },
    } as never);
    expect(pass.lastCoalesced).toBe(true);
    expect(sharedVp).toEqual([0, 0, 640, 360]);

    const writesBeforeGuard = writeCount;
    pass.encode({ ...baseCtx, frameUniforms: undefined } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...baseCtx, colorView: undefined } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...baseCtx, encoder: {} } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    expect(writeCount).toBe(writesBeforeGuard);

    throwOnDraw = true;
    const endsBefore = rpEndCount;
    expect(() => pass.encode(baseCtx)).toThrow('boom-draw');
    expect(rpEndCount).toBe(endsBefore + 1);
    const descAfterThrow = readPassDesc();
    expect(
      (descAfterThrow?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterThrow?.depthStencilAttachment?.view).toBeUndefined();
    pass.destroy();
  });

  it('enforces hue-preserving HDR cap, f16 pre-cast clamps, usingF16 alias, options factory & defaulted Option B helpers', async () => {
    // 1. Hue-preserving HDR clamp, prebuilt F16 export & f16 pre-cast clamps.
    expect(RIM_AURORA_HDR_CAP).toBe(0.3);
    expect(RIM_AURORA_SHADER_F16_WGSL).toBe(buildRimAuroraShaderWgsl(true));
    expect(RIM_AURORA_SHADER_WGSL).toContain('fn clampAuroraHdr(');
    expect(RIM_AURORA_SHADER_WGSL).toContain('vec3<f32>(64.0)');
    const wgslNoComments = RIM_AURORA_SHADER_WGSL.replace(/\/\/.*$/gm, '');
    expect(wgslNoComments).not.toMatch(/\b(pow|dpdx|dpdy|fwidth)\s*\(/);

    // 2. Defaulted oneill-banded-v1 Option B helpers + cylinder shielding.
    const cylBase: RingSpec = {
      ...debugRing(),
      circumferenceM: 20_480,
      radiusM: 20_480 / (Math.PI * 2),
      ends: 'caps',
    };
    const defaultedOptionB: RingSpec = {
      ...cylBase,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    const optionA: RingSpec = { ...cylBase, bands: 1 };
    expect(rimAuroraOneillBandPairCount(defaultedOptionB)).toBe(3);
    expect(rimAuroraOneillBandPairCount(optionA)).toBe(0);
    expect(rimAuroraOneillBandPairCount(debugRing())).toBe(0);

    const pairM = defaultedOptionB.circumferenceM / 3;
    const landS = pairM * 0.25;
    const winS = pairM * 0.75;
    expect(
      isRimAuroraPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(landS / TILE_BASE_M),
        s: landS % TILE_BASE_M,
      }),
    ).toBe(false);
    expect(
      isRimAuroraPosInOneillWindow(defaultedOptionB, {
        ts0: Math.floor(winS / TILE_BASE_M),
        s: winS % TILE_BASE_M,
      }),
    ).toBe(true);

    // 3. Named factory options & usingF16 alias reset on destroy().
    const defaultPass = defaultCreateRimAuroraPass() as RimAuroraPass;
    expect(defaultPass.active).toBe(true);
    const pass = createRimAuroraPass({ active: false, reducedMotion: true });
    expect(pass.active).toBe(false);
    expect(pass.reducedMotion).toBe(true);
    expect(pass.usingF16).toBe(false);

    const mockDevice = {
      features: new Set(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
    } as unknown as GPUDevice;
    await pass.init(mockDevice, debugRing());
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
  });
});
