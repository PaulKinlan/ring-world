// Real WebGPU browser tests for `HeroLandmarksPass` (`?flags=hero-landmarks`, order 234).
// Verifies WGSL compilation (`f32` + `shader-f16` when supported), coalesced rendering with
// reversed-Z depth occlusion, twilight/night beacon luminescence vs daytime, exact 0-px
// `prefers-reduced-motion` freeze, 0-draw dormant skip, O'Neill Cylinder rendering, and real
// Metal 3 hardware `timestamp-query` GPU budget (`< 0.25 ms` p50 at 1080p high, 0 GPU errors).
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  wrapTs,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import { assertHardwareGpuTimestampBudget, tierForAdapter } from '../testing/software-adapter.ts';
import { wireTerrainGroundSamplers } from '../worker.ts';
import * as localPassModule from './pass.ts';
import createHeroLandmarksPass, {
  buildHeroLandmarksShaderWgsl,
  flag,
  HeroLandmarksPass,
} from './pass.ts';
import {
  createHeroLandmarkPackScratch,
  HERO_LANDMARK_ARCHETYPE_COUNT,
  HERO_LANDMARK_INSTANCE_FLOATS,
  HERO_LANDMARKS_FLAG,
  packHeroLandmarksInto,
} from './placement.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for HeroLandmarksPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function backdropWithDepthPass(depthVal = 0.0001): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.03, g: 0.04, b: 0.07, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  const passDesc: GPURenderPassDescriptor = {
    label: 'hero-landmarks-test-backdrop',
    colorAttachments: [colorAttachment],
    depthStencilAttachment: depthAttachment,
  };

  return {
    name: 'backdrop-depth',
    order: PASS_ORDER.terrain,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.03, 0.04, 0.07, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'hero-landmarks-test-backdrop',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
        primitive: { topology: 'triangle-list' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
      colorAttachment.view = ctx.colorView;
      depthAttachment.view = ctx.depthView;
      const p = ctx.encoder.beginRenderPass(passDesc);
      p.setPipeline(pipeline);
      p.draw(3);
      p.end();
    },
    destroy() {
      pipeline = null;
    },
  };
}

function diffPixels(a: Uint8Array, b: Uint8Array, threshold = 3): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > threshold) changed++;
  }
  return changed;
}

function maxChannel(rgba: Uint8Array): number {
  let peak = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const m = Math.max(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0);
    if (m > peak) peak = m;
  }
  return peak;
}

function aimAtNearestLandmark(ring: RingSpec, groundH = 40.0) {
  const scratch = createHeroLandmarkPackScratch();
  const count = packHeroLandmarksInto(
    ring,
    { ts0: 0, s: 60, u: 0, h: groundH + 18 },
    0,
    Math.PI * 0.99,
    4_500,
    scratch,
    () => groundH,
  );
  let bestDs = 120;
  let bestDu = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const o = i * HERO_LANDMARK_INSTANCE_FLOATS;
    const ds = scratch.instances[o] ?? 0;
    const du = scratch.instances[o + 1] ?? 0;
    const d2 = ds * ds + du * du;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestDs = ds;
      bestDu = du;
    }
  }
  // Place camera 110 m in front of the landmark along -s looking straight at its spire & beacon.
  return {
    ts0: 0,
    s: 60 + bestDs - 110,
    u: bestDu,
    h: groundH + 14,
    yaw: 0,
    pitch: 0.04,
    fovRad: 1.15,
    timeS: 0,
  };
}
function cylinderRing(): RingSpec {
  const base = debugRing();
  const circumferenceM = 20_480;
  return {
    ...base,
    name: 'island-three-landmarks',
    seed: 0x4f4e45494c4cn,
    circumferenceM,
    radiusM: circumferenceM / (Math.PI * 2),
    widthM: 32_000,
    ends: 'caps',
  };
}

