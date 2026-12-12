import {
  emptyViewState,
  type FrameContext,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import {
  createRimLaunchPackResult,
  createRimLaunchScratch,
  packRimLaunchPlumesInto,
  resolveRimLaunchHabitatMode,
  rimLaunchWindowMask,
  wrapRimLaunchAbsS,
} from './model.ts';
import * as localPassModule from './pass.ts';
import {
  buildRimLaunchPlumesShaderWgsl,
  flag,
  RIM_LAUNCH_PLUMES_PASS_ORDER,
  RIM_LAUNCH_PLUMES_SHADER_F16_WGSL,
  RIM_LAUNCH_PLUMES_SHADER_WGSL,
  RimLaunchPlumesPass,
} from './pass.ts';
import {
  RIM_LAUNCH_PLUMES_FLAG,
  RIM_LAUNCH_PLUMES_UNIFORM_BYTES,
  RIM_LAUNCH_PLUMES_UNIFORM_FLOATS,
} from './types.ts';

function makeOpenRing(density = 1.0, condition?: string): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261210n,
    atmosphere: { ...base.atmosphere, density },
    ...(condition ? { condition } : {}),
  } as RingSpec;
}

function makeOneillRing(variant: 'option-a' | 'option-b', bands?: number): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261210n,
    ends: 'caps',
    bands: variant === 'option-a' ? 1 : (bands ?? 6),
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
  };
}

