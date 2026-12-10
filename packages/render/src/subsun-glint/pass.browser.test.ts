import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { SUBSUN_GLINT_PASS_ORDER } from './model.ts';
import * as localPassModule from './pass.ts';
import createSubsunGlintPass, { flag, type SubsunGlintPass } from './pass.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x50b50123n,
    ends: 'rim',
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.25 },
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
    name: 'sg-test-shared-host',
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

function foregroundDepthPass(depthValue: number): RenderPass {
  return {
    name: 'sg-test-depth',
    order: PASS_ORDER.terrain,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: depthValue,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('SubsunGlintPass (WebGPU browser, ?flags=subsun-glint)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders pearly-gold subsun column & side wings aloft, honors reducedMotion freeze, occludes close foreground, and skips low-altitude/night/vacuum/cylinder', async () => {
    const all = [{ id: 'subsun-glint', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'subsun-glint')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'subsun-glint')).toBe(true);
    expect(SUBSUN_GLINT_PASS_ORDER).toBe(PASS_ORDER.clouds + 67);

    const sunElev = 0.36;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];

    const pass = createSubsunGlintPass() as SubsunGlintPass;
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 200,
        u: 0,
        h: 1100,
        yaw: 0,
        pitch: -sunElev,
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
        { id: 'sg-test-shared-host', module: { default: () => sharedReadOnlyHostPass() } },
        { id: 'subsun-glint', module: { default: () => pass, flag } },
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
      // 1. Live high-altitude pearly-gold subsun mirror reflection (`R >= G > B` warm gold).
      const liveFrame = await captureFrame(renderer);
      const liveRgb = sumRgb(liveFrame.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastCoalesced).toBe(true);
      expect(liveRgb.sum).toBeGreaterThan(6000);
      expect(liveRgb.r).toBeGreaterThan(liveRgb.b);

      // 2. Exact 0-px reducedMotion freeze across +35 s.
      pass.setReducedMotion(true);
      view.set({ timeS: 3.0 }, true);
      const rmA = await captureFrame(renderer);
      view.set({ timeS: 38.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(6000);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      pass.setReducedMotion(false);

      // 3. Low-altitude (< 350 m) skip -> 0 draws, 0 px.
      view.set({ h: 120 }, true);
      const lowFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('low-altitude');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(lowFrame.rgba).sum).toBe(0);
      view.set({ h: 1100 }, true);

      // 4. Night skip -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [1, 0, 0.01], sunVisible: 1.0 });
      const nightFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('night');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(nightFrame.rgba).sum).toBe(0);

      // 5. Vacuum & closed O'Neill cylinder skips -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir, sunVisible: 1.0 });
      renderer.setRing(makeOpenRing({ atmosphere: { density: 0.0, tintRGB: [0, 0, 0], haze: 0 } }));
      const vacFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('vacuum');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(vacFrame.rgba).sum).toBe(0);

      renderer.setRing(makeOpenRing({ ends: 'caps' }));
      const cylFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('cylinder');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(cylFrame.rgba).sum).toBe(0);
    } finally {
      const err = await device?.popErrorScope();
      if (err) gpuErrors.push(err.message);
    }
    expect(gpuErrors).toEqual([]);

    // 6. Close foreground depth (`depth = 0.5` -> 0.1 m < 180 m) produces exact 0 bleed.
    const occPass = createSubsunGlintPass() as SubsunGlintPass;
    occPass.setDebugOverride({ sunDir, sunVisible: 1.0 });
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'sg-test-depth', module: { default: () => foregroundDepthPass(0.5) } },
        { id: 'subsun-glint', module: { default: () => occPass, flag } },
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
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const sunElev = 0.36;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const pass = createSubsunGlintPass() as SubsunGlintPass;
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    const view = new FakeView();
    view.set(
      { ts0: 0, s: 200, u: 0, h: 1100, yaw: 0, pitch: -sunElev, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'subsun-glint', module: { default: () => pass, flag } }],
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
        `[subsun-glint] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, strength=${pass.lastStrength.toFixed(2)}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
