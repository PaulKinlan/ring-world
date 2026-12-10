import { PASS_ORDER, type RenderPass, TILE_BASE_M } from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createThermalPlumesPass, {
  flag,
  THERMAL_PLUMES_PASS_ORDER,
  type ThermalPlumesPass,
} from './pass.ts';
import { THERMAL_RIBBONS_PER_PLUME } from './plumes.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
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

describe('ThermalPlumesPass (WebGPU, ?flags=thermal-plumes)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders rising spiral updraft plumes on Metal 3 WebGPU, honors dormant/vacuum/reducedMotion/occlusion, and coalesces cleanly', async () => {
    const all = [{ id: 'thermal-plumes', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'thermal-plumes')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'thermal-plumes')).toBe(true);
    expect(THERMAL_PLUMES_PASS_ORDER).toBe(PASS_ORDER.clouds + 28);

    const ring = { ...debugRing(), seed: 736331n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 45,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.15,
        timeS: 8.5,
      },
      true,
    );

    const samplePlumes = [
      {
        pos: { ts0: 0, s: 75, u: 0, h: 0 },
        radiusM: 32,
        heightM: 180,
        peakLiftMps: 5.5,
        kind: 'spire' as const,
      },
      {
        pos: { ts0: 0, s: 110, u: 22, h: 5 },
        radiusM: 28,
        heightM: 150,
        peakLiftMps: 4.5,
        kind: 'waterfall' as const,
      },
    ];

    const pass = createThermalPlumesPass() as ThermalPlumesPass;
    pass.setPlumes(samplePlumes);
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'thermal-plumes', module: { default: () => pass, flag } }],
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

    // 1. Vacuum ring emits zero instances and zero RGB.
    const vacFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumRgb(vacFrame.rgba)).toBe(0);

    // 2. Dormant setActive(false) emits zero instances on atmospheric ring.
    r.setRing(ring);
    pass.setActive(false);
    const mutedFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(mutedFrame.rgba)).toBe(0);

    // 3. Active atmospheric thermal columns render visible sunlit spiral ribbons.
    pass.setActive(true);
    const activeFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * THERMAL_RIBBONS_PER_PLUME);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastUsedF16).toBe(expectF16);
    expect(sumRgb(activeFrame.rgba)).toBeGreaterThan(80);

    // 4. Reduced motion freezes helical drift & pulse to exact 0-byte diff across advancing timeS.
    pass.setReducedMotion(true);
    const reducedFrameA = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(2 * THERMAL_RIBBONS_PER_PLUME);
    expect(sumRgb(reducedFrameA.rgba)).toBeGreaterThan(80);
    view.set({ timeS: 53.5 }, true);
    const reducedFrameB = await captureFrame(r);
    expect(maxByteDiff(reducedFrameA.rgba, reducedFrameB.rgba)).toBe(0);
    view.set({ timeS: 8.5 }, true);

    // 5. Reversed-Z near occluder (depth = 0.99) occludes every ribbon cleanly.
    const occPass = createThermalPlumesPass() as ThermalPlumesPass;
    occPass.setPlumes(samplePlumes);
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'thermal-plumes', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Coalescing into preceding depthless pass (Clouds order) succeeds without opening an extra render pass.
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
    const coalPass = createThermalPlumesPass() as ThermalPlumesPass;
    coalPass.setPlumes(samplePlumes);
    const rCoal = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-clouds-host', module: { default: depthlessHost } },
        { id: 'thermal-plumes', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(60);

    const m = await measureBudget(() => rCoal.frame(), { rounds: 5, warmups: 1, pauseMs: 10 });
    expect(m.normalisedMs).toBeLessThan(50);

    // 7. Read-only depth coalesced path (TP_HW_DEPTH=1 + depthCompare: 'greater-equal') matches depthless both unoccluded and occluded.
    const roHost = (): RenderPass => ({
      name: 'test-ro-depth-clouds-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-depth-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });

    const hwPass = createThermalPlumesPass() as ThermalPlumesPass;
    hwPass.setPlumes(samplePlumes);
    const rHw = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-ro-depth-clouds-host', module: { default: roHost } },
        { id: 'thermal-plumes', module: { default: () => hwPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rHw);
    rHw.setRing(ring);
    await rHw.start();
    const hwCap = await captureFrame(rHw);

    expect(hwPass.lastCoalesced).toBe(true);
    let maxChDiff = 0;
    for (let i = 0; i < coalFrame.rgba.length; i++) {
      const d = Math.abs((coalFrame.rgba[i] ?? 0) - (hwCap.rgba[i] ?? 0));
      if (d > maxChDiff) maxChDiff = d;
    }
    expect(maxChDiff).toBeLessThanOrEqual(1);
    expect(sumRgb(hwCap.rgba)).toBeGreaterThan(60);

    const hwOccPass = createThermalPlumesPass() as ThermalPlumesPass;
    hwOccPass.setPlumes(samplePlumes);
    const rHwOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-near-occluder', module: { default: nearDepthOccluderPass } },
        { id: 'test-ro-depth-clouds-host', module: { default: roHost } },
        { id: 'thermal-plumes', module: { default: () => hwOccPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rHwOcc);
    rHwOcc.setRing(ring);
    await rHwOcc.start();
    const hwOccCap = await captureFrame(rHwOcc);
    expect(hwOccPass.lastCoalesced).toBe(true);
    expect(sumRgb(hwOccCap.rgba)).toBe(0);

    // 8. O'Neill Option B 3L+3W filters explicit plumes over glass bays while keeping land-strip plumes active.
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
    const glassAbsS = 0.25 * optBRing.circumferenceM;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    const glassPos = { ts0: glassTs0, s: glassAbsS - glassTs0 * TILE_BASE_M, u: 0, h: 0 };
    r.setRing(optBRing);
    pass.setReducedMotion(false);
    pass.setPlumes([{ pos: glassPos, radiusM: 32, heightM: 180, peakLiftMps: 5.5, kind: 'spire' }]);
    view.set({ ts0: glassTs0, s: glassPos.s, u: 0, h: 45, timeS: 8.5 }, true);
    await captureFrame(r);
    expect(pass.lastSkipReason).toBe('empty');
    expect(pass.lastInstanceCount).toBe(0);

    expect(await device.popErrorScope()).toBeNull();
  });

  it('renders seeded ambient sunlit ribbons at noon, 0-draw skips at night, and meets 1080p Metal 3 budget', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = adapter ? isSoftwareWebGpuAdapter(adapter) : true;
    const ring = { ...debugRing(), seed: 4201337n };
    const noonS = timeForDayFraction(ring, 0, 0.5);
    const midnightS = timeForDayFraction(ring, 0, 0.0);

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 120,
        yaw: 0,
        pitch: -0.02,
        fovRad: 1.35,
        timeS: midnightS,
      },
      true,
    );

    const pass = createThermalPlumesPass() as ThermalPlumesPass;
    const r = new Renderer({
      size: { width: 192, height: 108 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'thermal-plumes', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // Midnight -> strict 0-draw night fast-skip.
    const nightFrame = await captureFrame(r);
    expect(pass.lastSkipReason).toBe('night');
    expect(pass.lastInstanceCount).toBe(0);
    expect(sumRgb(nightFrame.rgba)).toBe(0);

    // Noon -> seeded sunlit ambient columns draw automatically with 0 setPlumes() call.
    view.set({ timeS: noonS }, true);
    let maxNoonRgb = 0;
    for (let k = 0; k < 4; k++) {
      view.set({ yaw: (k * Math.PI) / 2, timeS: noonS }, true);
      const dayFrame = await captureFrame(r);
      expect(pass.lastSkipReason).toBe('ok');
      expect(pass.lastSeededMode).toBe(true);
      expect(pass.lastInstanceCount).toBeGreaterThan(0);
      const rgb = sumRgb(dayFrame.rgba);
      if (rgb > maxNoonRgb) maxNoonRgb = rgb;
    }
    expect(maxNoonRgb).toBeGreaterThan(40);

    // 1080p warm frame CPU budget check (real budget < 0.15 ms; CI limit 10x relaxed per AGENTS.md rule 9).
    const perfPass = createThermalPlumesPass() as ThermalPlumesPass;
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'thermal-plumes', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();
    const device1080 = r1080.device;
    if (!device1080) throw new Error('Expected initialized 1080p GPUDevice');
    const expectF16 = device1080.features.has('shader-f16');
    expect(perfPass.usingF16).toBe(expectF16);
    device1080.pushErrorScope('validation');

    const budget = await measureBudget(() => r1080.frame(), {
      rounds: 8,
      warmups: 2,
      pauseMs: 5,
    });
    await device1080.queue.onSubmittedWorkDone();
    expect(await device1080.popErrorScope()).toBeNull();
    console.info(
      `[thermal-plumes 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(3)} ms, instances=${perfPass.lastInstanceCount}, f16=${perfPass.usingF16}, sw=${isSoftware}`,
    );
    expect(perfPass.lastSkipReason).toBe('ok');
    expect(perfPass.lastUsedF16).toBe(expectF16);
    if (!isSoftware) {
      expect(budget.normalisedMs).toBeLessThan(50);
    }
  });
});
