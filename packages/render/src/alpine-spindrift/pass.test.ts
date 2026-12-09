import { PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import createAlpineSpindriftPass, {
  ALPINE_SPINDRIFT_PASS_ORDER,
  ALPINE_SPINDRIFT_SHADER_WGSL,
  type AlpineSpindriftPass,
  composeAlpineSpindriftWgsl,
  flag,
} from './pass.ts';
import {
  ALPINE_SPINDRIFT_INSTANCE_FLOATS,
  ALPINE_SPINDRIFT_MIN_AIR_DENSITY,
  type AlpineHeightSampler,
  type AlpineSpindriftSkipReason,
  computeAlpineSnowlineM,
  createAlpineSpindriftScratch,
  isSpindriftInOneillWindow,
  packAlpineSpindriftInto,
} from './placement.ts';

function makeMockGpuHarness() {
  let writeBufferCalls = 0;
  let drawCalls = 0;
  let beginPassCalls = 0;
  let lastViewportW = 0;
  let lastViewportH = 0;
  const fakeDevice = {
    features: { has: (f: string) => f === 'shader-f16' },
    createShaderModule: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipelineAsync: async () => ({}),
    createBuffer: () => ({ destroy: () => {} }),
    createBindGroup: () => ({}),
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
    },
  } as unknown as GPUDevice;

  const makeCtx = (
    opts: { sharedHasDepth?: boolean; internalW?: number; internalH?: number } = {},
  ) =>
    ({
      view: { ts0: 0, s: 0, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 },
      timeS: 12,
      width: 1920,
      height: 1080,
      targets:
        opts.internalW && opts.internalH
          ? { internalWidth: opts.internalW, internalHeight: opts.internalH }
          : undefined,
      frameUniforms: {} as GPUBuffer,
      depthView: {} as GPUTextureView,
      colorView: {} as GPUTextureView,
      encoder: {
        beginRenderPass: () => {
          beginPassCalls++;
          return {
            setPipeline: () => {},
            setBindGroup: () => {},
            draw: () => {
              drawCalls++;
            },
            end: () => {},
          };
        },
      },
      sharedColorPass: opts.sharedHasDepth
        ? {
            hasDepth: true,
            hasReadOnlyDepth: false,
            encoder: {
              setViewport: (_x: number, _y: number, w: number, h: number) => {
                lastViewportW = w;
                lastViewportH = h;
              },
              setScissorRect: () => {},
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {
                drawCalls++;
              },
            },
          }
        : undefined,
    }) as unknown as Parameters<AlpineSpindriftPass['encode']>[0];

  return {
    fakeDevice,
    makeCtx,
    getCounts: () => ({
      writeBufferCalls,
      drawCalls,
      beginPassCalls,
      lastViewportW,
      lastViewportH,
    }),
    resetCounts: () => {
      writeBufferCalls = 0;
      drawCalls = 0;
      beginPassCalls = 0;
      lastViewportW = 0;
      lastViewportH = 0;
    },
  };
}

