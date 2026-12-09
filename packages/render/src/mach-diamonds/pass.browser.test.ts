import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createMachDiamondsPass, { flag, type MachDiamondsPass } from './pass.ts';
import { MACH_DIAMONDS_PASS_ORDER, type MachDiamondsTerrainSampler } from './placement.ts';

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x4d414348n,
    atmosphere: { ...base.atmosphere, density: 1.0, haze: 0.2 },
    condition: 'pristine',
    ...overrides,
  };
}

const flatGroundSampler: MachDiamondsTerrainSampler = () => 14.0;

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
    name: 'md-test-shared-host',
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

const renderers: Renderer[] = [];
afterEach(() => {
  while (renderers.length > 0) {
    renderers.pop()?.destroy();
  }
});

describe('MachDiamondsPass (WebGPU browser, ?flags=mach-diamonds)', () => {
  it('renders supersonic shock-diamond plumes, animates across time, freezes cleanly under reducedMotion, and fast-skips vacuum/wrecked', async () => {
    const discovered = discoverPasses();
    expect(enabledPasses(discovered, new Set([flag])).some((e) => e.id === 'mach-diamonds')).toBe(
      true,
    );
    expect(MACH_DIAMONDS_PASS_ORDER).toBe(PASS_ORDER.clouds + 115);

    const pass = createMachDiamondsPass() as MachDiamondsPass;
    pass.setTerrainSampler(flatGroundSampler);

    const view = new FakeView();
    view.set(
      {
        ts0: 120,
        s: 16.0,
        u: 0,
        h: 62.0,
        yaw: 0,
        pitch: 0.14,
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
        { id: 'md-test-shared-host', module: { default: () => sharedColorHostPass() } },
        { id: 'mach-diamonds', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(makeRing());

    const gpuErrors: string[] = [];
    await renderer.start();
    const device = renderer.device;
    device?.pushErrorScope('validation');

    try {
      // 1. Live luminous supersonic plumes visible in sky.
      const frameA = await captureFrame(renderer);
      const rgbA = sumRgb(frameA.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastPlumeCount).toBeGreaterThan(2);
      expect(pass.lastCoalesced).toBe(true);
      expect(rgbA.sum).toBeGreaterThan(500);
      // Cerulean / violet plasma skews brighter in B/R than shadow green floor or strong blue-white core.
      expect(rgbA.b).toBeGreaterThan(rgbA.g * 0.7);

      // 2. Real supersonic motion across +0.3s (warm ground cache = 0 probes!).
      view.set({ timeS: 2.3 }, true);
      const frameB = await captureFrame(renderer);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastProbes).toBe(0);
      expect(diffPixels(frameA.rgba, frameB.rgba)).toBeGreaterThan(25);

      // 3. Exact 0-px reducedMotion freeze across +24s.
      pass.setReducedMotion(true);
      view.set({ timeS: 4.0 }, true);
      const rmA = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(500);
      view.set({ timeS: 28.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);
      pass.setReducedMotion(false);

      // 4. Vacuum & wrecked fast-skips -> 0 draws, 0 px.
      renderer.setRing(makeRing({ atmosphere: { density: 0, tintRGB: [0.5, 0.7, 1], haze: 0 } }));
      const vacFrame = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('vacuum');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(vacFrame.rgba).sum).toBe(0);

      renderer.setRing(makeRing({ condition: 'wrecked' }));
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

  it('respects O-Neill Option B glass window strip exclusion and cylinder ceiling fast-skip', async () => {
    const cylPass = createMachDiamondsPass() as MachDiamondsPass;
    cylPass.setTerrainSampler(flatGroundSampler);

    const cyl = makeRing({
      ends: 'caps',
      bands: 3,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    });
    // Window band for bands=3 sits around sNorm ~ 1.75 / 3 (centered away from land strips > 520 m range).
    const winS = cyl.circumferenceM * (1.75 / 3);
    const winTs0 = Math.floor(winS / TILE_BASE_M);
    const winSOff = winS - winTs0 * TILE_BASE_M;

    const cylView = new FakeView();
    cylView.set(
      {
        ts0: winTs0,
        s: winSOff,
        u: 0,
        h: 62.0,
        yaw: 0,
        pitch: 0.14,
        fovRad: Math.PI / 3,
        timeS: 2.5,
      },
      true,
    );
    const cylRenderer = new Renderer({
      size: { width: 320, height: 180 },
      view: cylView,
      flags: new Set([flag]),
      passes: [{ id: 'mach-diamonds', module: { default: () => cylPass, flag } }],
      quality: 'high',
    });
    renderers.push(cylRenderer);
    cylRenderer.setRing(cyl);
    await cylRenderer.start();
    const cylDev = cylRenderer.device;
    cylDev?.pushErrorScope('validation');
    try {
      const winFrame = await captureFrame(cylRenderer);
      expect(cylPass.lastSkipReason).toBe('no-plumes');
      expect(cylPass.lastDrawCalls).toBe(0);
      expect(sumRgb(winFrame.rgba).sum).toBe(0);

      // Above cylinder ceiling fast-skips cleanly.
      cylView.set({ ts0: 0, s: 100, h: cyl.radiusM * 0.95 }, true);
      const ceilFrame = await captureFrame(cylRenderer);
      expect(cylPass.lastSkipReason).toBe('above-ceiling');
      expect(cylPass.lastDrawCalls).toBe(0);
      expect(sumRgb(ceilFrame.rgba).sum).toBe(0);
    } finally {
      const err = await cylDev?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const pass = createMachDiamondsPass() as MachDiamondsPass;
    pass.setTerrainSampler(flatGroundSampler);
    const view = new FakeView();
    view.set(
      { ts0: 120, s: 16.0, u: 0, h: 62.0, yaw: 0, pitch: 0.14, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'mach-diamonds', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(makeRing());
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
        `[mach-diamonds] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, plumes=${pass.lastPlumeCount}, cacheHit=${pass.lastCacheHit}, probes=${pass.lastProbes}, software=${isSoftware}, cap=${capMs} ms`,
      );

      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastPlumeCount).toBeGreaterThan(0);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastProbes).toBe(0);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
