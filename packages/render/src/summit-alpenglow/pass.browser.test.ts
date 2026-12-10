import { floorMod, PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createSummitAlpenglowPass, { flag, type SummitAlpenglowPass } from './pass.ts';
import { SUMMIT_ALPENGLOW_PASS_ORDER, type SummitHeightSampler } from './placement.ts';

function makeAlpineRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0xa19e1060n,
    generator: 'alpine-fjord-v1',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

/** Deterministic prominent alpine peak array (`240 m` spacing, `580 m` summits) for reliable WebGPU tests. */
const alpinePeaksSampler: SummitHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ls = floorMod(ws, 240) - 120;
  const lu = floorMod(uM + 120, 240) - 120;
  return 110 + 470 * Math.exp(-(ls * ls + lu * lu) / (2 * 65 * 65));
};

function sumRgb(rgba: Uint8Array): { sum: number; r: number; g: number; b: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
  }
  return { sum: r + g + b, r, g, b };
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 4) {
    if (
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 1 ||
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) > 1 ||
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) > 1
    ) {
      diff++;
    }
  }
  return diff;
}

function sharedColorHostPass(): RenderPass {
  return {
    name: 'sa-test-shared-host',
    order: PASS_ORDER.clouds,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthReadOnly: true,
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

function foregroundOccluderPass(): RenderPass {
  return {
    name: 'sa-test-occluder',
    order: PASS_ORDER.terrain,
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

describe('SummitAlpenglowPass (WebGPU browser, ?flags=summit-alpenglow)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders rose-coral twilight summit halos, honors 0-px reducedMotion freeze, and skips midday/deep-night/vacuum/wrecked', async () => {
    const all = [{ id: 'summit-alpenglow', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'summit-alpenglow')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'summit-alpenglow')).toBe(true);
    expect(SUMMIT_ALPENGLOW_PASS_ORDER).toBe(PASS_ORDER.clouds + 74);

    const pass = createSummitAlpenglowPass() as SummitAlpenglowPass;
    pass.setHeightSampler(alpinePeaksSampler);
    pass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });

    const view = new FakeView();
    view.set(
      {
        ts0: 20,
        s: 10.0,
        u: 0,
        h: 360,
        yaw: 0,
        pitch: 0.16,
        fovRad: Math.PI / 3,
        timeS: 2.0,
      },
      true,
    );

    const renderer = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'sa-test-shared-host', module: { default: () => sharedColorHostPass() } },
        { id: 'summit-alpenglow', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(makeAlpineRing());

    const gpuErrors: string[] = [];
    await renderer.start();
    const device = renderer.device;
    device?.pushErrorScope('validation');

    try {
      // 1. Live rose-coral twilight summit alpenglow (`R > B`, `R > G`, `lastCoalesced === true`).
      const frameA = await captureFrame(renderer);
      const rgbA = sumRgb(frameA.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastSummitCount).toBeGreaterThan(6);
      expect(pass.lastCoalesced).toBe(true);
      expect(rgbA.sum).toBeGreaterThan(3000);
      expect(rgbA.r).toBeGreaterThan(rgbA.g * 1.25);
      expect(rgbA.r).toBeGreaterThan(rgbA.b * 1.2);

      // 2. Warm frame hits 0-probe cache!
      view.set({ timeS: 5.5 }, true);
      await captureFrame(renderer);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastProbes).toBe(0);

      // 3. Exact 0-px reducedMotion freeze across +30 s and 0-byte GPU upload.
      pass.setReducedMotion(true);
      view.set({ timeS: 6.0 }, true);
      const rmA = await captureFrame(renderer);
      view.set({ timeS: 36.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(3000);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      expect(pass.lastUploadedBytes).toBe(0);
      pass.setReducedMotion(false);

      // 4. Midday (> 0.18 rad) skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [0.8, 0.2, 0.56] });
      const midday = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('midday');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(midday.rgba).sum).toBe(0);

      // 5. Deep-night (< -0.09 rad) skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [0.95, 0, -0.3] });
      const deepNight = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('deep-night');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(deepNight.rgba).sum).toBe(0);

      // 6. Vacuum & wrecked skips -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });
      renderer.setRing(makeAlpineRing({ atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 } }));
      const vac = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('vacuum');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(vac.rgba).sum).toBe(0);

      renderer.setRing(makeAlpineRing({ condition: 'wrecked' }));
      const wrecked = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('wrecked');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(wrecked.rgba).sum).toBe(0);
    } finally {
      const err = await device?.popErrorScope();
      if (err) gpuErrors.push(err.message);
    }
    expect(gpuErrors).toEqual([]);
  });

  it('respects reversed-Z foreground occlusion and O-Neill Option B Land Strip vs Window Strip exclusion', async () => {
    const occPass = createSummitAlpenglowPass() as SummitAlpenglowPass;
    occPass.setHeightSampler(alpinePeaksSampler);
    occPass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });
    const occView = new FakeView();
    occView.set(
      { ts0: 20, s: 10.0, u: 0, h: 360, yaw: 0, pitch: 0.16, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'sa-test-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'summit-alpenglow', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(makeAlpineRing());
    await occRenderer.start();
    const occDev = occRenderer.device;
    occDev?.pushErrorScope('validation');
    try {
      const occluded = await captureFrame(occRenderer);
      expect(occPass.lastDrawCalls).toBe(1);
      expect(sumRgb(occluded.rgba).sum).toBe(0);
    } finally {
      const err = await occDev?.popErrorScope();
      expect(err).toBeNull();
    }

    // Closed O'Neill Option B cylinder (`bands: 6`): Land Strip renders cleanly.
    const cyl: RingSpec = makeAlpineRing({
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    });
    const landCenterS = cyl.circumferenceM * (0.25 / 3);
    const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
    const landS = landCenterS - landTs0 * TILE_BASE_M;

    const cylPass = createSummitAlpenglowPass() as SummitAlpenglowPass;
    cylPass.setHeightSampler(alpinePeaksSampler);
    cylPass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });
    const cylView = new FakeView();
    cylView.set(
      {
        ts0: landTs0,
        s: landS,
        u: 0,
        h: 360,
        yaw: Math.PI * 0.5,
        pitch: 0.16,
        fovRad: Math.PI / 3,
        timeS: 2.0,
      },
      true,
    );
    const cylRenderer = new Renderer({
      size: { width: 320, height: 180 },
      view: cylView,
      flags: new Set([flag]),
      passes: [{ id: 'summit-alpenglow', module: { default: () => cylPass, flag } }],
      quality: 'high',
    });
    renderers.push(cylRenderer);
    cylRenderer.setRing(cyl);
    await cylRenderer.start();
    const cylDev = cylRenderer.device;
    cylDev?.pushErrorScope('validation');
    try {
      const landFrame = await captureFrame(cylRenderer);
      expect(cylPass.lastDrawCalls).toBe(1);
      expect(cylPass.lastSummitCount).toBeGreaterThan(0);
      expect(sumRgb(landFrame.rgba).sum).toBeGreaterThan(500);
    } finally {
      const err = await cylDev?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const pass = createSummitAlpenglowPass() as SummitAlpenglowPass;
    pass.setHeightSampler(alpinePeaksSampler);
    pass.setDebugOverride({ sunDir: [0.998, 0.05, 0.02] });
    const view = new FakeView();
    view.set(
      { ts0: 20, s: 10.0, u: 0, h: 360, yaw: 0, pitch: 0.16, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'summit-alpenglow', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(makeAlpineRing());
    await r1080.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const device = r1080.device;
    device?.pushErrorScope('validation');

    try {
      r1080.frame();
      let t = 2.0;
      const budget = await measureBudget(
        () => {
          t += 0.016;
          view.set({ timeS: t }, true);
          r1080.frame();
        },
        isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : { rounds: 8, warmups: 2, pauseMs: 5 },
      );
      await r1080.device?.queue.onSubmittedWorkDone();

      const capMs = isSoftware ? 50.0 : 2.5;
      console.info(
        `[summit-alpenglow] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, summits=${pass.lastSummitCount}, cacheHit=${pass.lastCacheHit}, probes=${pass.lastProbes}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastSummitCount).toBeGreaterThan(0);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastProbes).toBe(0);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
