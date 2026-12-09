// Browser WebGPU validation for ColorPassCoalescer readOnlyDepth coalescing (#2080):
// - Verifies depthReadOnly: true host render passes expose sharedColorPass.hasReadOnlyDepth = true.
// - Verifies all 7 opted-in post-atmosphere passes coalesce into a single GPURenderPassEncoder
//   with zero WebGPU validation errors, and decline writable-depth hosts individually.
// - Verifies full Renderer integration with AtmospherePass (order 300) + all 7 overlay passes.
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  type RenderPass,
  VIEW_MODE,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import createAtmospherePass, {
  type AtmospherePass,
  flag as atmosphereFlag,
} from '../atmosphere/pass.ts';
import { CloudsPass, flag as cloudsFlag } from '../clouds/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { EcologyPass, flag as ecologyFlag } from '../ecology/pass.ts';
import { MicroLifePass, flag as microLifeFlag } from '../micro-life/pass.ts';
import { SignalCairnsPass, flag as signalCairnsFlag } from '../signal-cairns/pass.ts';
import { SurveyLensPass, flag as surveyLensFlag } from '../survey-lens/pass.ts';
import { TransitRidePass, flag as transitRideFlag } from '../transit-ride/pass.ts';
import { WeatherPass, flag as weatherFlag } from '../weather/pass.ts';
import { ColorPassCoalescer } from './coalesce.ts';
import {
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
  type SharedColorPass,
} from './hifi-hooks.ts';
import { Renderer } from './renderer.ts';
import { SCENE_COLOR_FORMAT, SceneTargets } from './targets.ts';
import { captureFrame, FakeView } from './testing.ts';
import { FrameUniformWriter } from './uniforms.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function waitFor(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for Renderer pass readiness');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function activateOverlays(opts: {
  microLife: MicroLifePass;
  ecology: EcologyPass;
  cairns: SignalCairnsPass;
  transit: TransitRidePass;
  weather: WeatherPass;
  surveyLens: SurveyLensPass;
}): void {
  opts.microLife.setDebugOverride({ skyLight: 0.9, sunVisible: 1.0, gustStrength: 0.4 });
  opts.ecology.setEcologyState({
    totalProducer: 0.85,
    totalConsumer: 0.65,
    damage: 0.1,
    growthScale: 1.1,
    wetnessScale: 1.2,
    seasonPhaseDeg: 135,
  });
  opts.cairns.setCairns([
    { kind: 'beacon', pos: { ts0: 0, s: 120, u: 10, h: 0 }, charge: 1, scale: 1 },
  ]);
  opts.transit.setRideTelemetry({
    phase: 'riding',
    direction: 'anti-spinward',
    isRimExpress: false,
    progress: 0.45,
    visualSpeedMps: 650_000,
    effectiveG: 0.9,
    weightless: false,
    altitudeM: -120,
    flicker: {
      sunVisible: 0.85,
      flickerHz: 18,
      bandPhase: 0.25,
      safePulseGain: 1.0,
      epilepsySafeClamped: true,
    },
  });
  opts.weather.setDebugOverride({ precipKind: 'rain', precipRate: 0.7, wetSurface: 0.5 });
  opts.surveyLens.setLensState({ active: true, mode: 'thermal-scanner', intensity: 0.95 });
}

