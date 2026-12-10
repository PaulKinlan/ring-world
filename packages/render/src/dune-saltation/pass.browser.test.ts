import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createDuneSaltationPass, { type DuneSaltationPass, flag } from './pass.ts';
import { DUNE_SALTATION_PASS_ORDER, type DuneHeightSampler } from './placement.ts';

function makeDesertRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x5a17d01en,
    generator: 'desert-dunes-v1',
    oceanFraction: 0.05,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
    condition: 'pristine',
    ...overrides,
  };
}

/** Deterministic rolling desert erg dunes (48 m wavelength) for reliable WebGPU visual tests. */
const desertErgSampler: DuneHeightSampler = (_ring, ts0, sOffsetM, uM) => {
  const ws = ts0 * TILE_BASE_M + sOffsetM;
  const ridgeA = Math.sin((ws / 48) * Math.PI * 2) * 14.0;
  const ridgeB = Math.cos((uM / 64) * Math.PI * 2 + ws * 0.015) * 9.0;
  return 28.0 + ridgeA + ridgeB;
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
    name: 'ds-test-shared-host',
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
    name: 'ds-test-occluder',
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

describe('DuneSaltationPass (WebGPU browser, ?flags=dune-saltation)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders backlit golden-ochre streamers, drifts vs 0-px reducedMotion freeze, and skips non-arid/night/high-altitude/vacuum/wrecked', async () => {
    const all = [{ id: 'dune-saltation', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'dune-saltation')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'dune-saltation')).toBe(true);
    expect(DUNE_SALTATION_PASS_ORDER).toBe(PASS_ORDER.clouds + 60);

    const pass = createDuneSaltationPass() as DuneSaltationPass;
    pass.setHeightSampler(desertErgSampler);
    pass.setDebugOverride({
      sunDir: [0.96, 0.08, 0.25],
      sunVisible: 1.0,
      skyLight: 0.88,
      sunColor: [1.0, 0.92, 0.78],
    });

    const view = new FakeView();
    view.set(
      {
        ts0: 120,
        s: 16.0,
        u: 0,
        h: 62.0,
        yaw: 0,
        pitch: -0.06,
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
        { id: 'ds-test-shared-host', module: { default: () => sharedColorHostPass() } },
        { id: 'dune-saltation', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(makeDesertRing());

    const gpuErrors: string[] = [];
    await renderer.start();
    const device = renderer.device;
    device?.pushErrorScope('validation');

    try {
      // 1. Live backlit golden sand saltation streamers (R > G > B).
      const frameA = await captureFrame(renderer);
      const rgbA = sumRgb(frameA.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastStreamerCount).toBeGreaterThan(10);
      expect(pass.lastCoalesced).toBe(true);
      expect(rgbA.sum).toBeGreaterThan(2000);
      expect(rgbA.r).toBeGreaterThan(rgbA.g);
      expect(rgbA.g).toBeGreaterThan(rgbA.b);

      // 2. Live wind-blown drift across +1.2 s (warm cache = 0 probes!).
      view.set({ timeS: 3.2 }, true);
      const frameB = await captureFrame(renderer);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastProbes).toBe(0);
      expect(diffPixels(frameA.rgba, frameB.rgba)).toBeGreaterThan(50);

      // 3. Exact 0-px reducedMotion freeze across +24 s.
      pass.setReducedMotion(true);
      view.set({ timeS: 4.0 }, true);
      const rmA = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(2000);
      view.set({ timeS: 28.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      pass.setReducedMotion(false);

      // 4. Non-arid generator skip (`glacial-icecap-v1`) -> 0 draws, 0 px.
      renderer.setRing(makeDesertRing({ generator: 'glacial-icecap-v1' }));
      const glacialFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('non-arid');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(glacialFrame.rgba).sum).toBe(0);

      // 5. Night skip -> 0 draws, 0 px.
      renderer.setRing(makeDesertRing());
      pass.setDebugOverride({ sunDir: [0, 0, -0.4], sunVisible: 0, skyLight: 0.01 });
      const nightFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('night');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(nightFrame.rgba).sum).toBe(0);

      // 6. High-altitude (> 320 m AGL) skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [0.96, 0.08, 0.25], sunVisible: 1.0, skyLight: 0.88 });
      view.set({ h: 480 }, true);
      const highFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('high-altitude');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(highFrame.rgba).sum).toBe(0);
      view.set({ h: 62 }, true);

      // 7. Vacuum & wrecked skips -> 0 draws, 0 px.
      renderer.setRing(
        makeDesertRing({ atmosphere: { density: 0, tintRGB: [0.5, 0.7, 1], haze: 0 } }),
      );
      const vacFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('vacuum');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(vacFrame.rgba).sum).toBe(0);

      renderer.setRing(makeDesertRing({ condition: 'wrecked' }));
      const wreckedFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('wrecked');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(wreckedFrame.rgba).sum).toBe(0);
    } finally {
      const err = await device?.popErrorScope();
      if (err) gpuErrors.push(err.message);
    }

    expect(gpuErrors).toEqual([]);
  });

  it('respects reversed-Z foreground occlusion and O-Neill Option B Land Strip vs Window Strip exclusion', async () => {
    // 1. Reversed-Z foreground occlusion check (`depth = 0.5` -> 0 leak).
    const occPass = createDuneSaltationPass() as DuneSaltationPass;
    occPass.setHeightSampler(desertErgSampler);
    occPass.setDebugOverride({ sunDir: [0.96, 0.08, 0.25], sunVisible: 1.0, skyLight: 0.88 });
    const occView = new FakeView();
    occView.set(
      { ts0: 120, s: 16.0, u: 0, h: 62.0, yaw: 0, pitch: -0.06, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'ds-test-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'dune-saltation', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(makeDesertRing());
    await occRenderer.start();
    const occDev = occRenderer.device;
    occDev?.pushErrorScope('validation');
    try {
      const occluded = await captureFrame(occRenderer);
      expect(occPass.lastDrawCalls).toBe(1);
      expect(occPass.lastStreamerCount).toBeGreaterThan(0);
      expect(sumRgb(occluded.rgba).sum).toBe(0);
    } finally {
      const err = await occDev?.popErrorScope();
      expect(err).toBeNull();
    }

    // 2. O'Neill Option B banded cylinder (`bands: 6`): Land Strip renders vs Window Strip skips cleanly.
    const cyl: RingSpec = makeDesertRing({
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    });
    const landCenterS = cyl.circumferenceM * (0.25 / 3);
    const winCenterS = cyl.circumferenceM * (0.75 / 3);
    const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
    const landS = landCenterS - landTs0 * TILE_BASE_M;
    const winTs0 = Math.floor(winCenterS / TILE_BASE_M);
    const winS = winCenterS - winTs0 * TILE_BASE_M;

    const cylPass = createDuneSaltationPass() as DuneSaltationPass;
    cylPass.setHeightSampler(desertErgSampler);
    cylPass.setDebugOverride({ sunDir: [0.92, 0.12, 0.35], sunVisible: 1.0, skyLight: 0.9 });
    const cylView = new FakeView();
    cylView.set(
      {
        ts0: landTs0,
        s: landS,
        u: 0,
        h: 62.0,
        yaw: 0,
        pitch: -0.06,
        fovRad: Math.PI / 3,
        timeS: 2.5,
      },
      true,
    );
    const cylRenderer = new Renderer({
      size: { width: 320, height: 180 },
      view: cylView,
      flags: new Set([flag]),
      passes: [{ id: 'dune-saltation', module: { default: () => cylPass, flag } }],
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
      expect(cylPass.lastStreamerCount).toBeGreaterThan(0);
      expect(sumRgb(landFrame.rgba).sum).toBeGreaterThan(1000);

      cylView.set({ ts0: winTs0, s: winS }, true);
      const winFrame = await captureFrame(cylRenderer);
      expect(cylPass.lastSkipReason).toBe('no-dunes');
      expect(cylPass.lastDrawCalls).toBe(0);
      expect(sumRgb(winFrame.rgba).sum).toBe(0);
    } finally {
      const err = await cylDev?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const pass = createDuneSaltationPass() as DuneSaltationPass;
    pass.setHeightSampler(desertErgSampler);
    pass.setDebugOverride({ sunDir: [0.96, 0.08, 0.25], sunVisible: 1.0, skyLight: 0.88 });
    const view = new FakeView();
    view.set(
      { ts0: 120, s: 16.0, u: 0, h: 62.0, yaw: 0, pitch: -0.06, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'dune-saltation', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(makeDesertRing());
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
        { rounds: 8, warmups: 2, pauseMs: 5 },
      );

      const capMs = isSoftware ? 50.0 : 2.5;
      console.info(
        `[dune-saltation] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, streamers=${pass.lastStreamerCount}, cacheHit=${pass.lastCacheHit}, probes=${pass.lastProbes}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastStreamerCount).toBeGreaterThan(0);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastProbes).toBe(0);
      // Steady-state frame with identical view + reducedMotion uploads exact 0 bytes.
      pass.setReducedMotion(true);
      r1080.frame();
      r1080.frame();
      expect(pass.lastUploadedBytes).toBe(0);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