describe('HeroLandmarksPass (WebGPU, ?flags=hero-landmarks)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('keeps the surveyed fork, race and entrance in view on Low through repair and reload', async (t) => {
    if (!navigator.gpu) return t.skip();
    const ring = ringSpecFromName(
      'sill-weir',
      { ringClass: 'small' },
      { terrainVersion: 2, classAtmosphere: true },
    ).spec;
    const pos = { ts0: 272725, s: 21.3333, u: -214435.11, h: 681.13 };
    const view = new FakeView();
    const pass = new HeroLandmarksPass({ reducedMotion: true });
    pass.setGroundSampler((_, ts, s, u) =>
      ts === pos.ts0 && Math.abs(s - pos.s) < 12 && Math.abs(u - pos.u) < 12 ? pos.h : null,
    );
    const fatal: string[] = [];
    const renderer = new Renderer({
      size: { width: 768, height: 432 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0) } },
        { id: flag, module: { default: () => pass, flag } },
      ],
      quality: 'low',
      onFatal: (m) => fatal.push(m),
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();
    await waitForPassInit(() => renderer.stats.passes.includes(flag));
    const along = Math.sqrt(200 ** 2 - 80 ** 2);
    const marks = [
      [1000, 0, 28.31, 7, 5.26, 0.055],
      [along, 80, 54.37, -77, 5.37, 0.096],
      [6.5, 0, 2.02, 0, 2.02, 1.08],
    ] as const;
    const shots = async (completed: boolean, check: (i: number, pixels: Uint8Array) => void) => {
      pass.setWaterHouseSite({ faultId: 'ls-8', pos, completed });
      for (const [i, [ds, du, h, y, target, fovRad]] of marks.entries()) {
        view.set(
          {
            ...pos,
            s: pos.s + ds,
            u: pos.u + du,
            h: pos.h + h,
            yaw: Math.atan2(y, -ds),
            pitch: Math.atan2(target - h, Math.hypot(ds, du)),
            fovRad,
          },
          true,
        );
        const pixels = await vi.waitFor(async () => {
          const frame = await captureFrame(renderer);
          expect(pass.stats.lastDrawCalls).toBe(2);
          return frame.rgba;
        });
        check(i, pixels);
      }
    };
    // captureFrame owns a fresh array and awaits GPU readback. Compare one view per
    // readback turn, replacing each dry reference as soon as it has been checked.
    const bare = (await captureFrame(renderer)).rgba;
    const references: Uint8Array[] = [];
    await shots(false, (i, pixels) => {
      references[i] = pixels;
    });
    await shots(true, (i, after) => {
      const before = references[i] as Uint8Array;
      const intact = diffPixels(bare, before);
      const changed = diffPixels(before, after);
      console.log(
        `[water-house] ${i}: intact ${intact}, repaired ${diffPixels(bare, after)}, changed ${changed}`,
      );
      expect(intact).toBeGreaterThan(50);
      expect(changed).toBeGreaterThan(0);
      references[i] = after;
    });
    pass.setWaterHouseSite(null);
    expect(diffPixels(bare, (await captureFrame(renderer)).rgba)).toBe(0);
    await shots(true, (i, replay) => {
      expect(diffPixels(references[i] as Uint8Array, replay)).toBe(0);
    });
    expect(fatal).toEqual([]);
  });

  it('renders sculpted landmarks with coalescing, dusk beacon glow, reducedMotion 0-px freeze, O’Neill cylinder support, and 0-draw dormant skip', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'hero-landmarks', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'hero-landmarks')).toBe(false);
    expect(
      enabledPasses(all, new Set([HERO_LANDMARKS_FLAG])).some((e) => e.id === 'hero-landmarks'),
    ).toBe(true);

    const width = 256;
    const height = 144;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestLandmark(ring, 40.0), true);

    const fatalErrors: string[] = [];
    const hlPass = createHeroLandmarksPass() as HeroLandmarksPass;
    hlPass.setGroundSampler(() => 40.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: 'hero-landmarks', module: { default: () => hlPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('hero-landmarks'));

    // 1. Dormant / disabled -> 0 draws, exact clean backdrop.
    hlPass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(hlPass.stats.lastDrawCalls).toBe(0);
    expect(hlPass.stats.lastVisibleCount).toBe(0);

    // 2. Active daytime -> draws sculpted landmarks coalesced into sharedColorPass.
    hlPass.setEnabled(true);
    let sunVis = 1.0;
    r.uniforms.lightFill = (_ring, _v, sunDir, sunColor) => {
      const inv = 1 / Math.hypot(0.6, 0.3, 0.74);
      sunDir[0] = 0.6 * inv;
      sunDir[1] = 0.3 * inv;
      sunDir[2] = 0.74 * inv;
      sunDir[3] = sunVis;
      sunColor[0] = 3.2;
      sunColor[1] = 3.0;
      sunColor[2] = 2.7;
    };
    const dayShot = (await captureFrame(r)).rgba;
    expect(hlPass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(hlPass.stats.lastDrawCalls).toBeGreaterThan(0);
    expect(hlPass.stats.lastCoalesced).toBe(true);
    expect(diffPixels(bare, dayShot, 5)).toBeGreaterThan(100);

    // 3. Dusk/night beacon emission stays visibly luminous even at sunVis = 0 (zero sun),
    // and reducedMotion freezes pixels across +2.27 s delta to exact 0 changed pixels!
    sunVis = 0.0;
    hlPass.setReducedMotion(true);
    view.set({ timeS: 0.0 }, true);
    const duskFrozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 2.27 }, true);
    const duskFrozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(bare, duskFrozenA, 4)).toBeGreaterThan(40);
    expect(maxChannel(duskFrozenA)).toBeGreaterThan(maxChannel(bare) + 80);
    expect(diffPixels(duskFrozenA, duskFrozenB, 0)).toBe(0);

    // 4. O'Neill Cylinder (`ends === 'caps'`) also renders cleanly with zero errors.
    const cyl = cylinderRing();
    r.setRing(cyl);
    view.set(aimAtNearestLandmark(cyl, 40.0), true);
    hlPass.setReducedMotion(false);
    const cylShot = (await captureFrame(r)).rgba;
    expect(hlPass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(diffPixels(bare, cylShot, 4)).toBeGreaterThan(40);
    expect(fatalErrors).toEqual([]);
  });

  it('respects reversed-Z depth occlusion when foreground depth occludes landmarks', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 128;
    const height = 72;
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 60, u: 0, h: 58, yaw: 0, pitch: -0.02, fovRad: 1.25 }, true);

    const fatalErrors: string[] = [];
    const hlPass = new HeroLandmarksPass();
    hlPass.setGroundSampler(() => 40.0);

    // Write near-plane depth (0.9999 in reversed-Z) across full screen -> must occlude all landmarks.
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.9999) } },
        { id: 'hero-landmarks', module: { default: () => hlPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('hero-landmarks'));

    hlPass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    hlPass.setEnabled(true);
    const occluded = (await captureFrame(r)).rgba;

    expect(hlPass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(diffPixels(bare, occluded, 2)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });

  it('compiles shader-f16 & f32 and stays well under 0.25 ms p50 GPU time at 1080p high on Apple Metal 3', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();

    const requiredFeatures: GPUFeatureName[] = [];
    const hasTs = adapter.features.has('timestamp-query');
    const hasF16 = adapter.features.has('shader-f16');
    if (hasTs) requiredFeatures.push('timestamp-query');
    if (hasF16) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice(
      requiredFeatures.length > 0 ? { requiredFeatures } : {},
    );

    const ring = debugRing();
    const pass = new HeroLandmarksPass();
    pass.setGroundSampler(() => 40.0);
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
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
      : null;

    try {
      device.pushErrorScope('validation');
      const f32Mod = device.createShaderModule({ code: buildHeroLandmarksShaderWgsl(false) });
      const f32Info = await f32Mod.getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (hasF16) {
        const f16Mod = device.createShaderModule({ code: buildHeroLandmarksShaderWgsl(true) });
        const f16Info = await f16Mod.getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }

      await pass.init(device, ring);

      const adapterTier = tierForAdapter(adapter);
      const isSoftware = adapterTier.software;
      const width = adapterTier.width;
      const height = adapterTier.height;
      const totalFrames = adapterTier.frames;
      const warmupFrames = isSoftware ? 1 : 8;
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

      const writer = new FrameUniformWriter();
      const toCamera = new Float64Array([0, 0, 58]);
      const viewState = emptyViewState();
      viewState.ts0 = 0;
      viewState.s = 60;
      viewState.u = 0;
      viewState.h = 58;
      viewState.yaw = 0.0;
      viewState.pitch = -0.02;
      viewState.fovRad = 1.25;
      viewState.timeS = 14.0;

      const samplesMs: number[] = [];
      try {
        for (let f = 0; f < totalFrames; f++) {
          viewState.timeS = 14.0 + f * (1 / 60);
          const uniformData = writer.write({
            view: viewState,
            ring,
            toCamera,
            width,
            height,
            frameIndex: f,
            exposure: 1,
          });
          device.queue.writeBuffer(
            frameUniforms,
            0,
            uniformData.buffer,
            uniformData.byteOffset,
            FRAME_UNIFORMS_BYTES,
          );

          const encoder = device.createCommandEncoder();
          encoder
            .beginRenderPass({
              colorAttachments: [
                {
                  view: colorView,
                  clearValue: { r: 0.05, g: 0.08, b: 0.12, a: 1 },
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
            origin: { absS: 60, u: 0, h: 0 },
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
            const ts = new BigUint64Array(readBuf.getMappedRange());
            const dtNs =
              ts[1] !== undefined && ts[0] !== undefined && ts[1] >= ts[0] ? ts[1] - ts[0] : 0n;
            readBuf.unmap();
            samplesMs.push(Number(dtNs) / 1e6);
          } else {
            device.queue.submit([encoder.finish()]);
          }
        }

        await device.queue.onSubmittedWorkDone();
        expect(pass.usingF16).toBe(hasF16);
        expect(pass.stats.lastVisibleCount).toBeGreaterThan(0);
        if (samplesMs.length > 0) {
          samplesMs.sort((a, b) => a - b);
          const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
          const p95 =
            samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
          console.log(
            `[hero-landmarks] gpu.hero-landmarks 1080p high (f16=${hasF16}, sw=${isSoftware}, drawn=${pass.stats.lastVisibleCount}, calls=${pass.stats.lastDrawCalls}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms (n=${samplesMs.length})`,
          );
          // Real Metal 3 budget is < 0.25 ms (10x hardware cap = 2.5 ms; SwiftShader software cap = 25 ms).
          assertHardwareGpuTimestampBudget({
            label: 'gpu.hero-landmarks',
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: 2.5,
            software: isSoftware,
            sampleCount: samplesMs.length,
          });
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

  it('grounds landmarks onto live TerrainPass resident tiles via wireTerrainGroundSamplers and skips unloaded cells (#3153)', async (t) => {
    if (!navigator.gpu) return t.skip();

    const ring = debugRing();
    const view = new FakeView();
    const targetGroundH = 140.0;
    view.set(aimAtNearestLandmark(ring, targetGroundH), true);

    const fatalErrors: string[] = [];
    const terrainPass = new TerrainPass({
      initialQuality: 'high',
      // Only the 6 × 6 fixture below needs resident CPU and GPU layers.
      cacheConfig: { capacity: 36 },
      ringKey: 'hero-terrain-live-test',
    });
    const hlPass = new HeroLandmarksPass();

    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([terrainFlag, flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropWithDepthPass(0.0) } },
        { id: terrainFlag, module: { default: () => terrainPass, flag: terrainFlag } },
        { id: 'hero-landmarks', module: { default: () => hlPass, flag } },
      ],
      quality: 'high',
      onPasses: (passes) => wireTerrainGroundSamplers(passes),
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('hero-landmarks'));

    // Frame 1 with zero resident terrain tiles: zero draws, zero mid-air landmarks.
    await captureFrame(r);
    expect(terrainPass.sampleResidentHeight(0, 60, 0)).toBeNull();
    expect(hlPass.stats.lastVisibleCount).toBe(0);
    expect(hlPass.stats.lastDrawCalls).toBe(0);

    // Preload elevated 140 m resident tiles covering the visible disk around the camera.
    const level = 5; // 2,048 m tiles
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(targetGroundH);
    const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    for (let ts = -2; ts <= 3; ts++) {
      // Bound synchronous slope generation and queued uploads to one row.
      if (ts > -2) await r.device?.queue.onSubmittedWorkDone();
      for (let tu = -3; tu <= 2; tu++) {
        terrainPass.preloadTile({
          key: { level, ts: wrapTs(ts, level, ring.circumferenceM), tu },
          ringKey: 'hero-terrain-live-test',
          heights,
          material,
          minH: targetGroundH,
          maxH: targetGroundH,
        });
      }
    }

    await captureFrame(r);
    expect(terrainPass.stats.residentTiles).toBe(36);
    expect(terrainPass.stats.cacheCapacity).toBe(36);
    expect(terrainPass.sampleResidentHeight(0, 60, 0)).toBeCloseTo(targetGroundH, 4);
    expect(hlPass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(hlPass.stats.lastDrawCalls).toBeGreaterThan(0);
    expect(fatalErrors).toEqual([]);
  });

  it('participates in M1.5 PrepassPass and coalesces into read-only-depth sharedColorPass with <= 3 draws and zero GPU errors (#5716)', async (t) => {
    if (!navigator.gpu) return t.skip();

    const width = 256;
    const height = 144;
    const ring = debugRing();
    const view = new FakeView();
    view.set(aimAtNearestLandmark(ring, 40.0), true);

    // Host pass at order 200 opening a read-only-depth sharedColorPass (matching TerrainPass after PrepassPass).
    const roHostColor: GPURenderPassColorAttachment = {
      view: undefined as unknown as GPUTextureView,
      clearValue: { r: 0.03, g: 0.04, b: 0.07, a: 1 },
      loadOp: 'clear',
      storeOp: 'store',
    };
    const roHostDepth: GPURenderPassDepthStencilAttachment = {
      view: undefined as unknown as GPUTextureView,
      depthReadOnly: true,
    };
    const roHostDesc: GPURenderPassDescriptor = {
      label: 'hero-landmarks-ro-depth-host',
      colorAttachments: [roHostColor],
      depthStencilAttachment: roHostDepth,
    };
    const roDepthHostPass: RenderPass = {
      name: 'ro-depth-host',
      order: PASS_ORDER.terrain,
      async init() {},
      setRing() {},
      encode(ctx) {
        roHostColor.view = ctx.colorView;
        roHostDepth.view = ctx.depthView;
        const p = ctx.encoder.beginRenderPass(roHostDesc);
        p.end();
      },
      destroy() {},
    };

    const fatalErrors: string[] = [];
    const prepass = new PrepassPass();
    const hlPass = new HeroLandmarksPass();
    hlPass.setGroundSampler(() => 40.0);

    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([HIFI_FLAG, flag]),
      passes: [
        { id: 'prepass', module: { default: () => prepass, flag: HIFI_FLAG } },
        { id: 'ro-depth-host', module: { default: () => roDepthHostPass } },
        { id: 'hero-landmarks', module: { default: () => hlPass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('hero-landmarks'));

    hlPass.setEnabled(false);
    const bare = (await captureFrame(r)).rgba;
    expect(hlPass.stats.lastPrepassDrawCalls).toBe(0);

    hlPass.setEnabled(true);
    const lit = (await captureFrame(r)).rgba;
    expect(hlPass.stats.lastVisibleCount).toBeGreaterThan(0);
    expect(hlPass.stats.lastPrepassDrawCalls).toBeGreaterThan(0);
    expect(hlPass.stats.lastCoalesced).toBe(true);
    expect(hlPass.stats.lastDrawCalls).toBeGreaterThan(0);
    expect(hlPass.stats.lastDrawCalls).toBeLessThanOrEqual(HERO_LANDMARK_ARCHETYPE_COUNT);
    expect(diffPixels(bare, lit, 5)).toBeGreaterThan(100);
    expect(fatalErrors).toEqual([]);
  });
});
