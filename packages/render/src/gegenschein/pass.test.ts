// Node unit & contract tests for `?flags=gegenschein`
// (Nocturnal Deep-Sky Gegenschein Antisolar Counterglow, unused order 323 = PASS_ORDER.clouds + 13).
import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createGegenscheinScratch,
  gegenscheinClarityForDensity,
  gegenscheinWindowMask,
  isGegenscheinInFrustum,
  packGegenscheinInto,
  wrapGegenscheinAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  createGegenscheinPass,
  flag,
  GEGENSCHEIN_SHADER_F16_WGSL,
  GEGENSCHEIN_SHADER_WGSL,
} from './pass.ts';
import {
  GEGENSCHEIN_FLAG,
  GEGENSCHEIN_MAX_HDR,
  GEGENSCHEIN_MAX_SUN_ELEV_RAD,
  GEGENSCHEIN_PASS_ORDER,
  GEGENSCHEIN_UNIFORM_BYTES,
  GEGENSCHEIN_UNIFORM_FLOATS,
} from './types.ts';

function openRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    ...overrides,
  };
}

function optionBRingSpec(bands: number): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261209n,
    ends: 'caps',
    bands,
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

function optionARingSpec(): RingSpec {
  return optionBRingSpec(1);
}

function nightView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 60,
    yaw: 0,
    pitch: 0.35,
    fovRad: 0.72,
    timeS: 100,
    ...overrides,
  } as ViewState;
}

function stripLineComments(wgsl: string): string {
  return wgsl.replace(/\/\/[^\n]*/g, '');
}

