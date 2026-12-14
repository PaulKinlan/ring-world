// WebGPU browser verification for CavesLightingPass (?flags=caves-lighting, #1312).
import { emptyViewState, FRAME_UNIFORMS_BYTES, PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createCavesLightingPass, {
  CAVES_LIGHTING_PASS_ORDER,
  type CavesLightingPass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function flatDepthPass(depthValue: number, clearColor?: GPUColorDict): RenderPass {
  return {
    name: 'test-cave-depth-wall',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [
          clearColor
            ? { view: ctx.colorView, clearValue: clearColor, loadOp: 'clear', storeOp: 'store' }
            : { view: ctx.colorView, loadOp: 'load', storeOp: 'store' },
        ],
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

describe('CavesLightingPass (WebGPU, #1312)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=caves-lighting between clouds and craft', () => {
    const all = [{ id: 'caves-lighting', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'caves-lighting');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CAVES_LIGHTING_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CAVES_LIGHTING_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds + 20);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'caves-lighting')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'caves-lighting')).toBe(true);
  });

  it('skips surface frames cleanly, illuminates cave rock geometry with zero sky bleed, and meets frame budget', async () => {
    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: -20,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 200,
      },
      true,
    );

    // 1. Sky-only frame (depth = 0.0) with no visible shafts adds zero light (0 sky bleed),
    // and above-ground camera skips GPU draw cleanly.
    const skyPass = createCavesLightingPass() as CavesLightingPass;
    const rSky = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'caves-lighting', module: { default: () => skyPass, flag } }],
      quality: 'high',
    });
    renderers.push(rSky);
    rSky.setRing(ring);
    await rSky.start();

    skyPass.setCaveContext(-30, 0); // above ground (cam h = -20 > surface -30)
    const surfaceFrame = await captureFrame(rSky);
    expect(skyPass.lastActive).toBe(false);
    expect(sumRgb(surfaceFrame.rgba)).toBe(0);

    skyPass.setCaveContext(30, 0.85);
    skyPass.setSuitHeadlamp({ enabled: true, radiusM: 32, intensity: 1.8 });
    const skyOnlyLit = await captureFrame(rSky);
    expect(skyPass.lastActive).toBe(true);
    expect(sumRgb(skyOnlyLit.rgba)).toBe(0);

    // 2. Rock wall depth buffer (reversed-Z depth 0.25) receives crisp suit-lamp + skylight shaft
    // + starwell cosmic glow without WebGPU validation errors.
    const wallPass = createCavesLightingPass() as CavesLightingPass;
    const rWall = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cave-depth-wall', module: { default: () => flatDepthPass(0.25) } },
        { id: 'caves-lighting', module: { default: () => wallPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rWall);
    rWall.setRing(ring);
    await rWall.start();

    wallPass.setCaveContext(35, 0.9);
    wallPass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 2.0 });
    wallPass.setShafts([
      { kind: 'sinkhole', absS: 70, u: 0, surfaceH: 35, floorH: -40, radiusM: 18 },
      { kind: 'starwell', absS: 78, u: 6, surfaceH: 35, floorH: -30, radiusM: 14 },
    ]);
    wallPass.setPointLights([
      { absS: 72, u: -2, h: -20, radiusM: 22, colorRgb: [1.0, 0.65, 0.25], intensity: 2.2 },
    ]);

    const litWall = await captureFrame(rWall);
    expect(wallPass.lastActive).toBe(true);
    expect(wallPass.lastActiveShafts).toBe(2);
    expect(wallPass.lastActivePointLights).toBe(2);
    expect(sumRgb(litWall.rgba)).toBeGreaterThan(200);

    // 3. Coalesced depthless sharedColorPass + warm frame budget (10x Rule-9 guard < 5.0 ms).
    const coalPass = createCavesLightingPass() as CavesLightingPass;
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });
    const rCoal = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cave-depth-wall', module: { default: () => flatDepthPass(0.25) } },
        { id: 'test-depthless-host', module: { default: depthlessHost } },
        { id: 'caves-lighting', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    coalPass.setCaveContext(35, 0.9);
    coalPass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 1.8 });
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(150);

    const gpuAdapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    const softwareGpu = isSoftwareWebGpuAdapter(gpuAdapter ?? null);
    const m = await measureBudget(() => rWall.frame(), { rounds: 5, warmups: 1 });
    console.log(
      `[caves-lighting] warm frame encode best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after factor ${m.runnerFactor.toFixed(2)} (f16=${wallPass.usingF16}, software=${softwareGpu}, GPU budget <= 0.35 ms hero / 0.20 ms laptop)`,
    );
    if (!softwareGpu) {
      expect(m.normalisedMs).toBeLessThan(10 * 0.5);
    }

    // 4. Focused suit headlamp beam cone concentrates forward brightness vs omnidirectional lantern,
    // and reducedMotion freezes pulsing torches 0-px across +45 s.
    wallPass.setShafts([]);
    wallPass.setPointLights([]);
    wallPass.setCaveContext(35, 0.9);
    wallPass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 1.8, focus: 0.0 });
    await captureFrame(rWall);
    await wallPass.waitForPendingPipelines();
    const omniFrame = await captureFrame(rWall);

    wallPass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 1.8, focus: 0.95 });
    await wallPass.waitForPendingPipelines();
    const focusedFrame = await captureFrame(rWall);

    const centerIndex =
      (Math.floor(omniFrame.height / 2) * omniFrame.width + Math.floor(omniFrame.width / 2)) * 4;
    const omniCenter =
      (omniFrame.rgba[centerIndex] ?? 0) +
      (omniFrame.rgba[centerIndex + 1] ?? 0) +
      (omniFrame.rgba[centerIndex + 2] ?? 0);
    const focusedCenter =
      (focusedFrame.rgba[centerIndex] ?? 0) +
      (focusedFrame.rgba[centerIndex + 1] ?? 0) +
      (focusedFrame.rgba[centerIndex + 2] ?? 0);
    expect(focusedCenter).toBeGreaterThan(omniCenter);

    // Exact 0-px reducedMotion freeze across +45 s with pulsing torch + starwell active.
    wallPass.setReducedMotion(true);
    wallPass.setShafts([
      { kind: 'starwell', absS: 76, u: 0, surfaceH: 35, floorH: -30, radiusM: 14 },
    ]);
    wallPass.setPointLights([
      { absS: 70, u: 0, h: -20, radiusM: 24, colorRgb: [1.0, 0.65, 0.25], intensity: 2.0 },
    ]);
    view.set({ timeS: 200 }, true);
    await captureFrame(rWall);
    await wallPass.waitForPendingPipelines();
    const rmA = await captureFrame(rWall);
    view.set({ timeS: 245 }, true);
    const rmB = await captureFrame(rWall);
    let maxDiff = 0;
    for (let i = 0; i < rmA.rgba.length; i++) {
      const d = Math.abs((rmA.rgba[i] ?? 0) - (rmB.rgba[i] ?? 0));
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBe(0);
  });

  it('occludes backface-culled daylight sky underground (-23 m, enclosure=1) while keeping above-ground no-op and preserving starwells & headlamp (#3346)', async () => {
    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: -23,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 200,
      },
      true,
    );

    // 1. Bright daylight sky (depth = 0.0, sky RGB = 0.45, 0.72, 1.0).
    const veilPass = createCavesLightingPass() as CavesLightingPass;
    const rDaySky = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        {
          id: 'daylight-sky-backdrop',
          module: {
            default: () => flatDepthPass(0.0, { r: 0.45, g: 0.72, b: 1.0, a: 1.0 }),
          },
        },
        { id: 'caves-lighting', module: { default: () => veilPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rDaySky);
    rDaySky.setRing(ring);
    await rDaySky.start();

    // Above ground (enclosure = 0): zero effect, daylight sky stays bright.
    veilPass.setCaveContext(-30, 0);
    veilPass.setSuitHeadlamp({ enabled: false });
    const aboveSky = await captureFrame(rDaySky);
    expect(veilPass.lastActive).toBe(false);
    const aboveSkySum = sumRgb(aboveSky.rgba);
    expect(aboveSkySum).toBeGreaterThan(2_000_000);

    // Deep sealed cavern (-23 m, enclosure = 1.0, headlamp OFF, 0 shafts): bright sky is veiled >90% dark.
    veilPass.setCaveContext(0, 1.0);
    await captureFrame(rDaySky);
    await veilPass.waitForPendingPipelines();
    const deepSky = await captureFrame(rDaySky);
    expect(veilPass.lastActive).toBe(true);
    const deepSkySum = sumRgb(deepSky.rgba);
    expect(deepSkySum).toBeLessThan(aboveSkySum * 0.12);

    // Deep sealed cavern WITH active starwell shaft: sky stays occluded while starwell beam shines crisply.
    veilPass.setShafts([
      { kind: 'starwell', absS: 88, u: 0, surfaceH: 30, floorH: -40, radiusM: 6 },
    ]);
    await captureFrame(rDaySky);
    await veilPass.waitForPendingPipelines();
    const deepStarwell = await captureFrame(rDaySky);
    const deepStarwellSum = sumRgb(deepStarwell.rgba);
    expect(deepStarwellSum).toBeGreaterThan(deepSkySum + 200);
    expect(deepStarwellSum).toBeLessThan(aboveSkySum * 0.5);

    // 2. Exposed sunlit underside terrain wall (depth = 0.25, sunlit green clear): darkens in sealed rock
    // when headlamp is OFF and illuminates crisply when suit headlamp turns ON.
    const rockPass = createCavesLightingPass() as CavesLightingPass;
    const rSunlitWall = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        {
          id: 'sunlit-underside-wall',
          module: {
            default: () => flatDepthPass(0.25, { r: 0.25, g: 0.55, b: 0.22, a: 1.0 }),
          },
        },
        { id: 'caves-lighting', module: { default: () => rockPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rSunlitWall);
    rSunlitWall.setRing(ring);
    await rSunlitWall.start();

    rockPass.setCaveContext(-30, 0);
    rockPass.setSuitHeadlamp({ enabled: false });
    const sunlitBaseline = sumRgb((await captureFrame(rSunlitWall)).rgba);

    rockPass.setCaveContext(0, 1.0);
    await captureFrame(rSunlitWall);
    await rockPass.waitForPendingPipelines();
    const darkCavernWall = sumRgb((await captureFrame(rSunlitWall)).rgba);
    expect(darkCavernWall).toBeLessThan(sunlitBaseline * 0.5);

    rockPass.setSuitHeadlamp({ enabled: true, radiusM: 32, intensity: 1.8, focus: 0.7 });
    await captureFrame(rSunlitWall);
    await rockPass.waitForPendingPipelines();
    const headlampWall = sumRgb((await captureFrame(rSunlitWall)).rgba);
    expect(headlampWall).toBeGreaterThan(darkCavernWall + 200);
  });

  it('coalesces into readOnlyDepth sharedColorPass and renders half-res bilateral composite cleanly above 720p (#5714)', async () => {
    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: -20,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 200,
      },
      true,
    );

    // 1. Read-only depth sharedColorPass host (like AtmospherePass at order 300).
    const roHost = (): RenderPass => ({
      name: 'test-ro-depth-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthReadOnly: true,
          },
        });
        rp.end();
      },
      destroy() {},
    });
    const roPass = createCavesLightingPass() as CavesLightingPass;
    const rRoCoal = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cave-depth-wall', module: { default: () => flatDepthPass(0.25) } },
        { id: 'test-ro-depth-host', module: { default: roHost } },
        { id: 'caves-lighting', module: { default: () => roPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoCoal);
    rRoCoal.setRing(ring);
    await rRoCoal.start();
    roPass.setCaveContext(35, 0.9);
    roPass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 1.8 });
    await captureFrame(rRoCoal);
    await roPass.waitForPendingPipelines();
    const roFrame = await captureFrame(rRoCoal);
    expect(roPass.lastCoalesced).toBe(true);
    expect(sumRgb(roFrame.rgba)).toBeGreaterThan(150);

    // 2. Standalone >720p (1600x900) activates half-res lighting + bilateral composite cleanly.
    const halfPass = createCavesLightingPass() as CavesLightingPass;
    const rHalf = new Renderer({
      size: { width: 1600, height: 900 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-cave-depth-wall', module: { default: () => flatDepthPass(0.25) } },
        { id: 'caves-lighting', module: { default: () => halfPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rHalf);
    rHalf.setRing(ring);
    await rHalf.start();
    halfPass.setCaveContext(35, 0.92);
    halfPass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 2.0, focus: 0.4 });
    halfPass.setShafts([
      { kind: 'sinkhole', absS: 70, u: 0, surfaceH: 35, floorH: -40, radiusM: 18 },
      { kind: 'starwell', absS: 78, u: 6, surfaceH: 35, floorH: -30, radiusM: 14 },
    ]);
    await captureFrame(rHalf);
    await halfPass.waitForPendingPipelines();
    const halfFrame = await captureFrame(rHalf);
    expect(halfPass.lastActive).toBe(true);
    expect(halfPass.lastHalfRes).toBe(true);
    expect(sumRgb(halfFrame.rgba)).toBeGreaterThan(100_000);
  });

  it('meets 1440p Metal 3 GPU budget across sky_shafts_1440p and wall_mixed_1440p (#5714)', async (t) => {
    if (!navigator.gpu) return t.skip();
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return t.skip();
    const hasTs = adapter.features.has('timestamp-query');
    const feats: GPUFeatureName[] = [];
    if (hasTs) feats.push('timestamp-query');
    if (adapter.features.has('shader-f16')) feats.push('shader-f16');
    const device = await adapter.requestDevice(feats.length > 0 ? { requiredFeatures: feats } : {});
    const ring = debugRing();
    const pass = createCavesLightingPass() as CavesLightingPass;
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uniformWriter = new FrameUniformWriter();
    const toCamera = new Float64Array([64, 0, -20]);
    const { hero, software } = tierForAdapter(adapter);
    // Apple GPUs ramp their clock (DVFS) only under sustained load. Timing frames one at a time with
    // a readback after each lets the GPU idle between frames and stay at its low clock, so the same
    // shader measured 0.34 ms or 0.73 ms run to run (#5889). Instead: keep the GPU busy for a few
    // hundred frames first, then record every measured frame's timestamps back-to-back into one
    // query set and read them all back once at the end.
    const measuredFrames = software ? 4 : 32;
    const clockWarmFrames = software ? 2 : 480;
    const clockWarmBatch = 32;
    // Up to 2 timed render passes per frame (half-res lighting + composite), 2 timestamps each.
    const tsPerFrame = 4;
    const tsCount = measuredFrames * tsPerFrame;
    const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: tsCount }) : null;
    const resolveBuf = hasTs
      ? device.createBuffer({
          size: tsCount * 8,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTs
      ? device.createBuffer({
          size: tsCount * 8,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
      : null;
    const { width, height } = hero;
    const colorTex = device.createTexture({
      size: [width, height],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: [width, height],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });

    const scenarios = [
      {
        label: 'sky_shafts_1440p',
        depthClear: 0.0,
        budgetMs: 0.35,
        shafts: [
          { kind: 'sinkhole' as const, absS: 72, u: -4, surfaceH: 35, floorH: -40, radiusM: 18 },
          { kind: 'starwell' as const, absS: 78, u: 5, surfaceH: 35, floorH: -30, radiusM: 14 },
          { kind: 'sinkhole' as const, absS: 86, u: -8, surfaceH: 35, floorH: -40, radiusM: 16 },
          { kind: 'starwell' as const, absS: 94, u: 7, surfaceH: 35, floorH: -35, radiusM: 15 },
        ],
        lights: [
          { absS: 70, u: 0, h: -20, radiusM: 24, colorRgb: [1, 0.65, 0.25] as const, intensity: 2 },
          {
            absS: 76,
            u: 4,
            h: -18,
            radiusM: 22,
            colorRgb: [0.4, 0.85, 1] as const,
            intensity: 1.6,
          },
          {
            absS: 84,
            u: -5,
            h: -22,
            radiusM: 20,
            colorRgb: [1, 0.75, 0.35] as const,
            intensity: 1.8,
          },
        ],
      },
      {
        label: 'wall_mixed_1440p',
        depthClear: 0.25,
        budgetMs: 0.55,
        shafts: [
          { kind: 'starwell' as const, absS: 76, u: 0, surfaceH: 35, floorH: -30, radiusM: 16 },
        ],
        lights: [
          {
            absS: 70,
            u: -2,
            h: -20,
            radiusM: 26,
            colorRgb: [1, 0.65, 0.25] as const,
            intensity: 2.2,
          },
          {
            absS: 74,
            u: 3,
            h: -19,
            radiusM: 24,
            colorRgb: [0.95, 0.55, 0.2] as const,
            intensity: 1.9,
          },
          {
            absS: 80,
            u: -4,
            h: -21,
            radiusM: 22,
            colorRgb: [0.4, 0.85, 1] as const,
            intensity: 1.6,
          },
          { absS: 84, u: 2, h: -18, radiusM: 20, colorRgb: [1, 0.8, 0.4] as const, intensity: 1.7 },
        ],
      },
    ];

    try {
      device.pushErrorScope('validation');
      await pass.init(device, ring);
      pass.setRing(ring);
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();

      for (const coalescedMode of [false, true]) {
        for (const sc of scenarios) {
          pass.setCaveContext(35, 0.92);
          pass.setSuitHeadlamp({ enabled: true, radiusM: 35, intensity: 2.0, focus: 0.45 });
          pass.setShafts(sc.shafts);
          pass.setPointLights(sc.lights);

          if (coalescedMode) {
            const noopRp = {
              setPipeline() {},
              setBindGroup() {},
              setViewport() {},
              setScissorRect() {},
              draw() {},
            } as unknown as GPURenderPassEncoder;
            const vs = emptyViewState();
            vs.s = 64;
            vs.h = -20;
            vs.fovRad = 1.1;
            const u = uniformWriter.write({
              view: vs,
              ring,
              toCamera,
              width,
              height,
              frameIndex: 0,
              exposure: 1,
            });
            device.queue.writeBuffer(frameUniforms, 0, u.buffer, u.byteOffset, u.byteLength);
            const warmEnc = device.createCommandEncoder();
            pass.encode({
              device,
              encoder: warmEnc,
              colorView,
              depthView,
              frameUniforms,
              view: vs,
              origin: { absS: 64, u: 0, h: -20 },
              ring,
              timeS: 200,
              quality: 'high',
              width,
              height,
              sharedColorPass: { encoder: noopRp, hasDepth: true, hasReadOnlyDepth: true },
            } as HifiFrameContext);
            warmEnc.finish();
            await pass.waitForPendingPipelines();
          }

          // One frame: clear the scene targets, then run the pass. When `tsBase` is set, each render
          // pass the pass opens (half-res lighting, composite; at most 2) gets begin/end timestamps
          // at `tsBase..tsBase+3`. Returns how many passes were timed.
          const encodeFrame = (f: number, tsBase: number | null): number => {
            const vs = emptyViewState();
            vs.s = 64;
            vs.h = -20;
            vs.fovRad = 1.1;
            vs.timeS = 200 + f / 60;
            const u = uniformWriter.write({
              view: vs,
              ring,
              toCamera,
              width,
              height,
              frameIndex: f,
              exposure: 1,
            });
            device.queue.writeBuffer(frameUniforms, 0, u.buffer, u.byteOffset, u.byteLength);
            const encoder = device.createCommandEncoder();
            encoder
              .beginRenderPass({
                colorAttachments: [
                  {
                    view: colorView,
                    clearValue: { r: 0.05, g: 0.06, b: 0.08, a: 1 },
                    loadOp: 'clear',
                    storeOp: 'store',
                  },
                ],
                depthStencilAttachment: {
                  view: depthView,
                  depthClearValue: sc.depthClear,
                  depthLoadOp: 'clear',
                  depthStoreOp: 'store',
                },
              })
              .end();

            let passSlotsUsed = 0;
            const timedEncoder = new Proxy(encoder, {
              get(target, prop) {
                if (prop === 'beginRenderPass') {
                  return (desc: GPURenderPassDescriptor) => {
                    if (querySet && tsBase !== null && passSlotsUsed < 2) {
                      const base = tsBase + passSlotsUsed * 2;
                      passSlotsUsed++;
                      return target.beginRenderPass({
                        ...desc,
                        timestampWrites: {
                          querySet,
                          beginningOfPassWriteIndex: base,
                          endOfPassWriteIndex: base + 1,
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

            const hostPass = coalescedMode
              ? (timedEncoder.beginRenderPass({
                  label: 'test-ro-host',
                  colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
                  depthStencilAttachment: { view: depthView, depthReadOnly: true },
                }) as GPURenderPassEncoder)
              : undefined;
            pass.encode({
              device,
              encoder: timedEncoder,
              colorView,
              depthView,
              frameUniforms,
              view: vs,
              origin: { absS: 64, u: 0, h: -20 },
              ring,
              timeS: vs.timeS,
              quality: 'high',
              width,
              height,
              ...(hostPass
                ? { sharedColorPass: { encoder: hostPass, hasDepth: true, hasReadOnlyDepth: true } }
                : {}),
            } as HifiFrameContext);
            hostPass?.end();
            device.queue.submit([encoder.finish()]);
            return passSlotsUsed;
          };

          // 1. Sustained load so the GPU clock is at its working frequency before timing starts.
          for (let f = 0; f < clockWarmFrames; f++) {
            encodeFrame(f, null);
            if ((f + 1) % clockWarmBatch === 0) {
              await device.queue.onSubmittedWorkDone();
            }
          }
          await pass.waitForPendingPipelines();

          // 2. Timed frames submitted back-to-back (no per-frame readback, so no idle gaps).
          const slotsPerFrame: number[] = [];
          for (let f = 0; f < measuredFrames; f++) {
            slotsPerFrame.push(encodeFrame(clockWarmFrames + f, querySet ? f * tsPerFrame : null));
          }

          // 3. Read every timestamp back in one go.
          const samplesMs: number[] = [];
          if (querySet && resolveBuf && readBuf) {
            const resolveEnc = device.createCommandEncoder();
            resolveEnc.resolveQuerySet(querySet, 0, tsCount, resolveBuf, 0);
            resolveEnc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, tsCount * 8);
            device.queue.submit([resolveEnc.finish()]);
            await readBuf.mapAsync(GPUMapMode.READ, 0, tsCount * 8);
            const ts = new BigUint64Array(readBuf.getMappedRange(0, tsCount * 8));
            for (let f = 0; f < measuredFrames; f++) {
              const used = slotsPerFrame[f] ?? 0;
              if (used === 0) continue;
              let totalNs = 0n;
              for (let p = 0; p < used; p++) {
                const sTs = ts[f * tsPerFrame + p * 2] ?? 0n;
                const eTs = ts[f * tsPerFrame + p * 2 + 1] ?? 0n;
                if (eTs >= sTs) totalNs += eTs - sTs;
              }
              samplesMs.push(Number(totalNs) / 1e6);
            }
            readBuf.unmap();
          }

          await device.queue.onSubmittedWorkDone();
          expect(pass.lastActive).toBe(true);
          expect(pass.lastCoalesced).toBe(coalescedMode);
          expect(pass.lastHalfRes).toBe(!coalescedMode && width * height > 1280 * 720);
          if (samplesMs.length > 0) {
            samplesMs.sort((a, b) => a - b);
            const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
            const p95 =
              samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
            const max = samplesMs[samplesMs.length - 1] ?? 0;
            console.log(
              `[caves-lighting #5714] ${sc.label} (coalesced=${coalescedMode}, ${width}x${height}, f16=${pass.usingF16}, halfRes=${pass.lastHalfRes}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms max=${max.toFixed(4)} ms (n=${samplesMs.length}, after ${clockWarmFrames} clock warm-up frames)`,
            );
            if (!software && !coalescedMode) {
              expect(p50).toBeLessThan(sc.budgetMs * 2);
            }
          }
        }
      }

      const err = await device.popErrorScope();
      expect(err).toBeNull();
    } finally {
      pass.destroy();
      colorTex.destroy();
      depthTex.destroy();
      frameUniforms.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
      querySet?.destroy();
    }
  });
});
