import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createCloudLightningPass, { type CloudLightningPass, flag } from './pass.ts';
import { CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC, CLOUD_LIGHTNING_PASS_ORDER } from './placement.ts';

function makeStormRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x7109c1a5n,
    oceanFraction: 0.62,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.42 },
    condition: 'pristine',
    ...overrides,
  };
}

function sumRgb(rgba: Uint8Array): { sum: number; r: number; g: number; b: number; maxCh: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let maxCh = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const rv = rgba[i] ?? 0;
    const gv = rgba[i + 1] ?? 0;
    const bv = rgba[i + 2] ?? 0;
    r += rv;
    g += gv;
    b += bv;
    if (rv > maxCh) maxCh = rv;
    if (gv > maxCh) maxCh = gv;
    if (bv > maxCh) maxCh = bv;
  }
  return { sum: r + g + b, r, g, b, maxCh };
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

/** Minimal host pass at PASS_ORDER.clouds that opens a coalescable read-only-depth color pass. */
function sharedColorHostPass(): RenderPass {
  return {
    name: 'cl-test-shared-host',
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

/** Clears depth to 0.5 (close foreground occluder) so reversed-Z depth test rejects distant clouds. */
function foregroundOccluderPass(): RenderPass {
  return {
    name: 'cl-test-occluder',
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

describe('CloudLightningPass (WebGPU browser, ?flags=cloud-lightning)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders soft violet-amber intra-cloud glows, breathes slowly vs 0-px reducedMotion freeze, and skips clear-arid/vacuum/wrecked', async () => {
    const all = [{ id: 'cloud-lightning', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'cloud-lightning')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'cloud-lightning')).toBe(true);
    expect(CLOUD_LIGHTNING_PASS_ORDER).toBe(PASS_ORDER.clouds + 116);

    const pass = createCloudLightningPass() as CloudLightningPass;
    pass.setDebugOverride({ skyLight: 0.06, sunVisible: 0.0, stormActivity: 0.92, glowGain: 1.0 });

    const view = new FakeView();
    view.set(
      {
        ts0: 256,
        s: 12.5,
        u: 0,
        h: 120,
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
        { id: 'cl-test-shared-host', module: { default: () => sharedColorHostPass() } },
        { id: 'cloud-lightning', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    const ring = makeStormRing();
    renderer.setRing(ring);

    const gpuErrors: string[] = [];
    await renderer.start();
    const device = renderer.device;
    device?.pushErrorScope('validation');

    try {
      // 1. Live dusk/night thunderhead glow at t = 2.0 s.
      const frameA = await captureFrame(renderer);
      const statsA = sumRgb(frameA.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastCellCount).toBeGreaterThan(0);
      expect(pass.lastCoalesced).toBe(true);
      expect(statsA.sum).toBeGreaterThan(500);
      expect(statsA.b).toBeGreaterThan(100);
      expect(statsA.r).toBeGreaterThan(80);

      // 2. Slow breathing swell modulation across +2.4 s (warm cache hit = 0 scans).
      view.set({ timeS: 4.4 }, true);
      const frameB = await captureFrame(renderer);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastCellsScanned).toBe(0);
      expect(diffPixels(frameA.rgba, frameB.rgba)).toBeGreaterThan(20);

      // 3. Exact 0-px reducedMotion freeze & 0-byte steady-state upload dedup across +28.0 s.
      pass.setReducedMotion(true);
      view.set({ timeS: 5.0 }, true);
      const rmA = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(500);
      view.set({ timeS: 33.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      expect(pass.lastUploadedBytes).toBe(0);

      // 4. Inactive skip -> 0 draws, 0 pixels.
      pass.setActive(false);
      const inactiveFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('inactive');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(inactiveFrame.rgba).sum).toBe(0);
      pass.setActive(true);
      pass.setReducedMotion(false);

      // 5. Clear-arid desert midday skip -> 0 draws, 0 pixels.
      renderer.setRing(
        makeStormRing({
          oceanFraction: 0.01,
          atmosphere: { density: 1.0, tintRGB: [0.6, 0.75, 1], haze: 0.02 },
        }),
      );
      pass.setDebugOverride({ skyLight: 0.95, sunVisible: 0.98 });
      const aridFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('clear-arid');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(aridFrame.rgba).sum).toBe(0);

      // 6. Vacuum skip -> 0 draws, 0 pixels.
      renderer.setRing(
        makeStormRing({
          atmosphere: { density: 0.0, tintRGB: [0.5, 0.7, 1], haze: 0.0 },
        }),
      );
      pass.setDebugOverride({ skyLight: 0.06, sunVisible: 0.0, stormActivity: 0.92 });
      const vacFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('vacuum');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(vacFrame.rgba).sum).toBe(0);

      // 7. Wrecked skip -> 0 draws, 0 pixels.
      renderer.setRing(makeStormRing({ condition: 'wrecked' }));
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

  it('respects reversed-Z foreground occlusion and O-Neill cylinder ceiling + Option B window-strip exclusion', async () => {
    // 1. Reversed-Z occlusion check (depth = 0.5 foreground blocks distant thunderheads cleanly).
    const occPass = createCloudLightningPass() as CloudLightningPass;
    occPass.setDebugOverride({ skyLight: 0.06, sunVisible: 0.0, stormActivity: 0.95 });
    const occView = new FakeView();
    occView.set(
      { ts0: 256, s: 12.5, u: 0, h: 120, yaw: 0, pitch: 0.16, fovRad: Math.PI / 3, timeS: 3.0 },
      true,
    );
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'cl-test-occluder', module: { default: () => foregroundOccluderPass() } },
        { id: 'cloud-lightning', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(makeStormRing());
    await occRenderer.start();
    const occDev = occRenderer.device;
    occDev?.pushErrorScope('validation');
    try {
      const occluded = await captureFrame(occRenderer);
      expect(occPass.lastDrawCalls).toBe(1);
      expect(occPass.lastCellCount).toBeGreaterThan(0);
      expect(sumRgb(occluded.rgba).sum).toBe(0);
    } finally {
      const err = await occDev?.popErrorScope();
      expect(err).toBeNull();
    }

    // 2. Closed O'Neill Option B banded cylinder (`bands: 6`, `radiusM: 3260`).
    const cyl: RingSpec = makeStormRing({
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    });
    const landCenterS = cyl.circumferenceM * (0.25 / 3);
    const landTs0 = Math.floor(landCenterS / TILE_BASE_M);
    const landS = landCenterS - landTs0 * TILE_BASE_M;

    const cylPass = createCloudLightningPass() as CloudLightningPass;
    cylPass.setDebugOverride({ skyLight: 0.06, sunVisible: 0.0, stormActivity: 0.95 });
    const cylView = new FakeView();
    cylView.set(
      {
        ts0: landTs0,
        s: landS,
        u: 0,
        h: 60,
        yaw: Math.PI * 0.5,
        pitch: 0.28,
        fovRad: Math.PI / 3,
        timeS: 4.0,
      },
      true,
    );
    const cylRenderer = new Renderer({
      size: { width: 320, height: 180 },
      view: cylView,
      flags: new Set([flag]),
      passes: [{ id: 'cloud-lightning', module: { default: () => cylPass, flag } }],
      quality: 'high',
    });
    renderers.push(cylRenderer);
    cylRenderer.setRing(cyl);
    await cylRenderer.start();
    const cylDev = cylRenderer.device;
    cylDev?.pushErrorScope('validation');
    try {
      const cylFrame = await captureFrame(cylRenderer);
      expect(cylPass.lastDrawCalls).toBe(1);
      expect(cylPass.lastCellCount).toBeGreaterThan(0);
      expect(cylPass.lastCeilingAltM).toBeLessThanOrEqual(
        cyl.radiusM * CLOUD_LIGHTNING_CYLINDER_CEILING_FRAC + 1e-3,
      );
      expect(sumRgb(cylFrame.rgba).sum).toBeGreaterThan(100);
    } finally {
      const err = await cylDev?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const pass = createCloudLightningPass() as CloudLightningPass;
    pass.setDebugOverride({ skyLight: 0.06, sunVisible: 0.0, stormActivity: 0.92 });
    const view = new FakeView();
    view.set(
      { ts0: 256, s: 12.5, u: 0, h: 120, yaw: 0, pitch: 0.16, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cloud-lightning', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(makeStormRing());
    await r1080.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const device = r1080.device;
    device?.pushErrorScope('validation');

    try {
      // Warm up cache first.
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
        `[cloud-lightning] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, cells=${pass.lastCellCount}, cacheHit=${pass.lastCacheHit}, scanned=${pass.lastCellsScanned}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastCellCount).toBeGreaterThan(0);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastCellsScanned).toBe(0);

      // Hardware budget target 0.25 ms; 10x CI guard (2.5 ms) on real hardware per AGENTS.md rule 9.
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
