import { PASS_ORDER, type RenderPass, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createMeteorShowerPass, {
  flag,
  METEOR_SHOWER_PASS_ORDER,
  type MeteorShowerPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function diffBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  let diff = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) diff++;
  }
  return diff;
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

describe('MeteorShowerPass (WebGPU, ?flags=meteor-shower)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders meteoroid plasma streaks on Metal 3, skips bright-noon/vacuum/dormant, honors reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = [{ id: 'meteor-shower', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'meteor-shower')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'meteor-shower')).toBe(true);
    expect(METEOR_SHOWER_PASS_ORDER).toBe(PASS_ORDER.clouds + 40);

    const ring = { ...debugRing(), seed: 736999n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.22,
        fovRad: 1.15,
        timeS: 10.4,
      },
      true,
    );

    const sampleNodes = [
      {
        pos: { ts0: 0, s: 14_000, u: -600, h: 4_800 },
        dirS: 0.86,
        dirU: 0.34,
        dirH: -0.38,
        lengthM: 12_000,
        widthM: 120,
        dropM: 520,
        intensity: 1.5,
        palette: 'bolide' as const,
        phaseSeed: 0.4,
      },
      {
        pos: { ts0: 0, s: 11_000, u: 900, h: 3_600 },
        dirS: 0.82,
        dirU: -0.44,
        dirH: -0.36,
        lengthM: 10_000,
        widthM: 110,
        dropM: 420,
        intensity: 1.4,
        palette: 'emerald' as const,
        phaseSeed: 1.5,
      },
    ];

    const pass = createMeteorShowerPass() as MeteorShowerPass;
    pass.setNodes(sampleNodes);
    pass.setActive(false);

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'meteor-shower', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    const device = r.device;
    if (!device) throw new Error('expected WebGPU device');
    device.pushErrorScope('validation');

    // 1. Dormant emits zero draws & zero pixels.
    const dormantFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(dormantFrame.rgba)).toBe(0);

    // 2. Bright noon emits zero draws & zero pixels.
    pass.setActive(true);
    pass.setDaylight(0.95);
    const noonFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('bright-noon');
    expect(sumRgb(noonFrame.rgba)).toBe(0);

    // 3. Dusk/umbra sky draws glowing meteoroid streaks.
    pass.setDaylight(0.05);
    const duskFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(duskFrame.rgba)).toBeGreaterThan(200);

    // 4. Reduced motion freezes shimmer/glide/wake-sparkle byte-for-byte across +60 s while keeping streaks visible.
    pass.setReducedMotion(true);
    const calmFrameA = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2);
    expect(sumRgb(calmFrameA.rgba)).toBeGreaterThan(200);
    view.set({ timeS: 70.4 }, true);
    const calmFrameB = await captureFrame(r);
    expect(diffBytes(calmFrameA.rgba, calmFrameB.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    view.set({ timeS: 10.4 }, true);
    pass.setReducedMotion(false);

    // 5. Vacuum ring skips cleanly with zero GPU work.
    r.setRing({ ...ring, atmosphere: { ...ring.atmosphere, density: 0 } });
    const vacuumFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacuumFrame.rgba)).toBe(0);
    r.setRing(ring);

    // 5b. O'Neill Option B sky-window awareness: Window Strip visible, Land Strip blocked (`oneill-hull`).
    const optBCircM = 192_000;
    const optBRing = { ...ring, circumferenceM: optBCircM, ends: 'caps' as const, bands: 6 };
    const winAbsS = Math.round(optBCircM * 0.25);
    const winTs0 = Math.floor(winAbsS / TILE_BASE_M);
    const winS = winAbsS - winTs0 * TILE_BASE_M;
    const landAbsS = Math.round(optBCircM * 0.08);
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    r.setRing(optBRing);
    view.set({ ts0: winTs0, s: winS - 12_000, u: 0, h: 40, yaw: 0, pitch: 0.22 }, true);
    pass.setNodes([
      {
        pos: { ts0: winTs0, s: winS, u: 0, h: 4_200 },
        dirS: 0.86,
        dirU: 0.34,
        dirH: -0.38,
        lengthM: 12_000,
        widthM: 120,
        dropM: 480,
        intensity: 1.5,
        palette: 'bolide' as const,
        phaseSeed: 0.4,
      },
    ]);
    const optBWinFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(sumRgb(optBWinFrame.rgba)).toBeGreaterThan(100);

    pass.setNodes([
      {
        pos: { ts0: landTs0, s: landS, u: 0, h: 4_200 },
        dirS: 0.86,
        dirU: 0.34,
        dirH: -0.38,
        lengthM: 12_000,
        widthM: 120,
        dropM: 480,
        intensity: 1.5,
        palette: 'bolide' as const,
        phaseSeed: 0.4,
      },
    ]);
    const optBLandFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('oneill-hull');
    expect(sumRgb(optBLandFrame.rgba)).toBe(0);

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();

    r.setRing(ring);
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.22, timeS: 10.4 }, true);
    pass.setNodes(sampleNodes);

    // 6. Reversed-Z near depth occluder masks meteors cleanly.
    const occPass = createMeteorShowerPass() as MeteorShowerPass;
    occPass.setNodes(sampleNodes);
    const occluded = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'meteor-shower', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occluded);
    occluded.setRing(ring);
    await occluded.start();

    const occFrame = await captureFrame(occluded);
    expect(occPass.lastInstanceCount).toBe(2);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 7. Coalescing into preceding depthless pass (Clouds order) + real GPU budget check.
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
    const coalPass = createMeteorShowerPass() as MeteorShowerPass;
    coalPass.setNodes(sampleNodes);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: () => depthlessHost() } },
        { id: 'meteor-shower', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();

    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(100);

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    // 8. 1080p high warm encode budget check (isSoftwareWebGpuAdapter-guarded).
    const benchPass = createMeteorShowerPass() as MeteorShowerPass;
    benchPass.setDaylight(0.05);
    benchPass.setNodes(sampleNodes);
    const rBench = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'meteor-shower', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    const m = await measureBudget(() => rBench.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    console.log(
      `[meteor-shower 1080p] ms=${m.ms.toFixed(4)} normalised=${m.normalisedMs.toFixed(4)} factor=${m.runnerFactor.toFixed(2)} f16=${benchPass.usingF16} sw=${isSoftware}`,
    );
    expect(m.normalisedMs).toBeLessThan(isSoftware ? 250 : 50);

    pass.destroy();
    pass.destroy();
    occPass.destroy();
    coalPass.destroy();
    benchPass.destroy();
  });
});