describe('AlpineSpindriftPass (Node unit)', () => {
  it('auto-discovers behind ?flags=alpine-spindrift at unused order 307 between waterfalls and clouds', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'alpine-spindrift');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ALPINE_SPINDRIFT_PASS_ORDER).toBe(PASS_ORDER.atmosphere + 7);
    expect(ALPINE_SPINDRIFT_PASS_ORDER).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(ALPINE_SPINDRIFT_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'alpine-spindrift')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'alpine-spindrift')).toBe(true);
  });

  it('detects snowline peaks across seams, caches probes, excludes Option B window strips, and freezes reducedMotion', () => {
    const ring = debugRing();
    const C = ring.circumferenceM;
    const coolRing: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 0.5 } };
    const hotRing: RingSpec = { ...ring, star: { ...ring.star, luminositySun: 1.9 } };
    expect(computeAlpineSnowlineM(coolRing)).toBeLessThan(computeAlpineSnowlineM(ring));
    expect(computeAlpineSnowlineM(ring)).toBeLessThan(computeAlpineSnowlineM(hotRing));

    // Sharp sinusoidal alpine ridge-crest range rising well above snowline (~480 m peaks).
    const alpinePeaks: AlpineHeightSampler = (_r, ts0, s, u) => {
      const ws = ts0 * TILE_BASE_M + s;
      return 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018);
    };
    const flatPlains: AlpineHeightSampler = () => 60;
    const flatPlateau: AlpineHeightSampler = () => 400; // high but 0 convexity / 0 ridge break

    const scratch = createAlpineSpindriftScratch();
    const res = {
      skip: false,
      reason: 'ok' as AlpineSpindriftSkipReason,
      bannerCount: 0,
      cacheHit: false,
      snowlineM: 260,
    };
    const baseView = { ts0: 0, s: C - 30, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 };

    // 1. Low warm plains & flat non-convex plateau fast-skip as 'no-peaks'.
    packAlpineSpindriftInto(ring, baseView, 10, false, flatPlains, null, scratch, res);
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-peaks');

    packAlpineSpindriftInto(ring, baseView, 10, false, flatPlateau, null, scratch, res);
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-peaks');

    // 2. Airless & wrecked fast-skips.
    packAlpineSpindriftInto(
      { ...ring, atmosphere: { ...ring.atmosphere, density: ALPINE_SPINDRIFT_MIN_AIR_DENSITY } },
      baseView,
      10,
      false,
      alpinePeaks,
      null,
      scratch,
      res,
    );
    expect(res.reason).toBe('vacuum');

    packAlpineSpindriftInto(
      { ...ring, condition: 'wrecked' },
      baseView,
      10,
      false,
      alpinePeaks,
      null,
      scratch,
      res,
    );
    expect(res.reason).toBe('wrecked');

    // 3. Active alpine range across s = C - 30 seam packs peaks, hits probe cache, and freezes reducedMotion.
    packAlpineSpindriftInto(
      ring,
      baseView,
      10,
      true,
      alpinePeaks,
      { sunDir: [0.98, 0, 0.12], sunVisible: 1, skyLight: 0.7 },
      scratch,
      res,
    );
    expect(res.skip).toBe(false);
    expect(res.reason).toBe('ok');
    expect(res.cacheHit).toBe(false);
    expect(res.bannerCount).toBeGreaterThan(4);
    expect(scratch.uniforms[1]).toBe(0);
    expect(scratch.uniforms[2]).toBe(1);
    expect(scratch.uniforms[12]).toBeGreaterThan(0.5); // dawn/dusk alpenglow warmth active!

    const uSnap = new Uint8Array(scratch.uniforms.buffer.slice(0));
    const iSnap = new Uint8Array(
      scratch.instances.buffer.slice(0, res.bannerCount * ALPINE_SPINDRIFT_INSTANCE_FLOATS * 4),
    );
    packAlpineSpindriftInto(
      ring,
      baseView,
      987.6,
      true,
      alpinePeaks,
      { sunDir: [0.98, 0, 0.12], sunVisible: 1, skyLight: 0.7 },
      scratch,
      res,
    );
    expect(res.cacheHit).toBe(true);
    expect(new Uint8Array(scratch.uniforms.buffer)).toEqual(uSnap);
    expect(
      new Uint8Array(
        scratch.instances.buffer.slice(0, res.bannerCount * ALPINE_SPINDRIFT_INSTANCE_FLOATS * 4),
      ),
    ).toEqual(iSnap);

    // 4. O'Neill Option B (`ends: 'caps', bands: 6`) strictly excludes window strips!
    const oneillBanded: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
    };
    const windowS = oneillBanded.circumferenceM * 0.25;
    const landS = oneillBanded.circumferenceM * (1 / 12);
    expect(isSpindriftInOneillWindow(oneillBanded, windowS, oneillBanded.circumferenceM)).toBe(
      true,
    );
    expect(isSpindriftInOneillWindow(oneillBanded, landS, oneillBanded.circumferenceM)).toBe(false);

    // Restrict peaks to a tight band near windowS (so only window strip cells have peaks) -> 0 banners!
    const windowOnlyPeaks: AlpineHeightSampler = (_r, ts0, s, u) => {
      const ws = ts0 * TILE_BASE_M + s;
      const d = Math.abs(ws - windowS);
      return d < 900 ? 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018) : 20;
    };
    packAlpineSpindriftInto(
      oneillBanded,
      {
        ts0: Math.floor(windowS / TILE_BASE_M),
        s: windowS % TILE_BASE_M,
        u: 0,
        h: 420,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
      },
      10,
      false,
      windowOnlyPeaks,
      null,
      scratch,
      res,
    );
    expect(res.skip).toBe(true);
    expect(res.reason).toBe('no-peaks');

    // On Land Strip 0 center, peaks pack cleanly!
    packAlpineSpindriftInto(
      oneillBanded,
      {
        ts0: Math.floor(landS / TILE_BASE_M),
        s: landS % TILE_BASE_M,
        u: 0,
        h: 420,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
      },
      10,
      false,
      alpinePeaks,
      null,
      scratch,
      res,
    );
    expect(res.skip).toBe(false);
    expect(res.bannerCount).toBeGreaterThan(2);
  });

  it('fast-skips with 0 GPU work, coalesces with HiFi-TAA internal viewport, supports shader-f16, and audits WGSL', async () => {
    const f16Wgsl = composeAlpineSpindriftWgsl(true);
    expect(ALPINE_SPINDRIFT_SHADER_WGSL).toContain('fn vs(');
    expect(ALPINE_SPINDRIFT_SHADER_WGSL).toContain('fn fs(');
    expect(ALPINE_SPINDRIFT_SHADER_WGSL).toContain('cylinderCamRelPos');
    expect(ALPINE_SPINDRIFT_SHADER_WGSL).toContain('miePhase');
    expect(f16Wgsl).toContain('enable f16;');
    expect(ALPINE_SPINDRIFT_SHADER_WGSL).not.toContain('pow(');
    expect(f16Wgsl).not.toContain('pow(');
    expect(ALPINE_SPINDRIFT_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\b/);

    const pass = createAlpineSpindriftPass() as AlpineSpindriftPass;
    pass.encode({} as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');

    const ring = debugRing();
    const harness = makeMockGpuHarness();
    await pass.init(harness.fakeDevice, ring);
    expect(pass.useF16).toBe(true);

    // Low ocean -> 0 GPU writes/draws.
    pass.setHeightSampler(() => -20);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('no-peaks');
    expect(harness.getCounts().drawCalls).toBe(0);
    expect(harness.getCounts().writeBufferCalls).toBe(0);

    // Active peaks + HiFi-TAA internal resolution targets -> coalesces & sets internal viewport!
    pass.setHeightSampler((_r, ts0, s, u) => {
      const ws = ts0 * TILE_BASE_M + s;
      return 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018);
    });
    pass.encode(harness.makeCtx({ sharedHasDepth: true, internalW: 1280, internalH: 720 }));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(harness.getCounts().beginPassCalls).toBe(0);
    expect(harness.getCounts().lastViewportW).toBe(1280);
    expect(harness.getCounts().lastViewportH).toBe(720);

    // Inactive -> 0 GPU work.
    harness.resetCounts();
    pass.setActive(false);
    pass.encode(harness.makeCtx({ sharedHasDepth: true }));
    expect(pass.lastSkipReason).toBe('inactive');
    expect(harness.getCounts().drawCalls).toBe(0);

    // Lifecycle & mid-init destroy cancellation.
    pass.destroy();
    pass.destroy();

    let triggerResolve: () => void = () => {};
    const slowDevice = {
      features: { has: () => false },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          triggerResolve = () => resolve({});
        }),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
    } as unknown as GPUDevice;

    const initPromise = pass.init(slowDevice, ring);
    pass.destroy();
    triggerResolve();
    await initPromise;
    pass.encode(harness.makeCtx());
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
  });

  it('applies 5-arg standalone viewport (640x360 internal + fallback on invalid dims) and guards missing encoder/targets', async () => {
    const pass = createAlpineSpindriftPass() as AlpineSpindriftPass;
    pass.setHeightSampler((_r, ts0, s, u) => {
      const ws = ts0 * TILE_BASE_M + s;
      return 340 + 180 * Math.cos(ws * 0.018) * Math.cos(u * 0.018);
    });
    const ring = debugRing();
    const viewports: number[][] = [];
    const scissors: number[][] = [];
    let beginPassCalls = 0;
    let drawCalls = 0;
    let ends = 0;

    const fakeDevice = {
      features: { has: (f: string) => f === 'shader-f16' },
      createShaderModule: () => ({}),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createRenderPipelineAsync: async () => ({}),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: { writeBuffer: () => {} },
    } as unknown as GPUDevice;

    await pass.init(fakeDevice, ring);

    const makeStandalone = (internalW?: number, internalH?: number) =>
      ({
        view: { ts0: 0, s: 0, u: 0, h: 420, yaw: 0, pitch: 0.05, fovRad: 1.15 },
        timeS: 12,
        width: 1920,
        height: 1080,
        targets:
          internalW !== undefined || internalH !== undefined
            ? { internalWidth: internalW, internalHeight: internalH }
            : undefined,
        frameUniforms: {} as GPUBuffer,
        depthView: {} as GPUTextureView,
        colorView: {} as GPUTextureView,
        encoder: {
          beginRenderPass: () => {
            beginPassCalls++;
            return {
              setViewport: (...args: number[]) => viewports.push(args),
              setScissorRect: (...args: number[]) => scissors.push(args),
              setPipeline: () => {},
              setBindGroup: () => {},
              draw: () => {
                drawCalls++;
              },
              end: () => {
                ends++;
              },
            };
          },
        },
      }) as unknown as Parameters<AlpineSpindriftPass['encode']>[0];

    pass.encode(makeStandalone(640, 360));
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastCoalesced).toBe(false);
    expect(pass.lastDrawCalls).toBe(1);
    expect(beginPassCalls).toBe(1);
    expect(ends).toBe(1);
    expect(drawCalls).toBe(1);
    expect(viewports).toEqual([[0, 0, 640, 360, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 640, 360]]);

    viewports.length = 0;
    scissors.length = 0;
    pass.encode(makeStandalone(Number.NaN, -5));
    expect(viewports).toEqual([[0, 0, 1920, 1080, 0, 1]]);
    expect(scissors).toEqual([[0, 0, 1920, 1080]]);

    const valid = makeStandalone(640, 360);
    pass.encode({ ...valid, frameUniforms: undefined } as never);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...valid, colorView: undefined } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...valid, depthView: undefined } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');
    pass.encode({ ...valid, encoder: {} } as never);
    expect(pass.lastSkipReason).toBe('uninitialized');

    pass.destroy();
  });
});
