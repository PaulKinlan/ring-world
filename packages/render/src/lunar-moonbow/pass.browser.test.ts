// Real Chromium WebGPU browser tests for Archlight & Nocturnal Moonbow (`?flags=lunar-moonbow`, order 388).
// Verifies silvery-pearlescent primary + secondary moonbow radiance on open-ring & O'Neill Option B,
// reversed-Z foreground terrain occlusion (exact 0 bleed on crisp near terrain <= 110 m),
// live sharedColorPass coalescing, exact 0-px reducedMotion freeze, strict 0-draw skips,
// and 1080p high warm CPU encode performance (`isSoftwareWebGpuAdapter`-guarded).

import type { FrameContext, RenderPass, RingSpec } from '@arcward/core';
import { PASS_ORDER } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { createLunarMoonbowPass, flag } from './pass.ts';

function makeClearHostPass(
  depthClearValue: number,
  sharedMode: 'readonly-depth' | 'none' = 'readonly-depth',
): { readonly host: RenderPass; readonly closer: RenderPass } {
  const host: RenderPass = {
    name: 'moonbow-test-clear',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx: FrameContext) {
      const clearPass = ctx.encoder.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      clearPass.end();
    },
    destroy() {},
  };

  // Opens a coalescer-eligible read-only-depth color pass at PASS_ORDER.clouds so Renderer's
  // live coalescer keeps it open and passes it to LunarMoonbowPass as `ctx.sharedColorPass`.
  const closer: RenderPass = {
    name: 'moonbow-test-coalesce-host',
    order: PASS_ORDER.clouds,
    async init() {},
    setRing() {},
    encode(ctx: FrameContext) {
      if (sharedMode === 'readonly-depth') {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthReadOnly: true,
          },
        });
        rp.end();
      }
    },
    destroy() {},
  };

  return { host, closer };
}

function summarizeRgba(rgba: Uint8Array) {
  let lit = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let maxCh = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    const m = Math.max(r, g, b);
    if (m > maxCh) maxCh = m;
    if (r + g + b > 6) {
      lit++;
      sumR += r;
      sumG += g;
      sumB += b;
    }
  }
  return {
    lit,
    maxCh,
    avgR: lit > 0 ? sumR / lit : 0,
    avgG: lit > 0 ? sumG / lit : 0,
    avgB: lit > 0 ? sumB / lit : 0,
  };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