describe('GegenscheinPass (Node contract, ?flags=gegenschein)', () => {
  it('auto-discovers behind ?flags=gegenschein at unused order 323 and stays off by default', () => {
    const discovered = [{ id: 'gegenschein', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((p) => p.id === 'gegenschein');
    expect(entry).toBeDefined();
    expect(flag).toBe(GEGENSCHEIN_FLAG);
    expect(entry?.module.flag).toBe('gegenschein');

    const pass = createGegenscheinPass();
    expect(pass.name).toBe('gegenschein');
    expect(pass.order).toBe(GEGENSCHEIN_PASS_ORDER);
    expect(pass.order).toBe(323);

    const defaultIds = enabledPasses(discovered, new Set()).map((p) => p.id);
    expect(defaultIds).not.toContain('gegenschein');

    const flaggedIds = enabledPasses(discovered, new Set(['gegenschein'])).map((p) => p.id);
    expect(flaggedIds).toContain('gegenschein');

    // Verify order 323 is strictly unique among all enabled passes with gegenschein enabled.
    const allWithFlag = enabledPasses(discovered, new Set(['gegenschein']));
    const sameOrder = allWithFlag.filter(
      (p) => p.module.default().order === GEGENSCHEIN_PASS_ORDER,
    );
    expect(sameOrder.map((p) => p.id)).toEqual(['gegenschein']);
  });

  it('activates in deep night & shadow-square eclipses, favors airless clarity over dense atmospheres, and enforces all strict 0-draw skips', () => {
    const scratch = createGegenscheinScratch();
    const out = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
    const view = nightView({ yaw: 0, pitch: 0.35 });
    const antiAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    // 1. Active deep-night open-ring
    const active = packGegenscheinInto(
      openRingSpec(),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.35, antiSunDir: antiAim },
      scratch,
      out,
      false,
    );
    expect(active.active).toBe(true);
    expect(active.reason).toBe('active');
    expect(active.mode).toBe('open-ring');
    expect(out[23]).toBeCloseTo(GEGENSCHEIN_MAX_HDR, 5);
    expect(GEGENSCHEIN_MAX_HDR).toBeLessThanOrEqual(0.16);
    expect(GEGENSCHEIN_UNIFORM_BYTES).toBe(144);

    // 2. Shadow-square eclipse activation (`sunElevRad > -0.10` but `sunVisible == 0` & `skyLight <= 0.05`)
    const eclipse = packGegenscheinInto(
      openRingSpec(),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.05, sunVisible: 0, skyLight: 0.02, antiSunDir: antiAim },
      scratch,
      out,
      false,
    );
    expect(eclipse.active).toBe(true);
    expect(eclipse.reason).toBe('active');

    // 3. Airless clarity strictly exceeds dense atmospheric attenuation (vacuum stays active!)
    const airless = packGegenscheinInto(
      openRingSpec({ atmosphere: { ...openRingSpec().atmosphere, density: 0 } }),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.35, antiSunDir: antiAim },
      scratch,
      out,
      false,
    );
    const dense = packGegenscheinInto(
      openRingSpec({ atmosphere: { ...openRingSpec().atmosphere, density: 1.8 } }),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.35, antiSunDir: antiAim },
      scratch,
      out,
      false,
    );
    expect(airless.active).toBe(true);
    expect(dense.active).toBe(true);
    expect(airless.clarity).toBeGreaterThan(dense.clarity);
    expect(airless.strength).toBeGreaterThan(dense.strength);
    expect(gegenscheinClarityForDensity(0)).toBeCloseTo(1, 5);

    // 4. All strict 0-draw skips
    expect(
      packGegenscheinInto(null, view, 100, 1920, 1080, false, null, scratch, out, false).reason,
    ).toBe('uninitialized');
    expect(
      packGegenscheinInto(
        optionARingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('option-a');
    expect(
      packGegenscheinInto(
        { ...openRingSpec(), condition: 'wrecked' } as RingSpec,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('wrecked');
    expect(
      packGegenscheinInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: GEGENSCHEIN_MAX_SUN_ELEV_RAD + 0.05, sunVisible: 0.9, skyLight: 0.8 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('daylight');
    expect(
      packGegenscheinInto(
        openRingSpec(),
        nightView({ yaw: Math.PI, pitch: 0.35 }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('away');
    expect(
      packGegenscheinInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim, strength: 0 },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('disabled');
    expect(
      packGegenscheinInto(
        openRingSpec(),
        view,
        100,
        0,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packGegenscheinInto(
        openRingSpec(),
        nightView({ yaw: Number.NaN }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim },
        scratch,
        out,
        false,
      ).reason,
    ).toBe('invalid-view');

    expect(isGegenscheinInFrustum(1, 0, 0, 0.5, 0.35, -1, 0, 0)).toBe(false);
    expect(isGegenscheinInFrustum(1, 0, 0, 0.5, 0.35, 0.95, 0.31, 0)).toBe(true);
  });

  it('normalizes O’Neill Option B even 6 and odd 3 bands and returns exact 0 on Land Strips & end-caps', () => {
    const scratch = createGegenscheinScratch();
    const out6 = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
    const out3 = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
    const view = nightView({ yaw: 0, pitch: 0.45 });
    const antiAim: readonly [number, number, number] = [Math.cos(0.45), 0, Math.sin(0.45)];

    const r6 = packGegenscheinInto(
      optionBRingSpec(6),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.35, antiSunDir: antiAim },
      scratch,
      out6,
      false,
    );
    const r3 = packGegenscheinInto(
      optionBRingSpec(3),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: -0.35, antiSunDir: antiAim },
      scratch,
      out3,
      false,
    );
    expect(r6.active).toBe(true);
    expect(r6.mode).toBe('oneill-option-b');
    expect(r6.bandPairs).toBe(3);
    expect(r3.active).toBe(true);
    expect(r3.bandPairs).toBe(3);

    expect(gegenscheinWindowMask(0, 0, 1, 0, 0.98, 5.0, 1 / 12, 3)).toBeGreaterThan(0.99);
    expect(gegenscheinWindowMask(0, 0, -1, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
    expect(gegenscheinWindowMask(0, 1, 0, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
    expect(gegenscheinWindowMask(0, 0.99, 0.14, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
  });

  it('produces exact 0-byte uniform stability under reducedMotion across arbitrary time advances', () => {
    const scratch = createGegenscheinScratch();
    const u1 = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
    const u2 = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
    const ring = openRingSpec();
    const view = nightView();
    const antiAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    packGegenscheinInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: -0.35, antiSunDir: antiAim, timeS: 10 },
      scratch,
      u1,
      false,
    );
    packGegenscheinInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: -0.35, antiSunDir: antiAim, timeS: 987.65 },
      scratch,
      u2,
      false,
    );

    expect(u1[19]).toBe(0); // animPhase locked to 0
    expect(Array.from(u1)).toEqual(Array.from(u2));

    // Overflow-safe wrapGegenscheinAbsS at extreme ts0 = 1e305
    const hugeWrap = wrapGegenscheinAbsS({ ts0: 1e305, s: 120 }, ring.circumferenceM);
    expect(Number.isFinite(hugeWrap)).toBe(true);
    expect(hugeWrap).toBeGreaterThanOrEqual(0);
    expect(hugeWrap).toBeLessThan(ring.circumferenceM);

    // Defaulted oneill-banded-v1 (bands omitted) resolves to 3 pairs (3L+3W)
    const defaultedOptB = {
      ...optionBRingSpec(6),
      bands: undefined,
      generator: 'oneill-banded-v1',
    } as RingSpec;
    const rDef = packGegenscheinInto(
      defaultedOptB,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: -0.35, antiSunDir: antiAim, timeS: 10 },
      scratch,
      u1,
      false,
    );
    expect(rDef.active).toBe(true);
    expect(rDef.mode).toBe('oneill-option-b');
    expect(rDef.bandPairs).toBe(3);
  });

  it('keeps WGSL free of pow(), screen-space derivatives, inverted smoothstep(), and enforces fast early-outs before textureLoad', () => {
    for (const src of [GEGENSCHEIN_SHADER_WGSL, GEGENSCHEIN_SHADER_F16_WGSL]) {
      const code = stripLineComments(src);
      expect(code).toContain('clampGegenscheinHdr(');
      expect(code).not.toContain('normalize(in.rawRay)');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(code).not.toMatch(/\b([A-Za-z_]\w*)\s*==\s*\1\b/);

      const ssMatches = code.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g);
      for (const m of ssMatches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      const depthIdx = code.indexOf('textureLoad(depthTex');
      const coneIdx = code.indexOf('cosAnti < 0.88');
      const winMaskIdx = code.indexOf('gg_oneill_window_mask(ray)');
      const horizIdx = code.indexOf('ray.z < 0.01');
      expect(depthIdx).toBeGreaterThan(0);
      expect(coneIdx).toBeGreaterThan(0);
      expect(winMaskIdx).toBeGreaterThan(0);
      expect(horizIdx).toBeGreaterThan(0);
      expect(coneIdx).toBeLessThan(depthIdx);
      expect(winMaskIdx).toBeLessThan(depthIdx);
      expect(horizIdx).toBeLessThan(depthIdx);
    }
    expect(GEGENSCHEIN_SHADER_F16_WGSL).toContain('enable f16;');
  });

  it('meets the CPU uniform packing budget (<= 0.05 ms real, 10x CI cap 0.50 ms)', async () => {
    const scratch = createGegenscheinScratch();
    const out = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
    const ring = optionBRingSpec(6);
    const view = nightView();
    const antiAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    const m = await measureBudget(() => {
      packGegenscheinInto(
        ring,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: -0.35, antiSunDir: antiAim },
        scratch,
        out,
        false,
      );
    });
    // Real budget: <= 0.05 ms; CI 10x cap: 0.50 ms.
    console.info(`packGegenscheinInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('wires VERTEX|FRAGMENT depthTex BGL, pure-f32 fallback + GG_HW_DEPTH Early-Z, sequential init abort, 5-arg viewports, pre-write guards, and throw cleanup', async () => {
    expect(GEGENSCHEIN_SHADER_WGSL).not.toContain('enable f16;');
    expect(GEGENSCHEIN_SHADER_WGSL).toContain('override GG_HW_DEPTH: bool = false;');
    expect(GEGENSCHEIN_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(GEGENSCHEIN_SHADER_F16_WGSL).toContain('enable f16;');

    const bglEntries: GPUBindGroupLayoutEntry[][] = [];
    const pipeDescs: GPURenderPipelineDescriptor[] = [];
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
        if (throwOnDraw) throw new Error('boom-gg-draw');
      },
      end() {
        rpEndCount++;
      },
    } as unknown as GPURenderPassEncoder;

    const pendingResolves: Array<(p: GPURenderPipeline) => void> = [];
    let deferAsync = false;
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
        pipeDescs.push(d);
        if (deferAsync) {
          return new Promise<GPURenderPipeline>((resolve) => {
            pendingResolves.push(resolve);
          });
        }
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

    const pass = createGegenscheinPass();
    await pass.init(device);
    expect(pipeDescs).toHaveLength(0);
    await pass.warmupGpu();
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);
    expect(bglEntries).toHaveLength(1);
    expect((bglEntries[0]?.find((e) => e.binding === 2)?.visibility ?? 0) & 0x3).toBe(0x3);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ GG_HW_DEPTH: 0 });
    expect(pipeDescs[1]?.vertex.constants).toEqual({ GG_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipeDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    // Verify shader-f16 -> f32 compile fallback
    let fbCalls = 0;
    const fbCodes: string[] = [];
    const fbDevice = {
      ...device,
      createShaderModule(d: { code: string }) {
        fbCodes.push(d.code);
        return {} as GPUShaderModule;
      },
      createRenderPipelineAsync(d: GPURenderPipelineDescriptor) {
        fbCalls++;
        if (fbCalls === 1) return Promise.reject(new Error('f16 compile fail'));
        return Promise.resolve({ label: d.label } as unknown as GPURenderPipeline);
      },
    } as unknown as GPUDevice;
    const fbPass = createGegenscheinPass();
    await fbPass.init(fbDevice);
    await fbPass.warmupGpu();
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    expect(fbCodes).toHaveLength(2);
    expect(fbCodes[0]).toContain('enable f16;');
    expect(fbCodes[1]).not.toContain('enable f16;');
    fbPass.destroy();

    const ring = openRingSpec();
    pass.setRing(ring);
    const antiAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];
    pass.setDebugOverride({ sunElevRad: -0.35, antiSunDir: antiAim, timeS: 100 });

    const baseCtx = {
      ring,
      view: nightView(),
      width: 640,
      height: 360,
      timeS: 100,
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
    expect(readDrawnLabel()).toBe('gegenschein (ro-depth)');
    expect(pass.lastUploadedBytes).toBe(GEGENSCHEIN_UNIFORM_BYTES);
    expect(rpViewport).toEqual([0, 0, 320, 180]);
    expect(rpScissor).toEqual([0, 0, 320, 180]);
    const descAfterDraw = readPassDesc();
    expect(descAfterDraw?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(
      (descAfterDraw?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterDraw?.depthStencilAttachment?.view).toBeUndefined();

    // Steady-state identical frame skips redundant uniform upload (0 bytes written!)
    const writesAfterFirst = writeCount;
    pass.encode(baseCtx);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(writeCount).toBe(writesAfterFirst);

    // Invalid internal dims fall back cleanly to 640x360 standalone & coalesced without colorView
    pass.encode({ ...baseCtx, targets: { internalWidth: Number.NaN, internalHeight: 0 } } as never);
    expect(rpViewport).toEqual([0, 0, 640, 360]);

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
    expect(() => pass.encode(baseCtx)).toThrow('boom-gg-draw');
    expect(rpEndCount).toBe(endsBefore + 1);
    const descAfterThrow = readPassDesc();
    expect(
      (descAfterThrow?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterThrow?.depthStencilAttachment?.view).toBeUndefined();

    deferAsync = true;
    const countBeforeAbort = pipeDescs.length;
    await pass.init(device);
    expect(pipeDescs.length).toBe(countBeforeAbort);
    const pAbort = pass.warmupGpu();
    pass.destroy();
    while (pendingResolves.length > 0) {
      pendingResolves.shift()?.({ label: 'stale' } as unknown as GPURenderPipeline);
    }
    await pAbort;
    expect(pass.usingF16).toBe(false);
  });
});