describe('RimLaunchPlumesPass (M6 ?flags=rim-launch-plumes)', () => {
  it('auto-discovers behind ?flags=rim-launch-plumes at unused order 339 (PASS_ORDER.clouds + 29)', () => {
    expect(flag).toBe(RIM_LAUNCH_PLUMES_FLAG);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBe(PASS_ORDER.clouds + 29);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBe(339);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBeGreaterThan(337);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBeLessThan(PASS_ORDER.post);

    const discovered = [{ id: 'rim-launch-plumes', module: localPassModule }] satisfies PassEntry[];
    const withFlag = enabledPasses(discovered, new Set([RIM_LAUNCH_PLUMES_FLAG]));
    const withoutFlag = enabledPasses(discovered, new Set());
    const found = withFlag.find((p) => p.id === 'rim-launch-plumes');
    expect(found).toBeDefined();
    expect(found?.module.flag).toBe(RIM_LAUNCH_PLUMES_FLAG);
    expect(found?.module.default().order).toBe(339);
    expect(withoutFlag.some((p) => p.id === 'rim-launch-plumes')).toBe(false);
  });

  it('classifies open-ring, O’Neill Option A, and Option B (normalizing even 6 & odd 3 bands)', () => {
    expect(resolveRimLaunchHabitatMode(makeOpenRing())).toEqual({
      mode: 'open-ring',
      bandPairs: 0,
    });
    expect(resolveRimLaunchHabitatMode(makeOneillRing('option-a'))).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });
    expect(resolveRimLaunchHabitatMode(makeOneillRing('option-b', 6))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveRimLaunchHabitatMode(makeOneillRing('option-b', 3))).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    // Defaulted O'Neill Option B (`oneill-banded-v1` with omitted or NaN `bands`) normalizes to 3 pairs.
    const defaultedOptB = {
      ...makeOneillRing('option-b', 6),
      bands: undefined,
      generator: ' Oneill-Banded-V1 ',
    } as unknown as RingSpec;
    expect(resolveRimLaunchHabitatMode(defaultedOptB)).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    expect(resolveRimLaunchHabitatMode({ ...defaultedOptB, bands: Number.NaN })).toEqual({
      mode: 'oneill-option-b',
      bandPairs: 3,
    });
    // Explicit Option A (`bands: 1`) remains Option A even on `oneill-banded-v1`.
    expect(resolveRimLaunchHabitatMode({ ...defaultedOptB, bands: 1 })).toEqual({
      mode: 'oneill-option-a',
      bandPairs: 0,
    });
  });

  it('fast-skips wrecked, underground, disabled, and zero-viewport, and supports atmospheric & vacuum rings zero-alloc', () => {
    const scratch = createRimLaunchScratch();
    const out = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const res = createRimLaunchPackResult();
    const view = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 };

    const rAtmo = packRimLaunchPlumesInto(
      makeOpenRing(1.0),
      view,
      50,
      1280,
      720,
      false,
      null,
      scratch,
      out,
      false,
      res,
    );
    expect(rAtmo).toBe(res);
    expect(rAtmo.active).toBe(true);
    expect(rAtmo.airFactor).toBeGreaterThan(0.95);

    const rVacuum = packRimLaunchPlumesInto(
      makeOpenRing(0.0),
      view,
      50,
      1280,
      720,
      false,
      null,
      scratch,
      out,
      false,
      res,
    );
    expect(rVacuum.active).toBe(true);
    expect(rVacuum.airFactor).toBe(0);

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0, ' Wrecked '),
        view,
        50,
        1280,
        720,
        false,
        null,
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('wrecked');

    // Overflow-safe `ts0` wrap parity (huge cycles) & non-bigint `seed` resilience.
    const openRing = makeOpenRing(1.0);
    const tilesPerWrap = Math.round(openRing.circumferenceM / TILE_BASE_M);
    expect(
      wrapRimLaunchAbsS(tilesPerWrap * 1_000_000_000, 120, openRing.circumferenceM),
    ).toBeCloseTo(wrapRimLaunchAbsS(0, 120, openRing.circumferenceM), 6);
    const hugeOut = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const hugeRes = packRimLaunchPlumesInto(
      { ...openRing, seed: undefined as unknown as bigint },
      { ...view, ts0: tilesPerWrap * 1_000_000_000, s: 120 },
      Number.NaN,
      1280,
      720,
      false,
      null,
      scratch,
      hugeOut,
      false,
    );
    expect(hugeRes.active).toBe(true);
    for (let i = 0; i < RIM_LAUNCH_PLUMES_UNIFORM_FLOATS; i++) {
      expect(Number.isFinite(hugeOut[i])).toBe(true);
    }

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0),
        { ...view, h: -10 },
        50,
        1280,
        720,
        false,
        null,
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('underground');

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0),
        view,
        50,
        1280,
        720,
        false,
        { enabled: false },
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('disabled');

    expect(
      packRimLaunchPlumesInto(
        makeOpenRing(1.0),
        view,
        50,
        0,
        720,
        false,
        null,
        scratch,
        out,
        false,
        res,
      ).reason,
    ).toBe('zero-viewport');
  });

  it('freezes animTimeS to exact 0 under reducedMotion and masks O’Neill Option B interior vs exterior', () => {
    const optB = makeOneillRing('option-b', 6);
    const scratch = createRimLaunchScratch();
    const outA = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const outB = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const view = { ...emptyViewState(), h: 10, yaw: 0, pitch: 0.22, fovRad: 1.0 };

    packRimLaunchPlumesInto(optB, view, 12, 1280, 720, true, null, scratch, outA, false);
    packRimLaunchPlumesInto(optB, view, 43_200, 1280, 720, true, null, scratch, outB, false);
    expect(outA[13]).toBe(0);
    expect(outA[31]).toBe(1);
    expect(Array.from(outA)).toEqual(Array.from(outB));

    // Interior surface view -> Option B bandPairs = 3.
    expect(outA[23]).toBe(3);
    // Exterior orbital view (`h > 0.65 * R`) -> unmasked (`0`).
    packRimLaunchPlumesInto(
      optB,
      { ...view, h: 2_600 },
      12,
      1280,
      720,
      false,
      null,
      scratch,
      outB,
      false,
    );
    expect(outB[23]).toBe(0);

    expect(rimLaunchWindowMask(0, 1, 0, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(rimLaunchWindowMask(0, 0, 1, 0, 0.99, 5, 0.25, 3)).toBe(0);
    expect(rimLaunchWindowMask(0, 0, 1, 0, 0.99, 5, 0.08, 3)).toBeGreaterThan(0.95);
  });

  it('pairs standalone beginRenderPass with applySharedColorViewport and meets WGSL hygiene', async () => {
    expect(buildRimLaunchPlumesShaderWgsl(false)).toBe(RIM_LAUNCH_PLUMES_SHADER_WGSL);
    expect(buildRimLaunchPlumesShaderWgsl(true)).toBe(RIM_LAUNCH_PLUMES_SHADER_F16_WGSL);
    for (const src of [RIM_LAUNCH_PLUMES_SHADER_WGSL, RIM_LAUNCH_PLUMES_SHADER_F16_WGSL]) {
      expect(src).toContain('fn clampRimLaunchHdr');
      expect(src).not.toMatch(/\bpow\s*\(/);
      expect(src).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      for (const m of src.matchAll(
        /smoothstep\s*\(\s*([-+]?\d*\.?\d+)\s*,\s*([-+]?\d*\.?\d+)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
      const fsBody = src.slice(src.indexOf('fn fs_main')).replace(/\/\/.*$/gm, '');
      const depthIdx = fsBody.indexOf('textureLoad(depthTex');
      const bandIdx = fsBody.indexOf('ray.z < rl.band.x');
      const winIdx = fsBody.indexOf('rl_oneill_window_mask(ray)');
      expect(bandIdx).toBeGreaterThan(0);
      expect(winIdx).toBeGreaterThan(0);
      expect(bandIdx).toBeLessThan(depthIdx);
      expect(winIdx).toBeLessThan(depthIdx);
    }
    expect(RIM_LAUNCH_PLUMES_SHADER_F16_WGSL).toContain('enable f16;');
    expect(RIM_LAUNCH_PLUMES_UNIFORM_BYTES).toBe(128);

    let viewportArgs: number[] | null = null;
    let scissorArgs: number[] | null = null;
    let draws = 0;
    const fakePass = {
      setViewport: (...a: number[]) => {
        viewportArgs = a;
      },
      setScissorRect: (...a: number[]) => {
        scissorArgs = a;
      },
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        draws++;
      },
      end: () => {},
    };
    const fakeDevice = {
      features: new Set<string>(['shader-f16']),
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipeline: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    const pass = new RimLaunchPlumesPass();
    const ring = makeOpenRing(1.0);
    await pass.init(fakeDevice, ring);
    expect(pass.usingF16).toBe(true);
    expect(pass.lastUsedF16).toBe(true);

    const encCtx = {
      device: fakeDevice,
      encoder: { beginRenderPass: () => fakePass },
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 },
      ring,
      timeS: 20,
      width: 1280,
      height: 720,
      quality: 'high',
    } as unknown as FrameContext;

    pass.encode(encCtx);

    expect(draws).toBe(1);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(RIM_LAUNCH_PLUMES_UNIFORM_BYTES);
    expect(viewportArgs).toEqual([0, 0, 1280, 720, 0, 1]);
    expect(scissorArgs).toEqual([0, 0, 1280, 720]);

    // Steady-state reducedMotion deduplicates params upload -> 0 bytes written!
    pass.setReducedMotion(true);
    pass.encode(encCtx);
    pass.encode({ ...encCtx, timeS: 43_200 } as unknown as FrameContext);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.destroy();

    // shader-f16 pipeline compilation failure falls back cleanly to f32 without leaking buffers.
    let fbLastCode = '';
    let fbDestroyed = 0;
    const fbDevice = {
      ...fakeDevice,
      createShaderModule: (d: { code: string }) => {
        fbLastCode = d.code;
        return {};
      },
      createRenderPipelineAsync: async () => {
        if (fbLastCode.includes('enable f16;')) {
          throw new Error('simulated f16 failure');
        }
        return {};
      },
      createBuffer: () => ({
        destroy: () => {
          fbDestroyed++;
        },
      }),
    } as unknown as GPUDevice;
    const fbPass = new RimLaunchPlumesPass();
    await fbPass.init(fbDevice, ring);
    expect(fbPass.usingF16).toBe(false);
    expect(fbPass.lastUsedF16).toBe(false);
    fbPass.destroy();
    expect(fbDestroyed).toBe(1);
  });

  it('packs uniforms well inside CPU budget (real target < 0.05 ms/call)', async () => {
    const ring = makeOpenRing(1.0);
    const scratch = createRimLaunchScratch();
    const out = new Float32Array(RIM_LAUNCH_PLUMES_UNIFORM_FLOATS);
    const res = createRimLaunchPackResult();
    const view = { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 };

    const m = await measureBudget(() => {
      packRimLaunchPlumesInto(ring, view, 42, 1920, 1080, false, null, scratch, out, false, res);
    });
    console.info(`packRimLaunchPlumesInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });

  it('wires VERTEX|FRAGMENT depthTex BGL, pure-f32 fallback + RL_HW_DEPTH Early-Z, sequential init abort, 5-arg viewports, pre-write guards, and throw cleanup', async () => {
    expect(RIM_LAUNCH_PLUMES_SHADER_WGSL).not.toContain('enable f16;');
    expect(RIM_LAUNCH_PLUMES_SHADER_WGSL).toContain('override RL_HW_DEPTH: bool = false;');
    expect(RIM_LAUNCH_PLUMES_SHADER_WGSL).toContain('textureDimensions(depthTex, 0)');
    expect(RIM_LAUNCH_PLUMES_SHADER_F16_WGSL).toContain('enable f16;');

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
        if (throwOnDraw) throw new Error('boom-rl-draw');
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

    const pass = new RimLaunchPlumesPass();
    const ring = makeOpenRing(1.0);
    await pass.init(device, ring);
    expect(pass.usingF16).toBe(true);
    expect(bglEntries).toHaveLength(1);
    expect((bglEntries[0]?.find((e) => e.binding === 2)?.visibility ?? 0) & 0x3).toBe(0x3);
    expect(pipeDescs).toHaveLength(2);
    expect(pipeDescs[0]?.vertex.constants).toEqual({ RL_HW_DEPTH: 0 });
    expect(pipeDescs[1]?.vertex.constants).toEqual({ RL_HW_DEPTH: 1 });
    expect(pipeDescs[1]?.depthStencil?.depthCompare).toBe('greater-equal');
    expect(pipeDescs[1]?.depthStencil?.depthWriteEnabled).toBe(false);

    const baseCtx = {
      ring,
      view: { ...emptyViewState(), h: 80, yaw: 0, pitch: 0.22, fovRad: 1.0 },
      width: 640,
      height: 360,
      timeS: 20,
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
    expect(readDrawnLabel()).toBe('rim-launch-plumes (ro-depth)');
    expect(rpViewport).toEqual([0, 0, 320, 180]);
    expect(rpScissor).toEqual([0, 0, 320, 180]);
    const descAfterDraw = readPassDesc();
    expect(descAfterDraw?.depthStencilAttachment?.depthReadOnly).toBe(true);
    expect(
      (descAfterDraw?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterDraw?.depthStencilAttachment?.view).toBeUndefined();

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
    expect(() => pass.encode(baseCtx)).toThrow('boom-rl-draw');
    expect(rpEndCount).toBe(endsBefore + 1);
    const descAfterThrow = readPassDesc();
    expect(
      (descAfterThrow?.colorAttachments as GPURenderPassColorAttachment[] | undefined)?.[0]?.view,
    ).toBeUndefined();
    expect(descAfterThrow?.depthStencilAttachment?.view).toBeUndefined();

    deferAsync = true;
    const countBeforeAbort = pipeDescs.length;
    const pAbort = pass.init(device, ring);
    pass.destroy();
    pendingResolves.shift()?.({ label: 'stale' } as unknown as GPURenderPipeline);
    await pAbort;
    expect(pipeDescs.length).toBe(countBeforeAbort + 1);
  });
});