describe('ColorPassCoalescer readOnlyDepth coalescing (WebGPU, #2080)', () => {
  it('coalesces all 7 post-atmosphere overlays into 1 depthReadOnly host pass with 0 validation errors and falls back on writable depth', async (t) => {
    if (!navigator.gpu) return t.skip();

    const { device } = await createGpu();
    cleanups.push(() => device.destroy());

    const ring = debugRing();
    const targets = new SceneTargets();
    cleanups.push(() => targets.destroy());
    targets.ensure(device, 128, 72);

    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => frameBuf.destroy());

    const writer = new FrameUniformWriter();
    const view = {
      ...emptyViewState(),
      s: 100,
      u: 0,
      h: 25,
      yaw: 0,
      pitch: 0.05,
      fovRad: 1.1,
      timeS: 10,
      mode: VIEW_MODE.walk,
    };
    const toCamera = new Float64Array([0, 0, 0]);
    const uniformBytes = writer.write({
      view,
      ring,
      toCamera,
      width: 128,
      height: 72,
      frameIndex: 1,
      exposure: 1,
      resetHistory: true,
    });
    device.queue.writeBuffer(
      frameBuf,
      0,
      uniformBytes.buffer,
      uniformBytes.byteOffset,
      FRAME_UNIFORMS_BYTES,
    );

    const clouds = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
    const microLife = new MicroLifePass();
    const ecology = new EcologyPass();
    const cairns = new SignalCairnsPass();
    const transit = new TransitRidePass();
    const weather = new WeatherPass();
    const surveyLens = new SurveyLensPass();
    const passes = [clouds, microLife, ecology, cairns, transit, weather, surveyLens];
    cleanups.push(() => {
      for (const p of passes) p.destroy();
    });

    device.pushErrorScope('validation');
    await Promise.all(passes.map((p) => p.init(device, ring)));
    clouds.setRing?.(ring);
    activateOverlays({ microLife, ecology, cairns, transit, weather, surveyLens });

    const roShader = device.createShaderModule({
      label: 'ro-depth-host',
      code: /* wgsl */ `
        @vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
          let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
          return vec4<f32>(p[vid], 0.0, 1.0);
        }
        @fragment fn fs() -> @location(0) vec4<f32> {
          return vec4<f32>(0.05, 0.1, 0.2, 1.0);
        }
      `,
    });
    const hostRoPipe = await device.createRenderPipelineAsync({
      label: 'ro-depth-host',
      layout: 'auto',
      vertex: { module: roShader, entryPoint: 'vs' },
      fragment: { module: roShader, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: READ_ONLY_DEPTH_STENCIL,
    });
    const hostWritablePipe = await device.createRenderPipelineAsync({
      label: 'writable-depth-host',
      layout: 'auto',
      vertex: { module: roShader, entryPoint: 'vs' },
      fragment: { module: roShader, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: {
        format: READ_ONLY_DEPTH_STENCIL.format,
        depthWriteEnabled: true,
        depthCompare: 'always',
      },
    });

    const colorView = targets.colorView as GPUTextureView;
    const depthView = targets.depthView as GPUTextureView;
    const coalescer = new ColorPassCoalescer();

    const makeEncoder = (counter: { count: number }): GPUCommandEncoder => {
      const rawEncoder = device.createCommandEncoder();
      const origBeginRenderPass = rawEncoder.beginRenderPass.bind(rawEncoder);
      return {
        __brand: 'GPUCommandEncoder',
        get label() {
          return rawEncoder.label;
        },
        set label(v: string) {
          rawEncoder.label = v;
        },
        beginRenderPass(desc: GPURenderPassDescriptor) {
          counter.count++;
          return origBeginRenderPass(desc);
        },
        beginComputePass: rawEncoder.beginComputePass.bind(rawEncoder),
        copyBufferToBuffer: rawEncoder.copyBufferToBuffer.bind(rawEncoder),
        copyBufferToTexture: rawEncoder.copyBufferToTexture.bind(rawEncoder),
        copyTextureToBuffer: rawEncoder.copyTextureToBuffer.bind(rawEncoder),
        copyTextureToTexture: rawEncoder.copyTextureToTexture.bind(rawEncoder),
        clearBuffer: rawEncoder.clearBuffer.bind(rawEncoder),
        resolveQuerySet: rawEncoder.resolveQuerySet.bind(rawEncoder),
        finish: rawEncoder.finish.bind(rawEncoder),
        pushDebugGroup: rawEncoder.pushDebugGroup.bind(rawEncoder),
        popDebugGroup: rawEncoder.popDebugGroup.bind(rawEncoder),
        insertDebugMarker: rawEncoder.insertDebugMarker.bind(rawEncoder),
      };
    };

    // Frame 1 (depthReadOnly: true): host + all 7 overlays share ONE GPURenderPassEncoder.
    const f1Counter = { count: 0 };
    const f1Raw = makeEncoder(f1Counter);
    // Clear scene color & depth outside the counted host+overlay chain.
    const f1Clear = device.createCommandEncoder();
    f1Clear.beginRenderPass(targets.clear).end();
    device.queue.submit([f1Clear.finish()]);

    const f1Enc = coalescer.begin(f1Raw, colorView, depthView);
    const f1BaseCtx: HifiFrameContext = {
      device,
      encoder: f1Enc,
      colorView,
      depthView,
      frameUniforms: frameBuf,
      ring,
      origin: { absS: 100, u: 0, h: 25 },
      quality: 'high',
      width: 128,
      height: 72,
      timeS: 10,
      view,
      frameSeq: 1,
    };
    clouds.preparePreComposite(f1BaseCtx);
    coalescer.setEligible(true);
    const roHost = f1Enc.beginRenderPass({
      label: 'host-ro-depth',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: depthView, depthReadOnly: true },
    });
    roHost.setPipeline(hostRoPipe);
    roHost.draw(3);
    roHost.end();

    const roShared = coalescer.currentSharedPass() as SharedColorPass;
    expect(roShared).toBeDefined();
    expect(roShared.hasDepth).toBe(true);
    expect(roShared.hasReadOnlyDepth).toBe(true);

    for (const p of passes) {
      const passCtx: HifiFrameContext = {
        ...f1BaseCtx,
        sharedColorPass: coalescer.currentSharedPass(),
      };
      p.encode(passCtx);
    }
    coalescer.flush();
    coalescer.setEligible(false);
    device.queue.submit([f1Raw.finish()]);

    expect(f1Counter.count).toBe(1);
    expect(microLife.lastCoalesced).toBe(true);
    expect(microLife.lastInstanceCount).toBeGreaterThan(0);
    expect(ecology.lastCoalesced).toBe(true);
    expect(ecology.lastInstanceCount).toBeGreaterThan(0);
    expect(cairns.lastCoalesced).toBe(true);
    expect(cairns.lastInstanceCount).toBe(1);
    expect(transit.lastCoalesced).toBe(true);
    expect(transit.lastActive).toBe(true);
    expect(weather.lastCoalesced).toBe(true);
    expect(weather.lastDrawn).toBe(true);
    expect(surveyLens.stats.lastCoalesced).toBe(true);
    expect(surveyLens.stats.lastDrawn).toBe(true);

    // Frame 2 (writable depth): test each overlay individually against a fresh writable-depth host.
    let seq = 2;
    for (const p of passes) {
      const wCounter = { count: 0 };
      const wRaw = makeEncoder(wCounter);
      const wEnc = coalescer.begin(wRaw, colorView, depthView);
      const wBaseCtx: HifiFrameContext = {
        ...f1BaseCtx,
        encoder: wEnc,
        timeS: 10 + seq * 0.016,
        frameSeq: seq++,
      };
      if (p === clouds) clouds.preparePreComposite(wBaseCtx);
      coalescer.setEligible(true);
      const rwHost = wEnc.beginRenderPass({
        label: 'host-writable-depth',
        colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: depthView,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
          depthReadOnly: false,
        },
      });
      rwHost.setPipeline(hostWritablePipe);
      rwHost.draw(3);
      rwHost.end();

      const rwShared = coalescer.currentSharedPass();
      expect(rwShared?.hasDepth).toBe(true);
      expect(rwShared?.hasReadOnlyDepth).toBe(false);

      const wCtx: HifiFrameContext = { ...wBaseCtx, sharedColorPass: rwShared };
      p.encode(wCtx);
      coalescer.flush();
      coalescer.setEligible(false);
      device.queue.submit([wRaw.finish()]);
      expect(wCounter.count).toBe(2);
    }
    expect(microLife.lastCoalesced).toBe(false);
    expect(ecology.lastCoalesced).toBe(false);
    expect(cairns.lastCoalesced).toBe(false);
    expect(transit.lastCoalesced).toBe(false);
    expect(weather.lastCoalesced).toBe(false);
    expect(surveyLens.stats.lastCoalesced).toBe(false);

    await device.queue.onSubmittedWorkDone();
    expect(await device.popErrorScope()).toBeNull();
  });

  it('coalesces post-atmosphere overlays behind AtmospherePass inside full Renderer with 0 errors', async (t) => {
    if (!navigator.gpu) return t.skip();

    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 25, yaw: 0, pitch: 0.05, fovRad: 1.1, timeS: 10 }, true);

    const atmo = createAtmospherePass() as AtmospherePass;
    const clouds = new CloudsPass({ noise: { shapeSize: 4, detailSize: 4, weatherSize: 8 } });
    const microLife = new MicroLifePass();
    const ecology = new EcologyPass();
    const cairns = new SignalCairnsPass();
    const transit = new TransitRidePass();
    const weather = new WeatherPass();
    const surveyLens = new SurveyLensPass();

    expect(atmo.order).toBe(PASS_ORDER.atmosphere);

    const flags = new Set([
      atmosphereFlag,
      cloudsFlag,
      microLifeFlag,
      ecologyFlag,
      signalCairnsFlag,
      transitRideFlag,
      weatherFlag,
      surveyLensFlag,
    ]);
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags,
      passes: [
        { id: 'atmosphere', module: { default: () => atmo as RenderPass, flag: atmosphereFlag } },
        { id: 'clouds', module: { default: () => clouds as RenderPass, flag: cloudsFlag } },
        {
          id: 'micro-life',
          module: { default: () => microLife as RenderPass, flag: microLifeFlag },
        },
        { id: 'ecology', module: { default: () => ecology as RenderPass, flag: ecologyFlag } },
        {
          id: 'signal-cairns',
          module: { default: () => cairns as RenderPass, flag: signalCairnsFlag },
        },
        {
          id: 'transit-ride',
          module: { default: () => transit as RenderPass, flag: transitRideFlag },
        },
        { id: 'weather', module: { default: () => weather as RenderPass, flag: weatherFlag } },
        {
          id: 'survey-lens',
          module: { default: () => surveyLens as RenderPass, flag: surveyLensFlag },
        },
      ],
      quality: 'high',
    });
    cleanups.push(() => r.destroy());

    r.setRing(ring);
    await r.start();
    await waitFor(() => r.stats.passes.length === 8);

    activateOverlays({ microLife, ecology, cairns, transit, weather, surveyLens });
    const shot = await captureFrame(r);
    expect(shot.rgba.byteLength).toBe(160 * 90 * 4);
    expect(r.stats.passes).toHaveLength(8);
    expect(microLife.lastCoalesced).toBe(true);
    expect(ecology.lastCoalesced).toBe(true);
    expect(cairns.lastCoalesced).toBe(true);
    expect(transit.lastCoalesced).toBe(true);
    expect(weather.lastCoalesced).toBe(true);
    expect(surveyLens.stats.lastCoalesced).toBe(true);
  });
});
