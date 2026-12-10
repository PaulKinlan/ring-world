import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { SOLAR_CORONA_PASS_ORDER } from './model.ts';
import * as localPassModule from './pass.ts';
import createSolarCoronaPass, { flag, type SolarCoronaPass } from './pass.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0xec1195en,
    ends: 'rim',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.2 },
    condition: 'pristine',
    ...overrides,
  };
}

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

function sharedReadOnlyHostPass(): RenderPass {
  return {
    name: 'sc-test-shared-host',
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

function foregroundTerrainDepthPass(): RenderPass {
  return {
    name: 'sc-test-terrain-depth',
    order: PASS_ORDER.terrain,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.25,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('SolarCoronaPass (WebGPU browser, ?flags=solar-corona)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders pearly eclipse corona + diamond-ring on both atmospheric & vacuum rings, honors reducedMotion freeze, occludes behind terrain, and skips un-eclipsed/night/cylinder', async () => {
    const all = [{ id: 'solar-corona', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'solar-corona')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'solar-corona')).toBe(true);
    expect(SOLAR_CORONA_PASS_ORDER).toBe(PASS_ORDER.clouds + 64);

    const sunElev = 0.36;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];

    const pass = createSolarCoronaPass() as SolarCoronaPass;
    pass.setDebugOverride({ sunDir, sunVisible: 0.0, discRadiusRad: 0.018 });

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 100,
        u: 0,
        h: 80,
        yaw: 0,
        pitch: sunElev,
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
        { id: 'sc-test-shared-host', module: { default: () => sharedReadOnlyHostPass() } },
        { id: 'solar-corona', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(makeOpenRing());
    await renderer.start();

    const device = renderer.device;
    device?.pushErrorScope('validation');
    const gpuErrors: string[] = [];

    try {
      // 1. Atmospheric totality: pearly-ivory helmet-streamers + coalesced sharedColorPass.
      const totalFrame = await captureFrame(renderer);
      const totalRgb = sumRgb(totalFrame.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastCoalesced).toBe(true);
      expect(pass.lastUsedF16).toBe(pass.usedF16);
      expect(pass.lastTotalityStrength).toBeGreaterThan(0.8);
      expect(totalRgb.sum).toBeGreaterThan(8000);

      // 2. Airless vacuum ring (density = 0): corona remains vividly active!
      renderer.setRing(makeOpenRing({ atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 } }));
      const vacFrame = await captureFrame(renderer);
      const vacRgb = sumRgb(vacFrame.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(vacRgb.sum).toBeGreaterThan(totalRgb.sum * 0.9);

      // 3. Grazing-contact Diamond-Ring chromosphere (sunVisible = 0.12).
      renderer.setRing(makeOpenRing());
      pass.setDebugOverride({ sunDir, sunVisible: 0.12, discRadiusRad: 0.018 });
      const diamondFrame = await captureFrame(renderer);
      expect(pass.lastDiamondStrength).toBeGreaterThan(0.5);
      expect(sumRgb(diamondFrame.rgba).sum).toBeGreaterThan(2000);

      // 4. Exact 0-px reducedMotion freeze across +40 s.
      pass.setDebugOverride({ sunDir, sunVisible: 0.0, discRadiusRad: 0.018 });
      pass.setReducedMotion(true);
      view.set({ timeS: 3.0 }, true);
      const rmA = await captureFrame(renderer);
      view.set({ timeS: 43.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(8000);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      pass.setReducedMotion(false);

      // 5. Un-eclipsed skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir, sunVisible: 1.0, discRadiusRad: 0.018 });
      const unEclipsed = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('un-eclipsed');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(unEclipsed.rgba).sum).toBe(0);

      // 6. Night skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [1, 0, 0.0], sunVisible: 0.0 });
      const night = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('night');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(night.rgba).sum).toBe(0);

      // 7. Closed O'Neill cylinder skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir, sunVisible: 0.0 });
      renderer.setRing(makeOpenRing({ ends: 'caps' }));
      const cyl = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('cylinder');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(cyl.rgba).sum).toBe(0);
    } finally {
      const err = await device?.popErrorScope();
      if (err) gpuErrors.push(err.message);
    }
    expect(gpuErrors).toEqual([]);

    // 8. Strictly open-sky reversed-Z depth gate: terrain depth = 0.25 produces exact 0 bleed.
    const occPass = createSolarCoronaPass() as SolarCoronaPass;
    occPass.setDebugOverride({ sunDir, sunVisible: 0.0, discRadiusRad: 0.018 });
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'sc-test-terrain-depth', module: { default: () => foregroundTerrainDepthPass() } },
        { id: 'solar-corona', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(makeOpenRing());
    await occRenderer.start();
    const occDev = occRenderer.device;
    occDev?.pushErrorScope('validation');
    try {
      const occFrame = await captureFrame(occRenderer);
      expect(occPass.lastDrawCalls).toBe(1);
      expect(sumRgb(occFrame.rgba).sum).toBe(0);
    } finally {
      const err = await occDev?.popErrorScope();
      expect(err).toBeNull();
    }

    // 9. Coalesced ro-depth hardware reversed-Z (`SC_HW_DEPTH = 1`, `greater-equal`): 0 leak & 0 validation errors.
    const roOccPass = createSolarCoronaPass() as SolarCoronaPass;
    roOccPass.setDebugOverride({ sunDir, sunVisible: 0.0, discRadiusRad: 0.018 });
    const roOccRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'sc-test-terrain-depth', module: { default: () => foregroundTerrainDepthPass() } },
        { id: 'sc-test-shared-host', module: { default: () => sharedReadOnlyHostPass() } },
        { id: 'solar-corona', module: { default: () => roOccPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(roOccRenderer);
    roOccRenderer.setRing(makeOpenRing());
    await roOccRenderer.start();
    const roOccDev = roOccRenderer.device;
    roOccDev?.pushErrorScope('validation');
    try {
      const roOccFrame = await captureFrame(roOccRenderer);
      expect(roOccPass.lastDrawCalls).toBe(1);
      expect(roOccPass.lastCoalesced).toBe(true);
      expect(sumRgb(roOccFrame.rgba).sum).toBe(0);
    } finally {
      const err = await roOccDev?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const sunElev = 0.36;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const pass = createSolarCoronaPass() as SolarCoronaPass;
    pass.setDebugOverride({ sunDir, sunVisible: 0.08, discRadiusRad: 0.018 });

    const view = new FakeView();
    view.set(
      { ts0: 0, s: 100, u: 0, h: 80, yaw: 0, pitch: sunElev, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'solar-corona', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(makeOpenRing());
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
        `[solar-corona] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, totality=${pass.lastTotalityStrength.toFixed(2)}, diamond=${pass.lastDiamondStrength.toFixed(2)}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
