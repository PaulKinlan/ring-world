import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createIceHaloPass, {
  buildIceHaloShaderWgsl,
  flag,
  ICE_HALO_PASS_ORDER,
  type IceHaloPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sampleRegionRgb(
  rgba: Uint8Array,
  width: number,
  height: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): { r: number; g: number; b: number; total: number; mean: number } {
  const x0 = Math.max(0, Math.floor(u0 * width));
  const x1 = Math.min(width, Math.ceil(u1 * width));
  const y0 = Math.max(0, Math.floor(v0 * height));
  const y1 = Math.min(height, Math.ceil(v1 * height));
  let r = 0;
  let g = 0;
  let b = 0;
  let pixels = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * width + x) * 4;
      r += rgba[idx] ?? 0;
      g += rgba[idx + 1] ?? 0;
      b += rgba[idx + 2] ?? 0;
      pixels++;
    }
  }
  const total = r + g + b;
  return { r, g, b, total, mean: pixels > 0 ? total / pixels : 0 };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

/** Clears depth to 0.5 (reversed-Z foreground solid) so hardware early-Z must reject all sky pixels. */
function foregroundDepthPass(): RenderPass {
  return {
    name: 'test-foreground-depth',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('IceHaloPass (WebGPU, ?flags=ice-halo)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders 22-deg prismatic halo ring + twin sundogs with dark inner sky, respects early-Z occlusion, 0-draw skips, reducedMotion, and 1080p budget', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'ice-halo')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'ice-halo')).toBe(true);
    expect(ICE_HALO_PASS_ORDER).toBe(SKY_PASS_ORDER + 7);
    expect(ICE_HALO_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const ring = { ...debugRing(), seed: 22022n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const sunElevRad = 0.34; // ~19.5 deg elevation -> strong 22-deg halo + bright horizontal sundogs
    const sunDir = [Math.cos(sunElevRad), 0, Math.sin(sunElevRad)] as const;

    const view = new FakeView();
    // Point camera straight at the sun so center is 0 deg (dark inner sky) and left/right ~22 deg flanks show sundogs!
    // With fovRad = 1.2 rad (~68.8 deg vertical) and 16:9 aspect (~102 deg horizontal),
    // 22 deg from center horizontally is tan(22 deg) / (aspect * tan(0.6)) ≈ 0.333 in NDC (u ≈ 0.5 ± 0.167).
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 850,
        yaw: 0,
        pitch: sunElevRad,
        fovRad: 1.2,
        timeS: 10,
      },
      true,
    );

    const pass = createIceHaloPass() as IceHaloPass;
    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'ice-halo', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Active sunlit halo + twin sundogs:
    //    - Center inside 22-deg ring (< 10 deg) MUST remain dark (0 RGB).
    //    - Left & right horizontal sundog flanks (~22 deg) AND upper 22-deg ring peak MUST glow!
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastHaloStrength).toBeGreaterThan(0.5);
    expect(pass.lastSundogStrength).toBeGreaterThan(0.4);

    const centerInner = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.44, 0.44, 0.56, 0.56);
    const leftSundog = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.28, 0.44, 0.38, 0.56);
    const rightSundog = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.62, 0.44, 0.72, 0.56);
    const topRing = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.44, 0.14, 0.56, 0.28);

    expect(centerInner.total).toBe(0);
    expect(leftSundog.total).toBeGreaterThan(200);
    expect(rightSundog.total).toBeGreaterThan(200);
    expect(topRing.total).toBeGreaterThan(80);
    // Horizontal sundogs should have higher per-pixel radiance than the pure circular top arc at low-to-mid elevation!
    expect(leftSundog.mean).toBeGreaterThan(topRing.mean);
    expect(rightSundog.mean).toBeGreaterThan(topRing.mean);
    // Genuine prismatic dispersion across the 22-deg edge: warm inner-red closest to sun, cool outer-blue outward!
    const innerEdge = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.33, 0.45, 0.37, 0.55);
    const outerTail = sampleRegionRgb(dayFrame.rgba, 256, 144, 0.24, 0.45, 0.3, 0.55);
    expect(innerEdge.r).toBeGreaterThan(innerEdge.b);
    expect(outerTail.b).toBeGreaterThan(outerTail.r);

    // 1b. Horizontal alignment check: when sun is to the right of camera forward (+u at yaw = 0),
    //     the halo must shift to the right half of the viewport (left-handed Arcward camera basis!).
    const rightSunDir = [
      Math.cos(sunElevRad) * Math.cos(0.42),
      Math.cos(sunElevRad) * Math.sin(0.42),
      Math.sin(sunElevRad),
    ] as const;
    pass.setDebugOverride({ sunDir: rightSunDir, sunVisible: 1 });
    const rightFrame = await captureFrame(r);
    const leftHalf = sampleRegionRgb(rightFrame.rgba, 256, 144, 0.0, 0.0, 0.45, 1.0);
    const rightHalf = sampleRegionRgb(rightFrame.rgba, 256, 144, 0.55, 0.0, 1.0, 1.0);
    expect(rightHalf.total).toBeGreaterThan(leftHalf.total);
    // 1c. Extreme oblique grazing sun (`dotFwd ~ 0.19`, outer annulus vertices behind camera `w < 0`)
    //     and zenith no-sundog ring both render cleanly without clipping artifacts!
    const obliqueSunDir = [
      Math.cos(0.25) * Math.cos(1.38),
      Math.cos(0.25) * Math.sin(1.38),
      Math.sin(0.25),
    ] as const;
    view.set({ yaw: 0, pitch: 0.25, fovRad: 1.35 }, true);
    pass.setDebugOverride({ sunDir: obliqueSunDir, sunVisible: 1 });
    const obliqueFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(
      sampleRegionRgb(obliqueFrame.rgba, 256, 144, 0.72, 0.2, 1.0, 0.85).total,
    ).toBeGreaterThan(120);

    // Zenith sun (sundogStrength == 0 -> tight 29.5 deg pure circular halo).
    const zenithSunDir = [Math.cos(1.1), 0.1, Math.sin(1.1)] as const;
    view.set({ yaw: 0, pitch: 1.05, fovRad: 1.2 }, true);
    pass.setDebugOverride({ sunDir: zenithSunDir, sunVisible: 1 });
    const zenithFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSundogStrength).toBe(0);
    expect(sumRgb(zenithFrame.rgba)).toBeGreaterThan(200);

    view.set({ yaw: 0, pitch: sunElevRad, fovRad: 1.2 }, true);
    pass.setDebugOverride({ sunDir, sunVisible: 1 });

    // 2. Reduced motion freezes cirrus shimmer to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    const redA = await captureFrame(r);
    view.set({ timeS: 70 }, true);
    const redB = await captureFrame(r);
    expect(maxByteDiff(redA.rgba, redB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10 }, true);

    // 3. Behind-camera 0-draw fast-skip.
    view.set({ yaw: Math.PI }, true);
    const behindFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('behind-camera');
    expect(sumRgb(behindFrame.rgba)).toBe(0);
    view.set({ yaw: 0 }, true);

    // 4. Deep night 0-draw fast-skip.
    pass.setDebugOverride({ sunDir, sunVisible: 0 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumRgb(nightFrame.rgba)).toBe(0);

    // 5. Airless vacuum 0-draw fast-skip.
    pass.setDebugOverride({ sunDir, sunVisible: 1 });
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 6. Hardware early-Z foreground occlusion (depth = 0.5): 0 pixels leaked over terrain/mountains.
    const occPass = createIceHaloPass() as IceHaloPass;
    occPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-foreground-depth', module: { default: () => foregroundDepthPass() } },
        { id: 'ice-halo', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. 1080p high warm frame Metal 3 budget check (real budget < 0.10 ms; CI 10x+ relaxed).
    const perfPass = createIceHaloPass() as IceHaloPass;
    perfPass.setDebugOverride({ sunDir, sunVisible: 1 });
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'ice-halo', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();
    const budget = await measureBudget(() => r1080.frame(), {
      rounds: 8,
      warmups: 2,
      pauseMs: 5,
    });
    console.info(
      `[ice-halo 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms, halo=${perfPass.lastHaloStrength.toFixed(2)}, sundog=${perfPass.lastSundogStrength.toFixed(2)}`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(50);
  });

  it('compiles f32 + shader-f16 hollow annulus WGSL with 0 errors and holds real GPU timestamp budget', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();

    const hasF16 = adapter.features.has('shader-f16');
    const hasTs = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasF16) requiredFeatures.push('shader-f16');
    if (hasTs) requiredFeatures.push('timestamp-query');
    const device = await adapter.requestDevice({ requiredFeatures });

    const ring = { ...debugRing(), seed: 22022n };
    const pass = createIceHaloPass() as IceHaloPass;
    const sunElevRad = 0.34;
    const sunDir = [Math.cos(sunElevRad), 0, Math.sin(sunElevRad)] as const;
    pass.setDebugOverride({ sunDir, sunVisible: 1 });

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = hasTs
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTs
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
        })
      : null;

    try {
      device.pushErrorScope('validation');

      const f32Mod = device.createShaderModule({ code: buildIceHaloShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildIceHaloShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);
      expect(pass.usesF16).toBe(hasF16);

      const isSoftware = isSoftwareWebGpuAdapter(adapter);
      const width = isSoftware ? 320 : 1920;
      const height = isSoftware ? 180 : 1080;
      const totalFrames = isSoftware ? 8 : 24;
      const warmupFrames = isSoftware ? 2 : 8;

      const colorTex = device.createTexture({
        size: [width, height],
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: [width, height],
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();

      const viewState = emptyViewState();
      viewState.h = 850;
      viewState.yaw = 0;
      viewState.pitch = sunElevRad;
      viewState.fovRad = 1.2;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = 14.0 + f * (1 / 60);
          const encoder = device.createCommandEncoder();
          encoder
            .beginRenderPass({
              colorAttachments: [
                {
                  view: colorView,
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                  loadOp: 'clear',
                  storeOp: 'store',
                },
              ],
              depthStencilAttachment: {
                view: depthView,
                depthClearValue: 0,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
              },
            })
            .end();

          let injectedTs = false;
          const timedEncoder = new Proxy(encoder, {
            get(target, prop) {
              if (prop === 'beginRenderPass') {
                return (desc: GPURenderPassDescriptor) => {
                  if (querySet && !injectedTs) {
                    injectedTs = true;
                    return target.beginRenderPass({
                      ...desc,
                      timestampWrites: {
                        querySet,
                        beginningOfPassWriteIndex: 0,
                        endOfPassWriteIndex: 1,
                      },
                    });
                  }
                  return target.beginRenderPass(desc);
                };
              }
              const v: unknown = Reflect.get(target, prop, target);
              return typeof v === 'function' ? v.bind(target) : v;
            },
          });

          const ctx: HifiFrameContext = {
            device,
            encoder: timedEncoder,
            colorView,
            depthView,
            frameUniforms,
            view: viewState,
            origin: { absS: 0, u: 0, h: 0 },
            ring,
            timeS: viewState.timeS,
            dtS: 1 / 60,
            quality: 'high',
            width,
            height,
          };
          pass.encode(ctx);

          if (querySet && resolveBuf && readBuf && injectedTs && f >= warmupFrames) {
            encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
            encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
            device.queue.submit([encoder.finish()]);
            await readBuf.mapAsync(GPUMapMode.READ);
            try {
              const ts = new BigUint64Array(readBuf.getMappedRange());
              const dtNs =
                ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0] ? ts[1] - ts[0] : 0n;
              samplesMs.push(Number(dtNs) / 1e6);
            } finally {
              readBuf.unmap();
            }
          } else {
            device.queue.submit([encoder.finish()]);
          }
        }

        await device.queue.onSubmittedWorkDone();
        expect(pass.lastDrawCalls).toBe(1);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.info(
            `[ice-halo] gpu.ice-halo ${width}x${height} high (f16=${hasF16}, sw=${isSoftware}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is <= 0.04 ms (hardware cap = 0.5 ms; SwiftShader cap = 25 ms).
          expect(p50).toBeLessThan(isSoftware ? 25.0 : 0.5);
        }
      } finally {
        colorTex.destroy();
        depthTex.destroy();
      }

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      frameUniforms.destroy();
      querySet?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      device.destroy();
    }
  });
});
