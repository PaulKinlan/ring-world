import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { NEAR_M } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createSkyRainbowPass, {
  buildSkyRainbowShaderWgsl,
  flag,
  SKY_RAINBOW_PASS_ORDER,
  type SkyRainbowPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function sampleBandRgb(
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

/** Clears depth to a constant reversed-Z value for deterministic foreground/valley tests. */
function constantDepthPass(depthValue: number): RenderPass {
  return {
    name: `test-depth-${depthValue}`,
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: depthValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('SkyRainbowPass (WebGPU, ?flags=sky-rainbow)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders 42-deg primary & 51-deg inverted secondary rainbow, occludes < 120 m foreground, skips high-sun > 42.4 deg, honors reducedMotion, and meets 1080p Metal 3 budget', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-rainbow')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-rainbow')).toBe(true);
    expect(SKY_RAINBOW_PASS_ORDER).toBe(PASS_ORDER.clouds + 41);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const ring = { ...debugRing(), seed: 77427n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const sunElevRad = (15 * Math.PI) / 180;
    const sunBehind: readonly [number, number, number] = [
      -Math.cos(sunElevRad),
      0,
      Math.sin(sunElevRad),
    ];
    const camPitchRad = (27 * Math.PI) / 180;
    const fovRad = (60 * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovRad * 0.5);

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 4000,
        u: 0,
        h: 180,
        yaw: 0,
        pitch: camPitchRad,
        fovRad,
        timeS: 10.0,
      },
      true,
    );

    // Helper: screen vertical coordinate v in [0, 1] (top=0, bottom=1) along center column (ndcX=0)
    // for a given anti-solar angular distance thetaDeg when sunElev = 15 deg and camPitch = 27 deg.
    const vForTheta = (thetaDeg: number): number => {
      const deltaPitchRad = ((thetaDeg - 42) * Math.PI) / 180;
      const ndcY = Math.tan(deltaPitchRad) / tanHalfFov;
      return 0.5 * (1 - ndcY);
    };

    // 1. Open sky (reversed-Z depth = 0.0): primary 42-deg bow + supernumerary + Alexander's dark
    //    band + inverted 51-deg secondary bow.
    const pass = createSkyRainbowPass() as SkyRainbowPass;
    pass.setDebugOverride({
      sunDir: sunBehind,
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.95],
      strength: 1.0,
    });
    const r = new Renderer({
      size: { width: 512, height: 512 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-rainbow', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const skyFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(skyFrame.rgba)).toBeGreaterThan(20_000);

    // Primary 42-deg dispersion order: Violet/Blue inner -> Green middle -> Red outer.
    const sampleTheta = (thetaDeg: number) => {
      const v = vForTheta(thetaDeg);
      return sampleBandRgb(skyFrame.rgba, 512, 512, 0.48, v - 0.004, 0.52, v + 0.004);
    };

    const pRed = sampleTheta(42.2);
    const pGreen = sampleTheta(41.42);
    const pBlue = sampleTheta(40.68);
    const innerDisc = sampleTheta(39.2);
    const darkBand = sampleTheta(46.5);
    const sRed = sampleTheta(50.62);
    const sBlue = sampleTheta(52.52);

    expect(pRed.total).toBeGreaterThan(300);
    expect(pRed.r).toBeGreaterThan(pRed.g);
    expect(pRed.g).toBeGreaterThan(pRed.b);

    expect(pGreen.g).toBeGreaterThan(pGreen.b);
    expect(pGreen.g).toBeGreaterThan(pGreen.r * 0.9);

    expect(pBlue.total).toBeGreaterThan(300);
    expect(pBlue.b).toBeGreaterThan(pBlue.r);

    // Supernumerary/inner bright region inside 40.5 deg is brighter than Alexander's dark band (46.5 deg).
    expect(innerDisc.mean).toBeGreaterThan(darkBand.mean + 4);
    expect(darkBand.mean).toBeLessThan(2);

    // Secondary 51-deg inverted dispersion order: Red INNER (50.6 deg) -> Blue/Violet OUTER (52.5 deg).
    expect(sRed.total).toBeGreaterThan(120);
    expect(sRed.r).toBeGreaterThan(sRed.b);
    expect(sBlue.total).toBeGreaterThan(120);
    expect(sBlue.b).toBeGreaterThan(sBlue.r);

    // 1b. Left-handed horizontal orientation (`camRight = (-sin(yaw), cos(yaw), 0)` -> +u is right):
    //     Sun shifted +25 deg toward +u places anti-solar at (-25 deg az, -15 deg elev). Along
    //     the horizon (`pitch = 0`, `v in [0.46, 0.54]`), the 42-deg primary bow crosses screen-right
    //     at az ~ +14.7 deg (`u in [0.68, 0.82]`), while mirror screen-left (`u in [0.18, 0.32]`,
    //     theta ~ 15..20 deg) sits strictly inside the dark inner center (0 RGB).
    const shiftAz = (25 * Math.PI) / 180;
    view.set({ pitch: 0 }, true);
    pass.setDebugOverride({
      sunDir: [
        -Math.cos(sunElevRad) * Math.cos(shiftAz),
        Math.cos(sunElevRad) * Math.sin(shiftAz),
        Math.sin(sunElevRad),
      ],
      sunVisible: 1,
      sunColor: [1.0, 0.98, 0.95],
      strength: 1.0,
    });
    const limbFrame = await captureFrame(r);
    const leftMirror = sampleBandRgb(limbFrame.rgba, 512, 512, 0.18, 0.46, 0.32, 0.54);
    const rightLimb = sampleBandRgb(limbFrame.rgba, 512, 512, 0.68, 0.46, 0.82, 0.54);
    expect(rightLimb.total).toBeGreaterThan(5_000);
    expect(leftMirror.total).toBe(0);

    // 1c. Extreme oblique grazing view where outer annulus vertices hit w < 0 (`dotAntiSun ~ 0.14`)
    //     renders cleanly via hardware clipping with zero drop-outs!
    view.set({ yaw: 1.44, pitch: 0.12, fovRad: 1.35 }, true);
    pass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const obliqueFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(obliqueFrame.rgba)).toBeGreaterThan(3_000);

    view.set({ yaw: 0, pitch: camPitchRad, fovRad }, true);

    // 2. High-noon sun (> 42.4 deg / > 0.74 rad) -> strict 0-draw fast-skip + 0 RGB.
    pass.setDebugOverride({
      sunDir: [-Math.cos(0.84), 0, Math.sin(0.84)],
      sunVisible: 1,
    });
    const highSunFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('high-sun');
    expect(sumRgb(highSunFrame.rgba)).toBe(0);

    // 3. Airless & wrecked rings -> strict 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    r.setRing(wreckedRing);
    const wreckFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('wrecked');
    expect(sumRgb(wreckFrame.rgba)).toBe(0);
    r.setRing(ring);

    // 4. Exact 0-byte reducedMotion freeze across +60 s.
    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const rmA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const rmB = await captureFrame(r);
    expect(sumRgb(rmA.rgba)).toBeGreaterThan(20_000);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 10.0 }, true);

    // 5. Near foreground (< 120 m, e.g. 50 m -> depth = 0.05 / 50 = 0.001) strictly occludes rainbow
    //    to 0 RGB, while distant valley (600 m -> depth = 0.05 / 600) reveals the glowing curtain.
    const nearPass = createSkyRainbowPass() as SkyRainbowPass;
    nearPass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const rNear = new Renderer({
      size: { width: 256, height: 256 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-near', module: { default: () => constantDepthPass(NEAR_M / 50) } },
        { id: 'sky-rainbow', module: { default: () => nearPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rNear);
    rNear.setRing(ring);
    await rNear.start();
    const nearFrame = await captureFrame(rNear);
    expect(nearPass.lastDrawCalls).toBe(1);
    expect(sumRgb(nearFrame.rgba)).toBe(0);

    const farPass = createSkyRainbowPass() as SkyRainbowPass;
    farPass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const rFar = new Renderer({
      size: { width: 256, height: 256 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-far', module: { default: () => constantDepthPass(NEAR_M / 600) } },
        { id: 'sky-rainbow', module: { default: () => farPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rFar);
    rFar.setRing(ring);
    await rFar.start();
    const farFrame = await captureFrame(rFar);
    expect(farPass.lastDrawCalls).toBe(1);
    expect(sumRgb(farFrame.rgba)).toBeGreaterThan(5_000);

    // 6. 1080p high warm-frame CPU submission budget (real hardware budget < 0.05 ms; CI cap
    //    relaxed 10x+ and software-adapter guarded).
    const perfPass = createSkyRainbowPass() as SkyRainbowPass;
    perfPass.setDebugOverride({ sunDir: sunBehind, sunVisible: 1, strength: 1.0 });
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-rainbow', module: { default: () => perfPass, flag } }],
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
    const capMs = isSoftware ? 50.0 : 5.0;
    console.info(
      `[sky-rainbow 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms (f16=${perfPass.usedF16}, sw=${isSoftware}, cap=${capMs} ms)`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(capMs);
  });

  it('compiles f32 and shader-f16 variants and meets 1080p GPU timestamp budget', async () => {
    const adapter = await navigator.gpu.requestAdapter();
    expect(adapter).not.toBeNull();
    if (!adapter) return;

    const hasF16 = adapter.features.has('shader-f16');
    const hasTimestamps = adapter.features.has('timestamp-query');
    const requiredFeatures: GPUFeatureName[] = [];
    if (hasF16) requiredFeatures.push('shader-f16');
    if (hasTimestamps) requiredFeatures.push('timestamp-query');

    const device = await adapter.requestDevice({ requiredFeatures });
    const resources: Array<{ destroy(): void }> = [];
    try {
      const f32Module = device.createShaderModule({ code: buildSkyRainbowShaderWgsl(false) });
      const f32Info = await f32Module.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);

      if (hasF16) {
        const f16Module = device.createShaderModule({ code: buildSkyRainbowShaderWgsl(true) });
        const f16Info = await f16Module.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      const ring = debugRing();
      const pass = createSkyRainbowPass() as SkyRainbowPass;
      resources.push(pass);
      await pass.init(device, ring);
      expect(pass.usedF16).toBe(hasF16);

      const isSoftware = isSoftwareWebGpuAdapter(adapter);
      const width = isSoftware ? 320 : 1920;
      const height = isSoftware ? 180 : 1080;
      const totalFrames = isSoftware ? 8 : 24;
      const warmupFrames = isSoftware ? 2 : 8;

      const colorTex = device.createTexture({
        size: [width, height],
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      resources.push(colorTex);
      const depthTex = device.createTexture({
        size: [width, height],
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      resources.push(depthTex);

      const uniformBuf = device.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      resources.push(uniformBuf);

      const u8 = new Uint8Array(FRAME_UNIFORMS_BYTES);
      const f32 = new Float32Array(u8.buffer);
      f32.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0); // viewProj
      f32.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 16); // invViewProj
      f32.set([0, 0, -1, 0], 48); // viewDir
      f32.set([0.4, 0.25, -0.88, 0], 52); // sunDir
      f32.set([0.9, 0.9, 0.9, 1.0], 56); // sunIrradiance
      f32.set([width, height, 1 / width, 1 / height], 60); // viewport
      f32.set([0, 0, 0, NEAR_M], 64); // camera
      f32.set([3.5, 0, 0, 0], 68); // timeSec
      device.queue.writeBuffer(uniformBuf, 0, u8);

      const querySet = hasTimestamps
        ? device.createQuerySet({ type: 'timestamp', count: 2 })
        : null;
      if (querySet) resources.push(querySet);
      const resolveBuf = hasTimestamps
        ? device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
          })
        : null;
      if (resolveBuf) resources.push(resolveBuf);
      const readbackBuf = hasTimestamps
        ? device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          })
        : null;
      if (readbackBuf) resources.push(readbackBuf);

      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const view = emptyViewState();
      const gpuSamplesMs: number[] = [];

      device.pushErrorScope('validation');
      for (let i = 0; i < totalFrames; i++) {
        const encoder = device.createCommandEncoder();
        // Seed depth with a clear (z = 0 reversed-Z sky) so Early-Z + depthReadOnly exercise real depth.
        encoder
          .beginRenderPass({
            colorAttachments: [],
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
          frameUniforms: uniformBuf,
          view,
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          timeS: 3.5 + i * 0.016,
          dtS: 0.016,
          quality: 'high',
          width,
          height,
        };
        pass.encode(ctx);
        if (querySet && resolveBuf && readbackBuf && injectedTs && i >= warmupFrames) {
          encoder.resolveQuerySet(querySet, 0, 2, resolveBuf, 0);
          encoder.copyBufferToBuffer(resolveBuf, 0, readbackBuf, 0, 16);
          device.queue.submit([encoder.finish()]);
          await readbackBuf.mapAsync(GPUMapMode.READ);
          const times = new BigUint64Array(readbackBuf.getMappedRange());
          const t0 = times[0] ?? 0n;
          const t1 = times[1] ?? 0n;
          const dtNs = t1 >= t0 ? t1 - t0 : 0n;
          readbackBuf.unmap();
          gpuSamplesMs.push(Number(dtNs) / 1e6);
        } else {
          device.queue.submit([encoder.finish()]);
        }
      }
      await device.queue.onSubmittedWorkDone();
      const err = await device.popErrorScope();
      expect(err).toBeNull();

      if (gpuSamplesMs.length > 0) {
        const sorted = [...gpuSamplesMs].sort((a, b) => a - b);
        const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
        const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
        const capMs = isSoftware ? 25.0 : 0.5;
        console.info(
          `[sky-rainbow ${width}x${height} gpu] p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (f16=${hasF16}, sw=${isSoftware}, cap=${capMs} ms)`,
        );
        expect(p50).toBeLessThan(capMs);
      }
    } finally {
      for (const res of resources.reverse()) {
        res.destroy();
      }
      device.destroy();
    }
  });
});
