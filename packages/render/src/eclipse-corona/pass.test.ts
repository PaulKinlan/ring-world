// Node unit & contract tests for `?flags=eclipse-corona`
// (Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim, unused order 331 = PASS_ORDER.clouds + 21).
import type { FrameContext, RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  createEclipseCoronaScratch,
  eclipseCoronaWindowMask,
  isEclipseCoronaInFrustum,
  packEclipseCoronaInto,
} from './model.ts';
import {
  createEclipseCoronaPass,
  ECLIPSE_CORONA_SHADER_F16_WGSL,
  ECLIPSE_CORONA_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  ECLIPSE_CORONA_FLAG,
  ECLIPSE_CORONA_MAX_HDR,
  ECLIPSE_CORONA_MAX_SUN_VISIBLE,
  ECLIPSE_CORONA_MIN_SUN_ELEV_RAD,
  ECLIPSE_CORONA_MIN_SUN_VISIBLE,
  ECLIPSE_CORONA_PASS_ORDER,
  ECLIPSE_CORONA_UNIFORM_BYTES,
  ECLIPSE_CORONA_UNIFORM_FLOATS,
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

function eclipseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 60,
    yaw: 0,
    pitch: 0.35,
    fovRad: 0.65,
    timeS: 100,
    ...overrides,
  } as ViewState;
}

function stripLineComments(wgsl: string): string {
  return wgsl.replace(/\/\/[^\n]*/g, '');
}

