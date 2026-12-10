import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { PARHELIC_CIRCLE_PASS_ORDER } from './model.ts';
import * as localPassModule from './pass.ts';
import createParhelicCirclePass, { flag, type ParhelicCirclePass } from './pass.ts';

function makeOpenRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x360a1120n,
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
    name: 'pc-test-shared-host',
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
    name: 'pc-test-terrain-depth',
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

describe('ParhelicCirclePass (WebGPU browser, ?flags=parhelic-circle)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders 360-deg parhelic ring + 120-deg parhelia + 180-deg anthelion, honors reducedMotion freeze, occludes behind terrain, and skips low/high-sun/vacuum/cylinder', async () => {
    const all = [{ id: 'parhelic-circle', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'parhelic-circle')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'parhelic-circle')).toBe(true);
    expect(PARHELIC_CIRCLE_PASS_ORDER).toBe(PASS_ORDER.clouds + 70);

    const sunElev = 0.32;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];

    const pass = createParhelicCirclePass() as ParhelicCirclePass;
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 150,
        u: 0,
        h: 120,
        yaw: Math.PI, // 180-deg Anthelion view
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
        { id: 'pc-test-shared-host', module: { default: () => sharedReadOnlyHostPass() } },
        { id: 'parhelic-circle', module: { default: () => pass, flag } },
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
      // 1. 180-deg Anthelion + parhelic circle ring (`lastCoalesced === true`).
      const anthelionFrame = await captureFrame(renderer);
      const anthelionRgb = sumRgb(anthelionFrame.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastCoalesced).toBe(true);
      expect(anthelionRgb.sum).toBeGreaterThan(8000);

      // 2. +120-deg Parhelion node (brighter than quiet 90-deg quadrature band).
      view.set({ yaw: (2 * Math.PI) / 3 }, true);
      const parhelion120Frame = await captureFrame(renderer);
      const parhelion120Rgb = sumRgb(parhelion120Frame.rgba);
      expect(parhelion120Rgb.sum).toBeGreaterThan(8000);

      // 3. Exact 0-px reducedMotion freeze across +45 s.
      pass.setReducedMotion(true);
      view.set({ yaw: Math.PI, timeS: 3.0 }, true);
      const rmA = await captureFrame(renderer);
      view.set({ timeS: 48.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(8000);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      expect(pass.lastUploadedBytes).toBe(0);
      pass.setReducedMotion(false);

      // 4. Low-sun & high-sun skips -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir: [1, 0, 0.02], sunVisible: 1.0 });
      const lowSun = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('low-sun');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(lowSun.rgba).sum).toBe(0);

      pass.setDebugOverride({ sunDir: [Math.cos(0.85), 0, Math.sin(0.85)], sunVisible: 1.0 });
      const highSun = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('high-sun');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(highSun.rgba).sum).toBe(0);

      // 5. Vacuum & closed O'Neill cylinder skips -> 0 draws, 0 px.
      pass.setDebugOverride({ sunDir, sunVisible: 1.0 });
      renderer.setRing(makeOpenRing({ atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 } }));
      const vac = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('vacuum');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(vac.rgba).sum).toBe(0);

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

    // 6. Strictly open-sky reversed-Z depth gate: terrain depth = 0.25 produces exact 0 bleed.
    const occPass = createParhelicCirclePass() as ParhelicCirclePass;
    occPass.setDebugOverride({ sunDir, sunVisible: 1.0 });
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'pc-test-terrain-depth', module: { default: () => foregroundTerrainDepthPass() } },
        { id: 'parhelic-circle', module: { default: () => occPass, flag } },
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

    // Reversed-Z HW Early-Z (`greater-equal` on `ro-depth`, `PC_HW_DEPTH = 1`):
    // unoccluded sky (`depth = 0.0`) still renders the parhelic circle while foreground depth (`0.25`) culls it to 0.
    const wrapRoDepth = (inner: ParhelicCirclePass) => ({
      name: inner.name,
      order: inner.order,
      init: (device: GPUDevice, ring: RingSpec) => inner.init(device, ring),
      setRing: (ring: RingSpec) => inner.setRing(ring),
      encode(ctx: Parameters<RenderPass['encode']>[0]) {
        const rp = ctx.encoder.beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        try {
          inner.encode({
            ...ctx,
            sharedColorPass: { encoder: rp, hasDepth: true, hasReadOnlyDepth: true },
          } as unknown as Parameters<ParhelicCirclePass['encode']>[0]);
        } finally {
          rp.end();
        }
      },
      destroy: () => inner.destroy(),
    });
    const nearDepthClearPass: RenderPass = {
      name: 'pc-test-near-depth',
      order: 200,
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

    const roView = new FakeView();
    roView.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: Math.PI,
        pitch: sunElev,
        fovRad: 0.7,
        timeS: 6.0,
      },
      true,
    );

    const roSkyInner = createParhelicCirclePass() as ParhelicCirclePass;
    roSkyInner.setDebugOverride({ sunDir, sunVisible: 1.0 });
    const roSkyRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view: roView,
      flags: new Set(['parhelic-circle']),
      passes: [
        {
          id: 'parhelic-circle',
          module: { default: () => wrapRoDepth(roSkyInner), flag: 'parhelic-circle' },
        },
      ],
      quality: 'high',
    });
    try {
      roSkyRenderer.setRing(makeOpenRing());
      await roSkyRenderer.start();
      roSkyRenderer.device?.pushErrorScope('validation');
      const roSkyFrame = await captureFrame(roSkyRenderer);
      const skyErr = await roSkyRenderer.device?.popErrorScope();
      expect(skyErr).toBeNull();
      expect(roSkyInner.lastCoalesced).toBe(true);
      expect(roSkyInner.lastDrawCalls).toBe(1);
      expect(sumRgb(roSkyFrame.rgba).sum).toBeGreaterThan(10_000);
    } finally {
      roSkyRenderer.destroy();
    }

    const roOccInner = createParhelicCirclePass() as ParhelicCirclePass;
    roOccInner.setDebugOverride({ sunDir, sunVisible: 1.0 });
    const roOccRenderer = new Renderer({
      size: { width: 192, height: 128 },
      view: roView,
      flags: new Set(['parhelic-circle']),
      passes: [
        { id: 'pc-test-near-depth', module: { default: () => nearDepthClearPass } },
        {
          id: 'parhelic-circle',
          module: { default: () => wrapRoDepth(roOccInner), flag: 'parhelic-circle' },
        },
      ],
      quality: 'high',
    });
    try {
      roOccRenderer.setRing(makeOpenRing());
      await roOccRenderer.start();
      roOccRenderer.device?.pushErrorScope('validation');
      const roOccFrame = await captureFrame(roOccRenderer);
      const occErr = await roOccRenderer.device?.popErrorScope();
      expect(occErr).toBeNull();
      expect(roOccInner.lastCoalesced).toBe(true);
      expect(roOccInner.lastDrawCalls).toBe(1);
      expect(sumRgb(roOccFrame.rgba).sum).toBe(0);
    } finally {
      roOccRenderer.destroy();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const sunElev = 0.32;
    const sunDir: readonly [number, number, number] = [Math.cos(sunElev), 0, Math.sin(sunElev)];
    const pass = createParhelicCirclePass() as ParhelicCirclePass;
    pass.setDebugOverride({ sunDir, sunVisible: 1.0 });

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 150,
        u: 0,
        h: 120,
        yaw: Math.PI,
        pitch: sunElev,
        fovRad: Math.PI / 3,
        timeS: 2.0,
      },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'parhelic-circle', module: { default: () => pass, flag } }],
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
        `[parhelic-circle] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, strength=${pass.lastStrength.toFixed(2)}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
