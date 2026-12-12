import { PASS_ORDER, type RenderPass, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createEcologyPass, { ECOLOGY_PASS_ORDER, type EcologyPass, flag } from './pass.ts';
import { ECOLOGY_HERO_COUNT } from './types.ts';
import { mountEcologyWorkbench } from './workbench.ts';

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('EcologyPass (WebGPU, ?flags=ecology)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=ecology at order between clouds and resolve', () => {
    const all = [{ id: 'ecology', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'ecology');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(ECOLOGY_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(ECOLOGY_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'ecology')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'ecology')).toBe(true);
  });

  it('renders world-anchored pollen & moisture spores on WebGPU, skips dormant/vacuum, honors reducedMotion & reversed-Z occlusion, and coalesces cleanly', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = adapter ? isSoftwareWebGpuAdapter(adapter) : true;
    const ring = { ...debugRing(), seed: 424242n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 120,
        u: 40,
        h: 4,
        yaw: 0.25,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 14.2,
      },
      true,
    );

    const pass = createEcologyPass() as EcologyPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'ecology', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();
    const device = r.device;
    if (!device) throw new Error('Expected initialized GPUDevice');
    const expectF16 = device.features.has('shader-f16');
    expect(pass.usingF16).toBe(expectF16);
    device.pushErrorScope('validation');

    // 1. Vacuum ring skip emits zero instances and zero pixels.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Dormant setActive(false) emits zero work even on atmospheric rings.
    r.setRing(ring);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 3. Active atmospheric spring bloom + simulation telemetry renders cleanly.
    pass.setActive(true);
    pass.setEcologyState({
      totalProducer: 0.92,
      totalConsumer: 0.72,
      damage: 0.05,
      growthScale: 1.4,
      wetnessScale: 1.2,
      seasonPhaseDeg: 75,
    });
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(ECOLOGY_HERO_COUNT);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastUsedF16).toBe(expectF16);
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(100);

    // 4. Reduced motion freezes to exact 0-byte pixel diff across +40 s while staying visible.
    pass.setReducedMotion(true);
    const reducedFrameA = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(ECOLOGY_HERO_COUNT);
    expect(sumRgb(reducedFrameA.rgba)).toBeGreaterThan(100);
    view.set({ timeS: 54.2 }, true);
    const reducedFrameB = await captureFrame(r);
    expect(maxByteDiff(reducedFrameA.rgba, reducedFrameB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 14.2 }, true);

    // 4b. O'Neill Option B 3L+3W glass bay fast-skips with 0 GPU draws while land strip draws cleanly.
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optBRing = {
      ...ring,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    r.setRing(optBRing);
    const glassAbsS = 0.25 * optBRing.circumferenceM;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    view.set({ ts0: glassTs0, s: glassAbsS - glassTs0 * TILE_BASE_M, u: 0, h: 4 }, true);
    const glassFrame = await captureFrame(r);
    expect(pass.lastSkipReason).toBe('oneill-window');
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(glassFrame.rgba)).toBe(0);

    const landAbsS = 0.083 * optBRing.circumferenceM;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    view.set({ ts0: landTs0, s: landAbsS - landTs0 * TILE_BASE_M, u: 0, h: 4 }, true);
    await captureFrame(r);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastInstanceCount).toBe(ECOLOGY_HERO_COUNT);
    expect(pass.lastUsedF16).toBe(expectF16);

    view.set({ ts0: 0, s: 120, u: 40, h: 4, timeS: 14.2 }, true);
    expect(await device.popErrorScope()).toBeNull();

    // 5. Reversed-Z near occluder (depth = 0.99) occludes every particle cleanly.
    const occPass = createEcologyPass() as EcologyPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'ecology', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Coalescing into preceding depthless pass (Clouds order) succeeds without extra pass open.
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-clouds-host',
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
    const coalPass = createEcologyPass() as EcologyPass;
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'ecology', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(80);

    // 7. Rule-9 frame budget verification via measureBudget (real budget <= 0.35 ms, 10x CI cap 3.5 ms CPU/dispatch).
    const m = await measureBudget(() => rCoal.frame());
    console.info(
      `[render-ecology] frame CPU+submit: best=${m.ms.toFixed(3)} ms (${m.normalisedMs.toFixed(3)} ms norm, factor ${m.runnerFactor.toFixed(2)}, f16=${coalPass.usingF16}, sw=${isSoftware}, 10x CI cap 50 ms)`,
    );
    if (!isSoftware) {
      expect(m.normalisedMs).toBeLessThan(50);
    }
  });

  it('mounts ecology workbench with preloaded synthetic terrain tiles and active meadow motes (#5104)', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    document.body.appendChild(canvas);
    const handle = await mountEcologyWorkbench({
      canvas,
      autoPlay: false,
      quality: 'low',
    });
    try {
      expect(handle.fatal).toBe('');
      expect(handle.ready).toBe(true);
      expect(handle.terrainPass.stats.residentTiles).toBeGreaterThan(0);

      handle.stepFrames(2);
      expect(handle.terrainPass.stats.drawnTiles).toBeGreaterThan(0);
      expect(handle.pass.lastActive).toBe(true);
      expect(handle.pass.lastSkipReason).toBe('ok');
      expect(handle.pass.lastInstanceCount).toBeGreaterThan(0);

      // Switching to alpine-dormant preserves its 165 m fade-out override; switching back to
      // live-baseline keeps meadow altitude active over the synthetic hills.
      handle.controller.applyPreset('alpine-dormant');
      handle.stepFrames(1);
      expect(handle.pass.lastActive).toBe(false);
      expect(handle.pass.lastSkipReason).toBe('altitude');

      handle.controller.applyPreset('live-baseline');
      handle.stepFrames(1);
      expect(handle.pass.lastActive).toBe(true);
      expect(handle.pass.lastSkipReason).toBe('ok');
    } finally {
      handle.destroy();
      canvas.remove();
    }
  });
});