describe('EclipseCoronaPass (Node contract, ?flags=eclipse-corona)', () => {
  it('auto-discovers behind ?flags=eclipse-corona at unused order 331 and stays off by default', () => {
    const discovered = discoverPasses();
    const entry = discovered.find((p) => p.id === 'eclipse-corona');
    expect(entry).toBeDefined();
    expect(flag).toBe(ECLIPSE_CORONA_FLAG);
    expect(entry?.module.flag).toBe('eclipse-corona');

    const pass = createEclipseCoronaPass();
    expect(pass.name).toBe('eclipse-corona');
    expect(pass.order).toBe(ECLIPSE_CORONA_PASS_ORDER);
    expect(pass.order).toBe(331);

    const defaultIds = enabledPasses(discovered, new Set()).map((p) => p.id);
    expect(defaultIds).not.toContain('eclipse-corona');

    const flaggedIds = enabledPasses(discovered, new Set(['eclipse-corona'])).map((p) => p.id);
    expect(flaggedIds).toContain('eclipse-corona');

    const allWithFlag = enabledPasses(discovered, new Set(['eclipse-corona']));
    const sameOrder = allWithFlag.filter(
      (p) => p.module.default().order === ECLIPSE_CORONA_PASS_ORDER,
    );
    expect(sameOrder.map((p) => p.id)).toEqual(['eclipse-corona']);
  });

  it('activates across partial/near-total occultation [0.01, 0.45] on both airless & atmospheric worlds and enforces all strict 0-draw skips', () => {
    const scratch = createEclipseCoronaScratch();
    const out = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const view = eclipseView({ yaw: 0, pitch: 0.35 });
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    // 1. Active grazing Diamond-Ring eclipse on atmospheric open-ring
    const active = packEclipseCoronaInto(
      openRingSpec(),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out,
    );
    expect(active.active).toBe(true);
    expect(active.reason).toBe('active');
    expect(active.mode).toBe('open-ring');
    expect(active.diamondWeight).toBeGreaterThan(0.8);
    expect(out[23]).toBeCloseTo(ECLIPSE_CORONA_MAX_HDR, 5);
    expect(ECLIPSE_CORONA_MAX_HDR).toBeLessThanOrEqual(0.36);
    expect(ECLIPSE_CORONA_UNIFORM_BYTES).toBe(144);

    // 2. Works equally crisply on airless/vacuum rings (`density = 0`)
    const airless = packEclipseCoronaInto(
      openRingSpec({ atmosphere: { ...openRingSpec().atmosphere, density: 0 } }),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out,
    );
    expect(airless.active).toBe(true);
    expect(airless.strength).toBeGreaterThanOrEqual(active.strength);

    // 3. All strict 0-draw skips
    expect(
      packEclipseCoronaInto(null, view, 100, 1920, 1080, false, null, scratch, out).reason,
    ).toBe('uninitialized');
    expect(
      packEclipseCoronaInto(
        optionARingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('option-a');
    expect(
      packEclipseCoronaInto(
        { ...openRingSpec(), condition: 'wrecked' } as RingSpec,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('wrecked');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: ECLIPSE_CORONA_MAX_SUN_VISIBLE + 0.05, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('full-sun');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: ECLIPSE_CORONA_MIN_SUN_ELEV_RAD - 0.01, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('total-night');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: ECLIPSE_CORONA_MIN_SUN_VISIBLE - 0.005, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('total-night');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        eclipseView({ yaw: Math.PI, pitch: 0.35 }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('away');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, strength: 0 },
        scratch,
        out,
      ).reason,
    ).toBe('disabled');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        0,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        eclipseView({ yaw: Number.NaN }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('invalid-view');

    expect(isEclipseCoronaInFrustum(1, 0, 0, 0.5, 0.35, -1, 0, 0)).toBe(false);
    expect(isEclipseCoronaInFrustum(1, 0, 0, 0.5, 0.35, 0.96, 0.28, 0)).toBe(true);
  });

  it('normalizes O’Neill Option B even 6 and odd 3 bands and returns exact 0 on Land Strips & end-caps', () => {
    const scratch = createEclipseCoronaScratch();
    const out6 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const out3 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const view = eclipseView({ yaw: 0, pitch: 0.45 });
    const sunAim: readonly [number, number, number] = [Math.cos(0.45), 0, Math.sin(0.45)];

    const r6 = packEclipseCoronaInto(
      optionBRingSpec(6),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.45, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out6,
    );
    const r3 = packEclipseCoronaInto(
      optionBRingSpec(3),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.45, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out3,
    );
    expect(r6.active).toBe(true);
    expect(r6.mode).toBe('oneill-option-b');
    expect(r6.bandPairs).toBe(3);
    expect(r3.active).toBe(true);
    expect(r3.bandPairs).toBe(3);

    expect(eclipseCoronaWindowMask(0, 0, 1, 0, 0.98, 5.0, 1 / 12, 3)).toBeGreaterThan(0.99);
    expect(eclipseCoronaWindowMask(0, 0, -1, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
    expect(eclipseCoronaWindowMask(0, 1, 0, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
    expect(eclipseCoronaWindowMask(0, 0.99, 0.14, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
  });

  it('produces exact 0-byte uniform stability under reducedMotion across arbitrary time advances', () => {
    const scratch = createEclipseCoronaScratch();
    const u1 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const u2 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const ring = openRingSpec();
    const view = eclipseView();
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    packEclipseCoronaInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, timeS: 10 },
      scratch,
      u1,
    );
    packEclipseCoronaInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, timeS: 987.65 },
      scratch,
      u2,
    );

    expect(u1[19]).toBe(0); // animPhase locked to 0
    expect(Array.from(u1)).toEqual(Array.from(u2));
  });

  it('keeps WGSL free of pow(), screen-space derivatives, inverted smoothstep(), and enforces fast early-outs before textureLoad', () => {
    for (const src of [ECLIPSE_CORONA_SHADER_WGSL, ECLIPSE_CORONA_SHADER_F16_WGSL]) {
      const code = stripLineComments(src);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);

      const ssMatches = code.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g);
      for (const m of ssMatches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      const depthIdx = code.indexOf('textureLoad(depthTex');
      const coneIdx = code.indexOf('cosSun < 0.94');
      const winMaskIdx = code.indexOf('ec_oneill_window_mask(ray)');
      const horizIdx = code.indexOf('ray.z < 0.005');
      expect(depthIdx).toBeGreaterThan(0);
      expect(coneIdx).toBeGreaterThan(0);
      expect(winMaskIdx).toBeGreaterThan(0);
      expect(horizIdx).toBeGreaterThan(0);
      expect(coneIdx).toBeLessThan(depthIdx);
      expect(winMaskIdx).toBeLessThan(depthIdx);
      expect(horizIdx).toBeLessThan(depthIdx);
    }
    expect(ECLIPSE_CORONA_SHADER_F16_WGSL).toContain('enable f16;');
  });

  it('meets the CPU uniform packing budget (<= 0.05 ms real, 10x CI cap 0.50 ms)', async () => {
    const scratch = createEclipseCoronaScratch();
    const out = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const ring = optionBRingSpec(6);
    const view = eclipseView();
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    const m = await measureBudget(() => {
      packEclipseCoronaInto(
        ring,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      );
    });
    // Real budget: <= 0.05 ms; CI 10x cap: 0.50 ms.
    console.info(`packEclipseCoronaInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('wires VERTEX|FRAGMENT depthTex BGL, pure-f32 fallback + EC_HW_DEPTH Early-Z, sequential init abort, 5-arg viewports, pre-write guards, and throw cleanup', async () => {
    expect(ECLIPSE_CORONA_SHADER_WGSL).not.toContain('enable f16;');
    expect(ECLIPSE_CORONA_SHADER_WGSL).toContain('override EC_HW_DEPTH: bool = false;');
    expect(ECLIPSE_CORONA_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(ECLIPSE_CORONA_SHADER_F16_WGSL).toContain('enable f16;');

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
        if (throwOnDraw) throw new Error('boom-ec-draw');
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

    const pass = createEclipseCoronaPass();
    await pass.init(device);
    expect(pass.usingF16).toBe(true);
    expect(bglEntries).toHaveLength(1);
    expect((bglEntries[0]?.find((e) => e.binding === 2)?.visibility ?? 0) & 0x3).toBe(0x3);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ EC_HW_DEPTH: 0 });
    expect(pipeDescs[1]?.vertex.constants).toEqual({ EC_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipeDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    const ring = openRingSpec();
    pass.setRing(ring);
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];
    pass.setDebugOverride({ sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, timeS: 100 });

    const baseCtx = {
      ring,
      view: eclipseView(),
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
    expect(readDrawnLabel()).toBe('eclipse-corona (ro-depth)');
    expect(rpViewport).toEqual([0, 0, 320, 180]);
    expect(rpScissor).toEqual([0, 0, 320, 180]);
    const descAfterDraw = readPassDesc();
    expect(descAfterDraw?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(
      (descAfterDraw?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterDraw?.depthStencilAttachment?.view).toBeUndefined();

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
    expect(() => pass.encode(baseCtx)).toThrow('boom-ec-draw');
    expect(rpEndCount).toBe(endsBefore + 1);
    const descAfterThrow = readPassDesc();
    expect(
      (descAfterThrow?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterThrow?.depthStencilAttachment?.view).toBeUndefined();

    deferAsync = true;
    const countBeforeAbort = pipeDescs.length;
    const pAbort = pass.init(device);
    pass.destroy();
    pendingResolves.shift()?.({ label: 'stale' } as unknown as GPURenderPipeline);
    await pAbort;
    expect(pipeDescs.length).toBe(countBeforeAbort + 1);
  });
});
