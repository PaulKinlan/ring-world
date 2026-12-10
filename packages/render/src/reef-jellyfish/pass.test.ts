// Deterministic Node tests for translucent shallow-lagoon moon-jellyfish blooms
// (`?flags=reef-jellyfish`, order 397 = PASS_ORDER.clouds + 87).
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
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as localPassModule from './pass.ts';
import createReefJellyfishPass, {
  buildReefJellyfishShaderWgsl,
  flag,
  REEF_JELLYFISH_HDR_CAP,
  REEF_JELLYFISH_SHADER_F16_WGSL,
  REEF_JELLYFISH_SHADER_WGSL,
  ReefJellyfishPass,
} from './pass.ts';
import {
  createReefJellyfishScratch,
  isReefJellyfishInOneillWindow,
  packReefJellyfishInto,
  REEF_JELLYFISH_CAPS,
  REEF_JELLYFISH_FLAG,
  REEF_JELLYFISH_FROZEN_TIME_S,
  REEF_JELLYFISH_INSTANCE_FLOATS,
  REEF_JELLYFISH_MAX_AGL_M,
  REEF_JELLYFISH_MAX_PULSE_HZ,
  REEF_JELLYFISH_MIN_PULSE_HZ,
  REEF_JELLYFISH_PASS_ORDER,
  type ReefJellyfishHeightSampler,
  reefJellyfishOneillBandPairCount,
  reefJellyfishStaticSkipReason,
  wrapReefJellyfishAbsS,
} from './placement.ts';

interface MockDeviceCapture {
  device: GPUDevice;
  writeCalls: Array<{ buffer: GPUBuffer; offset: number; floats: Float32Array }>;
  drawCalls: Array<{ v: number; i: number; coalesced: boolean }>;
  viewports: Array<[number, number, number, number]>;
  standalonePasses: number;
  destroyedBuffers: number;
}

function makeMockDevice(hasF16 = false): MockDeviceCapture {
  const writeCalls: MockDeviceCapture['writeCalls'] = [];
  const drawCalls: MockDeviceCapture['drawCalls'] = [];
  const viewports: MockDeviceCapture['viewports'] = [];
  const capture: MockDeviceCapture = {
    device: null as unknown as GPUDevice,
    writeCalls,
    drawCalls,
    viewports,
    standalonePasses: 0,
    destroyedBuffers: 0,
  };

  const device = {
    features: {
      has(name: string): boolean {
        return name === 'shader-f16' ? hasF16 : false;
      },
    },
    createShaderModule: (desc: GPUShaderModuleDescriptor) => ({ desc }),
    createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => ({ desc }),
    createPipelineLayout: (desc: GPUPipelineLayoutDescriptor) => ({ desc }),
    createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => ({ desc }),
    createBuffer: (desc: GPUBufferDescriptor) => ({
      desc,
      destroy() {
        capture.destroyedBuffers++;
      },
    }),
    createBindGroup: (desc: GPUBindGroupDescriptor) => ({ desc }),
    queue: {
      writeBuffer(
        buffer: GPUBuffer,
        offset: number,
        data: BufferSource,
        dataOffset = 0,
        size?: number,
      ) {
        let view: Float32Array;
        if (data instanceof ArrayBuffer) {
          const byteLen = size ?? data.byteLength - dataOffset;
          view = new Float32Array(data.slice(dataOffset, dataOffset + byteLen));
        } else {
          const ab = data.buffer as ArrayBuffer;
          const start = data.byteOffset + dataOffset;
          const byteLen = size ?? data.byteLength - dataOffset;
          view = new Float32Array(ab.slice(start, start + byteLen));
        }
        writeCalls.push({ buffer, offset, floats: view });
      },
    },
  } as unknown as GPUDevice;

  capture.device = device;
  return capture;
}