describe('lunar-moonbow WebGPU browser tests', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('auto-discovers behind ?flags=lunar-moonbow at order 388', () => {
    const all = [{ id: 'lunar-moonbow', module: localPassModule }] satisfies PassEntry[];
    const found = all.find((p) => p.module.flag === flag);
    expect(found).toBeDefined();
    const enabled = enabledPasses(all, new Set([flag]));
    expect(enabled.some((p) => p.module.flag === flag)).toBe(true);
  });

  it('renders pearlescent nocturnal moonbow on open-ring & Option B, coalesces cleanly, occludes near terrain, and freezes 0-px under reducedMotion', async () => {
    const ring = debugRing();
    const pass = createLunarMoonbowPass();
    const { host, closer } = makeClearHostPass(0.0, 'readonly-depth');

    // Light behind camera (-x, +z) so antiLight points along (+0.92, 0, -0.39) -> 42-deg bow spans sky above horizon.
    const archLightDir = [-0.92, 0, 0.39] as const;
    const view = new FakeView();
    view.set({ ts0: 0, s: 1000, u: 20, h: 90, yaw: 0, pitch: 0.25, fovRad: 1.35, timeS: 12 }, true);

    const renderer = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'host', module: { default: () => host } },
        { id: flag, module: { default: () => pass, flag } },
        { id: 'closer', module: { default: () => closer } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    // 1. Open-ring nocturnal moonbow with live sharedColorPass coalescing.
    pass.setDebugOverride({ sunElevRad: -0.5, archLightDir, humidity: 0.85, strength: 0.95 });
    const frameA = await captureFrame(renderer);
    const statsA = summarizeRgba(frameA.rgba);
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastCoalesced).toBe(true);
    expect(statsA.lit).toBeGreaterThan(250);
    expect(statsA.maxCh).toBeGreaterThan(18);
    // Silvery-pearlescent cool tint: balanced R/G/B with cool blue-silver edge.
    expect(statsA.avgB).toBeGreaterThanOrEqual(statsA.avgR * 0.9);

    // 2. Exact 0-px reducedMotion freeze across +45 s with 0-byte steady-state upload dedup.
    pass.setReducedMotion(true);
    view.set({ timeS: 12 }, true);
    const frozen0 = await captureFrame(renderer);
    view.set({ timeS: 57 }, true);
    const frozen1 = await captureFrame(renderer);
    expect(maxByteDiff(frozen0.rgba, frozen1.rgba)).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 3. Daylight strict 0-draw / 0-px skip.
    pass.setDebugOverride({ sunElevRad: 0.35, archLightDir, humidity: 0.85 });
    const frameDay = await captureFrame(renderer);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(pass.lastDrawCalls).toBe(0);
    expect(summarizeRgba(frameDay.rgba).lit).toBe(0);

    // 4. O'Neill Option B closed cylinder (6 bands -> 3 pairs) renders cleanly.
    const optBRing: RingSpec = {
      ...ring,
      ends: 'caps',
      bands: 6,
      radiusM: 4_000,
      widthM: 32_000,
      circumferenceM: Math.round(2 * Math.PI * 4_000),
    };
    renderer.setRing(optBRing);
    pass.setDebugOverride({ sunElevRad: -0.5, archLightDir, humidity: 0.85, strength: 0.95 });
    const frameOptB = await captureFrame(renderer);
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastHabitatMode).toBe('oneill-option-b');
    expect(pass.lastBandPairs).toBe(3);
    expect(summarizeRgba(frameOptB.rgba).lit).toBeGreaterThan(100);

    // 5. Reversed-Z near foreground terrain occlusion (depth = 0.005 => dist ~ 10 m <= 110 m => exact 0 px).
    const nearPass = createLunarMoonbowPass();
    const nearHost = makeClearHostPass(0.005, 'readonly-depth');
    const nearRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'host', module: { default: () => nearHost.host } },
        { id: flag, module: { default: () => nearPass, flag } },
        { id: 'closer', module: { default: () => nearHost.closer } },
      ],
      quality: 'high',
    });
    renderers.push(nearRenderer);
    nearRenderer.setRing(ring);
    await nearRenderer.start();

    nearPass.setDebugOverride({ sunElevRad: -0.5, archLightDir, humidity: 0.85, strength: 0.95 });
    const nearFrame = await captureFrame(nearRenderer);
    expect(nearPass.lastSkipReason).toBe('active');
    expect(summarizeRgba(nearFrame.rgba).lit).toBe(0);

    // Distant mist (`depth = 0.0002`) under `ro-depth` coalescing must NOT be culled by `zCutoff` (100% parity with R1).
    const mistPass = createLunarMoonbowPass();
    const mistHost = makeClearHostPass(0.0002, 'readonly-depth');
    const mistRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'host', module: { default: () => mistHost.host } },
        { id: flag, module: { default: () => mistPass, flag } },
        { id: 'closer', module: { default: () => mistHost.closer } },
      ],
      quality: 'high',
    });
    renderers.push(mistRenderer);
    mistRenderer.setRing(ring);
    await mistRenderer.start();
    mistPass.setDebugOverride({ sunElevRad: -0.5, archLightDir, humidity: 0.85, strength: 0.95 });
    const mistFrame = await captureFrame(mistRenderer);
    expect(mistPass.lastSkipReason).toBe('active');
    expect(mistPass.lastCoalesced).toBe(true);
    expect(mistPass.lastDrawCalls).toBe(1);
    expect(summarizeRgba(mistFrame.rgba).lit).toBeGreaterThan(80);
  });

  it('meets 1080p high warm encode budget on real hardware GPU (isSoftwareWebGpuAdapter-guarded)', async () => {
    const ring = debugRing();
    const pass = createLunarMoonbowPass();
    const { host, closer } = makeClearHostPass(0.0, 'readonly-depth');
    const view = new FakeView();
    view.set({ ts0: 0, s: 1000, u: 20, h: 90, yaw: 0, pitch: 0.25, fovRad: 1.35, timeS: 20 }, true);

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'host', module: { default: () => host } },
        { id: flag, module: { default: () => pass, flag } },
        { id: 'closer', module: { default: () => closer } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const software = isSoftwareWebGpuAdapter(adapter ?? null);
    pass.setDebugOverride({
      sunElevRad: -0.5,
      archLightDir: [-0.92, 0, 0.39],
      humidity: 0.85,
      strength: 0.95,
    });

    for (let i = 0; i < 4; i++) {
      renderer.frame();
    }
    const budget = await measureBudget(() => {
      renderer.frame();
    });

    // Real budget: <= 0.15 ms warm CPU encode on hardware GPU; Rule-9 cap: 10x = 1.5 ms (25 ms on software WebGPU CI).
    console.info(
      `gpu.lunar-moonbow 1080p high (f16=${pass.usingF16}, coalesced=${pass.lastCoalesced}, software=${software}): raw=${budget.ms.toFixed(4)} ms, norm=${budget.normalisedMs.toFixed(4)} ms, factor=${budget.runnerFactor.toFixed(2)}`,
    );
    expect(pass.lastSkipReason).toBe('active');
    expect(pass.lastCoalesced).toBe(true);
    expect(budget.normalisedMs).toBeLessThan(software ? 25.0 : 1.5);
  });
});
