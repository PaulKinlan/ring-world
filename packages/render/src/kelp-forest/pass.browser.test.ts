import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { createKelpForestPass, flag, KELP_FOREST_PASS_ORDER } from './pass.ts';

function rgbTotals(rgba: Uint8Array): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const cr = rgba[i] ?? 0;
    const cg = rgba[i + 1] ?? 0;
    const cb = rgba[i + 2] ?? 0;
    r += cr;
    g += cg;
    b += cb;
    if (cr + cg + cb > 10) lit++;
  }
  return { r, g, b, total: r + g + b, lit };
}

function diffRgbPixels(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) {
      changed++;
    }
  }
  return changed;
}

function depthOccluderPass(depthClearValue: number): RenderPass {
  return {
    name: 'test-kelp-depth-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('KelpForestPass (WebGPU, ?flags=kelp-forest)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders swaying amber-olive giant kelp fronds & canopy on Metal 3, freezes under reducedMotion, excludes O’Neill Option B windows, and honors reversed-Z occlusion with 0 GPU errors', async () => {
    const all = [{ id: 'kelp-forest', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'kelp-forest')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'kelp-forest')).toBe(true);
    expect(KELP_FOREST_PASS_ORDER).toBe(PASS_ORDER.water + 2);

    const ring = { ...debugRing(), seed: 282901n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const wreckedRing = { ...ring, condition: 'wrecked' as const };
    const dryRing = { ...ring, oceanFraction: 0 };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 16,
        yaw: 0,
        pitch: -0.28,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    const pass = createKelpForestPass({
      heightSampler: () => -6.5,
      packOptions: { spawnChance: 0.9 },
    });

    const r = new Renderer({
      size: { width: 192, height: 108 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'kelp-forest', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(vacuumRing);
    await r.start();

    const device = r.device;
    expect(device).not.toBeNull();
    device?.pushErrorScope('validation');

    // 1. Vacuum, wrecked, dry-world, high-altitude, dry land & deep ocean fast-skip with 0 draws & 0 RGB.
    const vacFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('vacuum');
    expect(rgbTotals(vacFrame.rgba).total).toBe(0);

    r.setRing(wreckedRing);
    const wreckedFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('wrecked');
    expect(rgbTotals(wreckedFrame.rgba).total).toBe(0);

    r.setRing(dryRing);
    const dryFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('dry-world');
    expect(rgbTotals(dryFrame.rgba).total).toBe(0);

    r.setRing(ring);
    view.set({ h: 340 }, true);
    const hiAltFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('high-altitude');
    expect(rgbTotals(hiAltFrame.rgba).total).toBe(0);

    view.set({ h: 16 }, true);
    pass.setHeightSampler(() => 6.0);
    const landFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('no-kelp');
    expect(rgbTotals(landFrame.rgba).total).toBe(0);

    pass.setHeightSampler(() => -24.0);
    const abyssFrame = await captureFrame(r);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('no-kelp');
    expect(rgbTotals(abyssFrame.rgba).total).toBe(0);

    // 2. Coastal rocky shelf (-6.5 m) renders rich amber-olive kelp fronds & canopy (G > B and R > B).
    pass.setHeightSampler(() => -6.5);
    pass.setDebugOverride({ sunVisible: 1.0, skyLight: 0.9 });
    const kelpA = await captureFrame(r);
    const kelpTotals = rgbTotals(kelpA.rgba);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(20);
    expect(pass.stats.cacheHit).toBe(false);
    expect(kelpTotals.lit).toBeGreaterThan(150);
    expect(kelpTotals.g).toBeGreaterThan(kelpTotals.b);
    expect(kelpTotals.r).toBeGreaterThan(kelpTotals.b);
    if (device?.features.has('shader-f16')) {
      expect(pass.stats.usedF16).toBe(true);
      expect(pass.usingF16).toBe(true);
      expect(pass.lastUsedF16).toBe(true);
    }

    // 3. Warm-frame 0-probe cache hit + live underwater sway across +2.2 s vs exact 0-px reducedMotion freeze across +60 s.
    view.set({ timeS: 12.2 }, true);
    const kelpB = await captureFrame(r);
    expect(pass.stats.cacheHit).toBe(true);
    expect(pass.stats.probesThisFrame).toBe(0);
    expect(diffRgbPixels(kelpA.rgba, kelpB.rgba)).toBeGreaterThan(0);

    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const frozenA = await captureFrame(r);
    view.set({ timeS: 70.0 }, true);
    const frozenB = await captureFrame(r);
    expect(rgbTotals(frozenA.rgba).lit).toBeGreaterThan(150);
    expect(diffRgbPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 4. O'Neill Option B cylinder (ends === 'caps', bands === 3): strictly 0 kelp inside Window Strip 1
    //    vs active kelp forest along coastal Land Strip 0!
    const oneillOptionB: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    };
    r.setRing(oneillOptionB);
    // Standing at exact center of Window Strip 1 (s = 5120 m, strip spans 3413..6827 m),
    // our ±7 * 32 m = ±224 m grid lies 100% inside Window Strip 1 -> exact 0 kelp!
    view.set(
      {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (1.5 / 6),
        u: 0,
        h: 16,
        yaw: Math.PI * 0.5,
        pitch: -0.28,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );
    const windowOnlyFrame = await captureFrame(r);
    expect(pass.stats.visibleCount).toBe(0);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.lastSkipReason).toBe('no-kelp');
    expect(rgbTotals(windowOnlyFrame.rgba).total).toBe(0);

    // Move to center of Land Strip 0 (s = 1706 m): renders kelp forest cleanly!
    view.set(
      {
        ts0: 0,
        s: oneillOptionB.circumferenceM * (0.5 / 6),
        u: 0,
        h: 16,
        yaw: Math.PI * 0.5,
        pitch: -0.28,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );
    const landStripFrame = await captureFrame(r);
    expect(pass.stats.visibleCount).toBeGreaterThan(20);
    expect(pass.stats.drawCalls).toBe(1);
    expect(rgbTotals(landStripFrame.rgba).total).toBeGreaterThan(0);

    // 4b. Defaulted O'Neill Option B (`ends === 'caps', bands === undefined, generator === 'oneill-banded-v1'`)
    //     normalizes to 3 pairs and excludes Window Strip 1 with exact 0 kelp & 0 RGB!
    const oneillDefaulted: RingSpec = {
      ...oneillOptionB,
      bands: undefined,
      generator: 'oneill-banded-v1',
    };
    r.setRing(oneillDefaulted);
    view.set({ ts0: 0, s: oneillOptionB.circumferenceM * (1.5 / 6) }, true);
    const defWinFrame = await captureFrame(r);
    expect(pass.stats.visibleCount).toBe(0);
    expect(pass.stats.drawCalls).toBe(0);
    expect(rgbTotals(defWinFrame.rgba).total).toBe(0);

    const validationErr = await device?.popErrorScope();
    expect(validationErr).toBeNull();

    // 5. Reversed-Z near occluder (depth = 0.5) blocks kelp forest with exact 0-px leak.
    const occPass = createKelpForestPass({
      heightSampler: () => -6.5,
      packOptions: { spawnChance: 0.9 },
    });
    occPass.setDebugOverride({ sunVisible: 1.0, skyLight: 0.9 });
    view.set({ ts0: 0, s: 0, u: 0, h: 16, yaw: 0, pitch: -0.28, fovRad: 1.15, timeS: 10 }, true);
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-kelp-depth-occluder', module: { default: () => depthOccluderPass(0.5) } },
        { id: 'kelp-forest', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.stats.drawCalls).toBe(1);
    expect(rgbTotals(occFrame.rgba).total).toBe(0);
  });

  it('meets GPU timestamp budget at 1080p high on hardware GPUs (with SwiftShader CI guard)', async () => {
    const ring = { ...debugRing(), seed: 282901n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 16,
        yaw: 0,
        pitch: -0.28,
        fovRad: 1.15,
        timeS: 10.0,
      },
      true,
    );

    let isSoftware = false;
    let timestampsSupported = false;
    const probePass = createKelpForestPass({ heightSampler: () => -6.5 });
    const probe = new Renderer({
      size: { width: 64, height: 36 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'kelp-forest', module: { default: () => probePass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(probe);
    probe.setRing(ring);
    await probe.start();

    const benchPass = createKelpForestPass({
      heightSampler: () => -6.5,
      packOptions: { spawnChance: 0.9 },
    });
    benchPass.setDebugOverride({ sunVisible: 1.0, skyLight: 0.9 });
    const rBench = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'kelp-forest', module: { default: () => benchPass, flag } }],
      quality: 'high',
    });
    renderers.push(rBench);
    rBench.setRing(ring);
    await rBench.start();

    const hist = obs.hist('gpu.kelp-forest');
    hist.reset();
    const totalFrames = isSoftware ? 6 : 24;
    for (let i = 0; i < totalFrames; i++) {
      rBench.frame(1000 + i * 16.67);
      await rBench.device?.queue.onSubmittedWorkDone();
    }
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(benchPass.stats.drawCalls).toBe(1);
    expect(benchPass.stats.visibleCount).toBeGreaterThan(0);
    expect(benchPass.stats.cacheHit).toBe(true);
    expect(benchPass.stats.probesThisFrame).toBe(0);
    if (timestampsSupported && hist.count > 0) {
      const p50 = hist.percentile(0.5);
      const p95 = hist.percentile(0.95);
      // Real budget: <= 0.15 ms standalone 1080p (< 0.05 ms coalesced) on hardware GPU; Rule-9 10x CI cap = 1.50 ms HW / 25.0 ms SwiftShader.
      console.info(
        `gpu.kelp-forest ${isSoftware ? '320x180' : '1080p'} high (f16=${benchPass.stats.usedF16}, sw=${isSoftware}, clusters=${benchPass.stats.visibleCount}, calls=${benchPass.stats.drawCalls}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
      );
      assertHardwareGpuTimestampBudget({
        label: 'gpu.kelp-forest',
        p50Ms: p50,
        p95Ms: p95,
        hardwareCapMs: 1.5,
        software: isSoftware,
        sampleCount: hist.count,
      });
    }

    benchPass.destroy();
    expect(benchPass.usingF16).toBe(false);
    expect(benchPass.lastUsedF16).toBe(false);
  });
});