function makeFrameCtx(
  capture: MockDeviceCapture,
  ring: RingSpec,
  opts: {
    width?: number;
    height?: number;
    internalWidth?: number;
    internalHeight?: number;
    quality?: 'low' | 'high';
    timeS?: number;
    camH?: number;
    camS?: number;
    camU?: number;
    sharedColorPass?: boolean;
    hasDepth?: boolean;
    frameUniforms?: GPUBuffer;
  } = {},
): HifiFrameContext {
  const view = emptyViewState();
  const absSVal = opts.camS ?? 1000;
  view.ts0 = Math.floor(absSVal / TILE_BASE_M);
  view.s = absSVal - view.ts0 * TILE_BASE_M;
  view.u = opts.camU ?? 0;
  view.h = opts.camH ?? 12;

  const sharedEnc = {
    setViewport(x: number, y: number, w: number, h: number) {
      capture.viewports.push([x, y, w, h]);
    },
    setPipeline() {},
    setBindGroup() {},
    draw(v: number, i = 1) {
      capture.drawCalls.push({ v, i, coalesced: true });
    },
  } as unknown as GPURenderPassEncoder;

  const encoder = {
    beginRenderPass() {
      capture.standalonePasses++;
      return {
        setViewport(x: number, y: number, w: number, h: number) {
          capture.viewports.push([x, y, w, h]);
        },
        setPipeline() {},
        setBindGroup() {},
        draw(v: number, i = 1) {
          capture.drawCalls.push({ v, i, coalesced: false });
        },
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;

  const ctx: HifiFrameContext = {
    device: capture.device,
    encoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: opts.frameUniforms ?? ({ label: 'fu-1' } as unknown as GPUBuffer),
    view,
    origin: { absS: absSVal, u: view.u, h: 0 },
    ring,
    width: opts.width ?? 1280,
    height: opts.height ?? 720,
    timeS: opts.timeS ?? 22.5,
    quality: opts.quality ?? 'high',
    targets:
      opts.internalWidth !== undefined && opts.internalHeight !== undefined
        ? ({
            internalWidth: opts.internalWidth,
            internalHeight: opts.internalHeight,
          } as unknown as HifiFrameContext['targets'])
        : undefined,
    sharedColorPass: opts.sharedColorPass
      ? {
          encoder: sharedEnc,
          hasDepth: opts.hasDepth ?? true,
        }
      : undefined,
  };
  return ctx;
}

/** Clear turquoise shallow lagoon (`h = -6.0 m`, strictly inside `-14.0..-1.2 m`). */
const SHALLOW_LAGOON_SAMPLER: ReefJellyfishHeightSampler = () => -6.0;

/** Deep abyssal ocean (`h = -40 m`, outside `-14.0..-1.2 m`). */
const DEEP_ABYSS_SAMPLER: ReefJellyfishHeightSampler = () => -40.0;

/** Dry upland (`h = +12 m`, zero shallows). */
const DRY_LAND_SAMPLER: ReefJellyfishHeightSampler = () => 12.0;

describe('ReefJellyfishPass (?flags=reef-jellyfish, order 397)', () => {
  it('auto-discovers behind ?flags=reef-jellyfish at unused order 397 (PASS_ORDER.clouds + 87)', () => {
    expect(flag).toBe(REEF_JELLYFISH_FLAG);
    expect(REEF_JELLYFISH_PASS_ORDER).toBe(PASS_ORDER.clouds + 87);
    expect(REEF_JELLYFISH_PASS_ORDER).toBe(397);

    const discovered = [{ id: 'reef-jellyfish', module: localPassModule }] satisfies PassEntry[];
    const entry = discovered.find((d) => d.id === 'reef-jellyfish');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(REEF_JELLYFISH_FLAG);
    expect(entry?.module.default).toBe(createReefJellyfishPass);

    const off = enabledPasses(discovered, new Set());
    expect(off.some((p) => p.id === 'reef-jellyfish')).toBe(false);

    const on = enabledPasses(discovered, new Set([REEF_JELLYFISH_FLAG]));
    const inst = on.find((p) => p.id === 'reef-jellyfish');
    expect(inst).toBeDefined();
    expect(inst?.module.default().order).toBe(397);
  });

  it('composes algebraic f32 and shader-f16 WGSL cleanly with zero pow/derivatives and valid smoothstep', () => {
    const f32Code = buildReefJellyfishShaderWgsl(false);
    const f16Code = buildReefJellyfishShaderWgsl(true);

    expect(f32Code).toBe(REEF_JELLYFISH_SHADER_WGSL);
    expect(f32Code).not.toContain('enable f16;');
    expect(f16Code).toContain('enable f16;');

    for (const code of [f32Code, f16Code]) {
      expect(code).toContain('cylinderCamRelPos(');
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\s*\(/);
      expect(code).not.toMatch(/\bmeta\b/);
    }
  });

  it('places deterministic blooms in shallows (0.3-3.2 m deep, 0.18-0.32 Hz), respects AGL <= 140 m & O’Neill -8 m glass exclusion', () => {
    const atollRing: RingSpec = {
      ...debugRing(),
      generator: 'coral-atoll-v1',
    };
    const scratchA = createReefJellyfishScratch();
    const scratchB = createReefJellyfishScratch();

    let probes = 0;
    const countingLagoon: ReefJellyfishHeightSampler = (r, s, u) => {
      probes++;
      return SHALLOW_LAGOON_SAMPLER(r, s, u);
    };

    const first = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      12,
      'high',
      true,
      scratchA,
      countingLagoon,
    );
    expect(first.skipReason).toBe('none');
    expect(first.cacheHit).toBe(false);
    expect(first.visibleCount).toBeGreaterThan(25);
    expect(first.visibleCount).toBeLessThanOrEqual(REEF_JELLYFISH_CAPS.high);
    expect(probes).toBeGreaterThan(0);

    // Every jellyfish stays strictly 0.3..3.2 m below surface with calm 0.18..0.32 Hz pulsation.
    for (let i = 0; i < first.visibleCount; i++) {
      const subH = scratchA.packed[i * REEF_JELLYFISH_INSTANCE_FLOATS + 2] ?? 0;
      const freq = scratchA.packed[i * REEF_JELLYFISH_INSTANCE_FLOATS + 6] ?? 0;
      expect(subH).toBeLessThanOrEqual(-0.3);
      expect(subH).toBeGreaterThanOrEqual(-3.2);
      expect(freq).toBeGreaterThanOrEqual(REEF_JELLYFISH_MIN_PULSE_HZ - 1e-4);
      expect(freq).toBeLessThanOrEqual(REEF_JELLYFISH_MAX_PULSE_HZ + 1e-4);
    }

    // Warm frame performs 0 height probes and preserves bit-identical output.
    const probesBeforeWarm = probes;
    const warm = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      12,
      'high',
      true,
      scratchA,
      countingLagoon,
    );
    expect(warm.cacheHit).toBe(true);
    expect(warm.visibleCount).toBe(first.visibleCount);
    expect(probes).toBe(probesBeforeWarm);

    // Determinism across fresh scratch buffers.
    const second = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      12,
      'high',
      true,
      scratchB,
      SHALLOW_LAGOON_SAMPLER,
    );
    expect(second.visibleCount).toBe(first.visibleCount);
    expect(
      Array.from(scratchA.packed.subarray(0, first.visibleCount * REEF_JELLYFISH_INSTANCE_FLOATS)),
    ).toEqual(
      Array.from(scratchB.packed.subarray(0, second.visibleCount * REEF_JELLYFISH_INSTANCE_FLOATS)),
    );

    // Low quality tier strictly caps visible instances at REEF_JELLYFISH_CAPS.low.
    const lowRes = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      12,
      'low',
      true,
      scratchB,
      SHALLOW_LAGOON_SAMPLER,
    );
    expect(lowRes.visibleCount).toBeGreaterThan(0);
    expect(lowRes.visibleCount).toBeLessThanOrEqual(REEF_JELLYFISH_CAPS.low);

    // Deep ocean abyss & dry land yield 0 jellyfish ('no-shallows').
    const abyss = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      12,
      'high',
      true,
      createReefJellyfishScratch(),
      DEEP_ABYSS_SAMPLER,
    );
    expect(abyss.visibleCount).toBe(0);
    expect(abyss.skipReason).toBe('no-shallows');

    const dry = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      20,
      'high',
      true,
      createReefJellyfishScratch(),
      DRY_LAND_SAMPLER,
    );
    expect(dry.visibleCount).toBe(0);
    expect(dry.skipReason).toBe('no-shallows');

    // AGL > 140 m fast-skips with 'high-altitude' and caches camera ground height on a fresh
    // scratch so subsequent steady high-altitude frames execute 0 height probes.
    const highScratch = createReefJellyfishScratch();
    let highProbes = 0;
    const countingHighSampler: ReefJellyfishHeightSampler = (r, s, u) => {
      highProbes++;
      return SHALLOW_LAGOON_SAMPLER(r, s, u);
    };
    const highAlt = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      REEF_JELLYFISH_MAX_AGL_M + 15,
      'high',
      true,
      highScratch,
      countingHighSampler,
    );
    expect(highAlt.visibleCount).toBe(0);
    expect(highAlt.skipReason).toBe('high-altitude');
    expect(highProbes).toBe(1);

    const highAltWarm = packReefJellyfishInto(
      atollRing,
      1200,
      0,
      REEF_JELLYFISH_MAX_AGL_M + 15,
      'high',
      true,
      highScratch,
      countingHighSampler,
    );
    expect(highAltWarm.visibleCount).toBe(0);
    expect(highAltWarm.skipReason).toBe('high-altitude');
    expect(highProbes).toBe(1);

    // O'Neill Option B cylinder (both even 6 and odd 3 bands) strictly excludes recessed -8 m glass
    // window strips at cell center, anchor AND ±driftSpanM!
    for (const bands of [6, 3]) {
      const circumferenceM = 20_480;
      const cylRing: RingSpec = {
        ...debugRing(),
        circumferenceM,
        radiusM: circumferenceM / (Math.PI * 2),
        widthM: 32_000,
        ends: 'caps',
        bands,
      };
      const circ = cylRing.circumferenceM;
      const cylScratch = createReefJellyfishScratch();
      let foundAnyLagoon = false;
      for (let step = 0; step < 12; step++) {
        const s = (step / 12) * circ;
        const r = packReefJellyfishInto(cylRing, s, 0, 12, 'high', true, cylScratch, () => -8.0);
        if (r.visibleCount > 0) foundAnyLagoon = true;
        for (let i = 0; i < cylScratch.recordCount; i++) {
          const rec = cylScratch.records[i];
          if (!rec) continue;
          expect(isReefJellyfishInOneillWindow(cylRing, rec.absS)).toBe(false);
          expect(isReefJellyfishInOneillWindow(cylRing, rec.absS + rec.driftSpanM)).toBe(false);
          expect(isReefJellyfishInOneillWindow(cylRing, rec.absS - rec.driftSpanM)).toBe(false);
        }
      }
      expect(foundAnyLagoon).toBe(true);
    }
  });

  it('enforces strict 0-draw skips across arid/wrecked/altitude/inactive gates while glowing actively at dusk/night', async () => {
    const capture = makeMockDevice(true);
    const ring = debugRing();
    const pass = new ReefJellyfishPass();
    pass.setHeightSampler(SHALLOW_LAGOON_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.3, 0.2, 0.92] });
    await pass.init(capture.device, ring);

    const assertSkipped = (
      ctx: FrameContext,
      expectedReason: typeof pass.stats.lastSkippedReason,
    ) => {
      const wBefore = capture.writeCalls.length;
      const dBefore = capture.drawCalls.length;
      pass.encode(ctx);
      expect(pass.stats.lastSkippedReason).toBe(expectedReason);
      expect(pass.stats.lastDrawCalls).toBe(0);
      expect(pass.stats.lastVisibleCount).toBe(0);
      expect(capture.writeCalls.length).toBe(wBefore);
      expect(capture.drawCalls.length).toBe(dBefore);
    };

    // 1. Disabled
    pass.setEnabled(false);
    assertSkipped(makeFrameCtx(capture, ring, { sharedColorPass: true }), 'inactive');
    pass.setEnabled(true);

    // 2. Zero viewport
    assertSkipped(makeFrameCtx(capture, ring, { width: 0, height: 720 }), 'zero-viewport');

    // 3. Wrecked
    const wrecked: RingSpec = { ...ring, condition: 'wrecked' };
    pass.setRing(wrecked);
    assertSkipped(makeFrameCtx(capture, wrecked), 'wrecked');

    // 4. Arid & volcanic biomes
    for (const gen of [
      'desert-dunes-v1',
      'salt-flats-v1',
      'mesa-buttes-v1',
      'volcanic-caldera-v1',
    ]) {
      const arid: RingSpec = { ...ring, generator: gen };
      pass.setRing(arid);
      assertSkipped(makeFrameCtx(capture, arid), 'arid-biome');
    }

    // 5. Dry world (oceanFraction === 0)
    const dryWorld: RingSpec = { ...ring, oceanFraction: 0.0 };
    pass.setRing(dryWorld);
    assertSkipped(makeFrameCtx(capture, dryWorld), 'no-shallows');

    // 6. High altitude (AGL > 140 m)
    pass.setRing(ring);
    assertSkipped(makeFrameCtx(capture, ring, { camH: 185 }), 'high-altitude');

    // 7. Night: ACTIVE with bioluminescence (biolumFactor === 1.0)!
    pass.setDebugOverride({ sunVisible: 0.0, sunDirLocal: [0.0, 0.0, -0.5] });
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, camH: 12 }));
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastDrawCalls).toBe(1);
    const nightParams = capture.writeCalls[capture.writeCalls.length - 2]?.floats;
    expect(nightParams?.[7]).toBe(Math.fround(1.0));

    // 8. No shallows (abyssal deep water)
    pass.setHeightSampler(DEEP_ABYSS_SAMPLER);
    assertSkipped(makeFrameCtx(capture, ring, { camH: 12 }), 'no-shallows');

    pass.destroy();
    expect(capture.destroyedBuffers).toBe(2);
  });

  it('coalesces into depth-attached sharedColorPass with HiFi-TAA viewport, standalone fallback & exact reducedMotion freeze', async () => {
    const capture = makeMockDevice(true);
    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1' };
    const pass = new ReefJellyfishPass();
    pass.setHeightSampler(SHALLOW_LAGOON_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.35, 0.22, 0.88] });
    await pass.init(capture.device, ring);

    // Coalesced sharedColorPass with HiFi-TAA scaled internal dimensions (640x360 vs 1280x720)
    pass.encode(
      makeFrameCtx(capture, ring, {
        width: 1280,
        height: 720,
        internalWidth: 640,
        internalHeight: 360,
        sharedColorPass: true,
        hasDepth: true,
        timeS: 44.2,
      }),
    );
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(capture.viewports[0]).toEqual([0, 0, 640, 360]);
    expect(capture.drawCalls[0]).toEqual({ v: 6, i: pass.stats.lastVisibleCount, coalesced: true });
    expect(capture.standalonePasses).toBe(0);

    // Standalone fallback when sharedColorPass is absent
    pass.encode(
      makeFrameCtx(capture, ring, {
        sharedColorPass: false,
        timeS: 44.2,
      }),
    );
    expect(pass.stats.lastCoalesced).toBe(false);
    expect(capture.standalonePasses).toBe(1);

    // Exact reducedMotion freeze writes REEF_JELLYFISH_FROZEN_TIME_S and dedups subsequent steady frame to 0 B
    pass.setReducedMotion(true);
    const writesBeforeFreeze = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 100.5 }));
    const paramsA = capture.writeCalls[writesBeforeFreeze]?.floats;
    expect(paramsA?.[0]).toBe(Math.fround(REEF_JELLYFISH_FROZEN_TIME_S));
    expect(paramsA?.[2]).toBe(Math.fround(REEF_JELLYFISH_HDR_CAP));
    expect(pass.stats.lastUploadedBytes).toBe(48);

    const writesAfterFreeze = capture.writeCalls.length;
    pass.encode(makeFrameCtx(capture, ring, { sharedColorPass: true, timeS: 999.75 }));
    expect(capture.writeCalls.length).toBe(writesAfterFreeze);
    expect(pass.stats.lastUploadedBytes).toBe(0);

    pass.destroy();
  });

  it('meets warm-frame CPU pack budget (< 0.15 ms/frame target, 10x CI guard)', async () => {
    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1' };
    const scratch = createReefJellyfishScratch();
    packReefJellyfishInto(ring, 1500, 0, 12, 'high', true, scratch, SHALLOW_LAGOON_SAMPLER);

    // Real budget: < 0.15 ms/frame (10x CI wall-clock guard = 1.5 ms/frame)
    const bench = await measureBudget(() => {
      packReefJellyfishInto(ring, 1500.25, 0, 12, 'high', true, scratch, SHALLOW_LAGOON_SAMPLER);
    });
    console.log(
      `cpu.reef-jellyfish warm pack: ${bench.ms.toFixed(4)} ms raw (${bench.normalisedMs.toFixed(4)} ms norm, factor=${bench.runnerFactor.toFixed(2)})`,
    );
    expect(bench.normalisedMs).toBeLessThan(1.5);
  });

  it('guards missing context/encoder targets before writeBuffer, coalesces with hasReadOnlyDepth, reuses standalone descriptor, and supports sync createRenderPipeline', async () => {
    const capture = makeMockDevice(true);
    const bglEntries: Array<{ binding: number; visibility: number }> = [];
    const syncDevice = {
      ...capture.device,
      createBindGroupLayout: (desc: GPUBindGroupLayoutDescriptor) => {
        for (const e of desc.entries) {
          bglEntries.push({ binding: e.binding, visibility: e.visibility });
        }
        return { desc };
      },
      createRenderPipelineAsync: undefined,
      createRenderPipeline: (desc: GPURenderPipelineDescriptor) => ({ desc }),
    } as unknown as GPUDevice;

    const ring: RingSpec = { ...debugRing(), generator: 'coral-atoll-v1' };
    const pass = new ReefJellyfishPass();
    pass.setHeightSampler(SHALLOW_LAGOON_SAMPLER);
    await pass.init(syncDevice, ring);

    expect(bglEntries).toEqual([
      { binding: 0, visibility: 0x1 },
      { binding: 1, visibility: 0x1 },
      { binding: 2, visibility: 0x1 },
    ]);

    const wgslF16 = buildReefJellyfishShaderWgsl(true);
    const wgslF32 = REEF_JELLYFISH_SHADER_WGSL;
    expect(wgslF16).toContain('@interpolate(flat) litBell: rjvec3');
    expect(wgslF16).not.toContain('discard;');
    expect(wgslF32).not.toContain('enable f16;');
    expect(wgslF32).toContain('alias rjvec3 = vec3<f32>;');

    // Missing frameUniforms or unusable standalone encoder skips cleanly before queue.writeBuffer
    const writesBefore = capture.writeCalls.length;
    const badStandalone = makeFrameCtx(capture, ring, { sharedColorPass: false });
    badStandalone.encoder = {} as unknown as GPUCommandEncoder;
    pass.encode(badStandalone);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(capture.writeCalls.length).toBe(writesBefore);

    const noFrameCtx = makeFrameCtx(capture, ring, { sharedColorPass: true });
    (noFrameCtx as { frameUniforms: GPUBuffer | undefined }).frameUniforms = undefined;
    pass.encode(noFrameCtx);
    expect(pass.stats.lastSkippedReason).toBe('inactive');
    expect(capture.writeCalls.length).toBe(writesBefore);

    // hasReadOnlyDepth coalesces without colorView/depthView
    const sharedEnc = {
      setViewport() {},
      setPipeline() {},
      setBindGroup() {},
      draw(v: number, i = 1) {
        capture.drawCalls.push({ v, i, coalesced: true });
      },
    } as unknown as GPURenderPassEncoder;
    const roCtx = makeFrameCtx(capture, ring, { sharedColorPass: false });
    roCtx.colorView = undefined as unknown as GPUTextureView;
    roCtx.depthView = undefined as unknown as GPUTextureView;
    roCtx.sharedColorPass = { encoder: sharedEnc, hasDepth: false, hasReadOnlyDepth: true };
    pass.encode(roCtx);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastCoalesced).toBe(true);
    expect(pass.stats.lastDrawCalls).toBe(1);

    // Standalone fallback reuses the exact same descriptor object & clears attachment views after end()
    const seenDescs: GPURenderPassDescriptor[] = [];
    const seenViews: Array<[unknown, unknown]> = [];
    const spyCtx = makeFrameCtx(capture, ring, { sharedColorPass: false });
    spyCtx.encoder = {
      beginRenderPass(desc: GPURenderPassDescriptor) {
        seenDescs.push(desc);
        const col = Array.from(desc.colorAttachments)[0];
        seenViews.push([col?.view ?? null, desc.depthStencilAttachment?.view ?? null]);
        return {
          setViewport() {},
          setPipeline() {},
          setBindGroup() {},
          draw() {},
          end() {},
        };
      },
    } as unknown as GPUCommandEncoder;
    pass.encode(spyCtx);
    pass.encode(spyCtx);
    expect(seenDescs.length).toBe(2);
    expect(seenDescs[0]).toBe(seenDescs[1]);
    expect(seenViews[0]?.[0]).toBe(spyCtx.colorView);
    expect(seenViews[0]?.[1]).toBe(spyCtx.depthView);
    const firstCol = Array.from(seenDescs[0]?.colorAttachments ?? [])[0];
    expect(firstCol?.view).toBeNull();
    expect(seenDescs[0]?.depthStencilAttachment?.view).toBeNull();

    pass.destroy();
  });

  it('hardens Metal 3 WGSL (zero bare normalize), overflow-safe wrapReefJellyfishAbsS, O’Neill band guards, f16 fallback & upload dedup', async () => {
    expect(REEF_JELLYFISH_SHADER_F16_WGSL).toBe(buildReefJellyfishShaderWgsl(true));
    for (const src of [REEF_JELLYFISH_SHADER_WGSL, REEF_JELLYFISH_SHADER_F16_WGSL]) {
      expect(src).toContain('clampReefJellyfishHdr');
      expect(src).toContain('rjSafeNorm3');
      expect(src).toContain('vec4<f32>(2.0, 2.0, 0.0, 1.0)');
      expect(src).not.toContain('vec4<f32>(0.0, 0.0, 2.0, 1.0)');
      expect(src).not.toMatch(/\bnormalize\s*\(/);
    }

    const C = 20_480;
    const hugeTs0 = 5 * 2 ** 1018;
    const wrappedHuge = wrapReefJellyfishAbsS(hugeTs0, 77.5, C);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(C);
    expect(Object.is(wrapReefJellyfishAbsS(0, -0, C), 0)).toBe(true);

    const cylDefault: RingSpec = {
      ...debugRing(),
      ends: 'caps',
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    expect(reefJellyfishOneillBandPairCount(cylDefault)).toBe(3);
    expect(reefJellyfishOneillBandPairCount({ ...cylDefault, bands: 0 })).toBe(0);
    expect(reefJellyfishOneillBandPairCount({ ...cylDefault, ends: 'rim' })).toBe(0);

    const ring = debugRing();
    expect(
      reefJellyfishStaticSkipReason(
        { ...ring, condition: '  WRECKED  ' as unknown as RingSpec['condition'] },
        true,
      ),
    ).toBe('wrecked');
    expect(reefJellyfishStaticSkipReason({ ...ring, generator: '  DESERT-DUNES-V1  ' }, true)).toBe(
      'arid-biome',
    );

    const capture = makeMockDevice(true);
    let attempts = 0;
    const fallbackDevice = {
      ...capture.device,
      createRenderPipelineAsync: async (desc: GPURenderPipelineDescriptor) => {
        attempts++;
        if (attempts === 1) throw new Error('simulated f16 compile error');
        return { desc };
      },
    } as unknown as GPUDevice;

    const pass = new ReefJellyfishPass();
    pass.setHeightSampler(SHALLOW_LAGOON_SAMPLER);
    pass.setDebugOverride({ sunVisible: 1, sunDirLocal: [0.35, 0.22, 0.88] });
    await pass.init(fallbackDevice, { ...ring, generator: 'coral-atoll-v1' });
    expect(attempts).toBe(2);
    expect(pass.usingF16).toBe(false);

    const ctx = makeFrameCtx(
      capture,
      { ...ring, generator: 'coral-atoll-v1' },
      {
        sharedColorPass: true,
        timeS: -18.25,
      },
    );
    ctx.view.ts0 = hugeTs0;
    pass.encode(ctx);
    expect(pass.stats.lastSkippedReason).toBe('none');
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBeGreaterThan(48);

    // Steady frame -> exact 0 uploaded bytes
    const writesBefore = capture.writeCalls.length;
    pass.encode(ctx);
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    expect(capture.writeCalls.length).toBe(writesBefore);

    pass.destroy();
  });
});
