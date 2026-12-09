import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createShadowTugsPass, {
  buildShadowTugsShaderWgsl,
  flag,
  type ShadowTugsPass,
} from './pass.ts';
import { SHADOW_TUGS_CYLINDER_CEILING_FRAC, SHADOW_TUGS_PASS_ORDER } from './placement.ts';

function makeRing(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 0x53484457n,
    condition: 'pristine',
    ...overrides,
  };
}

function sumRgb(rgba: Uint8Array): { sum: number; r: number; g: number; b: number } {
  let sum = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const rv = rgba[i] ?? 0;
    const gv = rgba[i + 1] ?? 0;
    const bv = rgba[i + 2] ?? 0;
    r += rv;
    g += gv;
    b += bv;
    sum += rv + gv + bv;
  }
  return { sum, r, g, b };
}

function diffPixels(a: Uint8Array, b: Uint8Array, threshold = 3): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
    const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (dr > threshold || dg > threshold || db > threshold) diff++;
  }
  return diff;
}

function sharedHostPass(depthClear = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const code = `
@vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  var p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
  return vec4<f32>(p[vid], ${depthClear.toFixed(2)}, 1.0);
}
@fragment fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(0.0, 0.0, 0.0, 1.0);
}`;
  return {
    name: 'st-test-host',
    order: PASS_ORDER.clouds,
    async init(device) {
      const mod = device.createShaderModule({ label: 'st-test-host', code });
      pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
        primitive: { topology: 'triangle-list' },
      });
    },
    setRing() {},
    encode(ctx) {
      const hifi = ctx as HifiFrameContext;
      if (hifi.sharedColorPass?.encoder && pipeline) {
        hifi.sharedColorPass.encoder.setPipeline(pipeline);
        hifi.sharedColorPass.encoder.draw(3);
        return;
      }
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: depthClear,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('ShadowTugsPass (WebGPU browser, ?flags=shadow-tugs)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('compiles both f32 & f16 WGSL variants cleanly, renders animated tugs & cyan ion plumes vs 0-px reducedMotion freeze, and skips inactive/wrecked', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'shadow-tugs')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'shadow-tugs')).toBe(true);
    expect(SHADOW_TUGS_PASS_ORDER).toBe(PASS_ORDER.clouds + 108);

    const pass = createShadowTugsPass() as ShadowTugsPass;
    const view = new FakeView();
    view.set(
      { ts0: 20, s: 120, u: 0, h: 90, yaw: 0, pitch: 0.24, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );

    const renderer = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'st-test-host', module: { default: () => sharedHostPass(0.0) } },
        { id: 'shadow-tugs', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(makeRing());

    const gpuErrors: string[] = [];
    await renderer.start();
    const device = renderer.device;
    expect(device).toBeTruthy();

    if (device) {
      // Compile both pure f32 fallback and conditional f16 variant explicitly with getCompilationInfo.
      for (const useF16 of device.features?.has('shader-f16') ? [false, true] : [false]) {
        const mod = device.createShaderModule({
          label: useF16 ? 'shadow-tugs-compile-f16' : 'shadow-tugs-compile-f32',
          code: buildShadowTugsShaderWgsl(useF16),
        });
        const info = await mod.getCompilationInfo();
        const errs = info.messages.filter((m) => m.type === 'error');
        expect(errs).toEqual([]);
      }
    }

    device?.pushErrorScope('validation');
    try {
      const frameA = await captureFrame(renderer);
      const statsA = sumRgb(frameA.rgba);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastTugCount).toBeGreaterThan(0);
      expect(pass.lastCoalesced).toBe(true);
      expect(statsA.sum).toBeGreaterThan(200);
      expect(statsA.b + statsA.g).toBeGreaterThan(100);

      // Motion / ion thruster pulse across +2.4 s -> warm cache hit = 0 scans, visible animation.
      view.set({ timeS: 4.4 }, true);
      const frameB = await captureFrame(renderer);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastScannedCells).toBe(0);
      expect(diffPixels(frameA.rgba, frameB.rgba)).toBeGreaterThan(15);

      // Exact 0-px reducedMotion freeze across +30 s.
      pass.setReducedMotion(true);
      view.set({ timeS: 5.0 }, true);
      const rmA = await captureFrame(renderer);
      expect(sumRgb(rmA.rgba).sum).toBeGreaterThan(200);
      view.set({ timeS: 35.0 }, true);
      const rmB = await captureFrame(renderer);
      expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);

      // Fast-skips inactive & wrecked cleanly.
      pass.setActive(false);
      const inactive = await captureFrame(renderer);
      expect(pass.lastSkipReason).toBe('inactive');
      expect(pass.lastDrawCalls).toBe(0);
      expect(sumRgb(inactive.rgba).sum).toBe(0);
      pass.setActive(true);
      pass.setReducedMotion(false);

      renderer.setRing(makeRing({ condition: 'wrecked' }));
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

  it('respects reversed-Z occlusion and O-Neill cylinder ceiling + Option B window-strip exclusion', async () => {
    const occPass = createShadowTugsPass() as ShadowTugsPass;
    const occView = new FakeView();
    occView.set(
      { ts0: 20, s: 120, u: 0, h: 90, yaw: 0, pitch: 0.24, fovRad: Math.PI / 3, timeS: 3.0 },
      true,
    );
    const occRenderer = new Renderer({
      size: { width: 256, height: 144 },
      view: occView,
      flags: new Set([flag]),
      passes: [
        { id: 'st-test-occluder', module: { default: () => sharedHostPass(0.5) } },
        { id: 'shadow-tugs', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(makeRing());
    await occRenderer.start();
    const occDev = occRenderer.device;
    occDev?.pushErrorScope('validation');
    try {
      const occFrame = await captureFrame(occRenderer);
      expect(occPass.lastDrawCalls).toBe(1);
      expect(occPass.lastTugCount).toBeGreaterThan(0);
      expect(sumRgb(occFrame.rgba).sum).toBe(0);
    } finally {
      const err = await occDev?.popErrorScope();
      expect(err).toBeNull();
    }

    const cyl = makeRing({
      ends: 'caps',
      bands: 6,
      radiusM: 3260,
      circumferenceM: 20_480,
      widthM: 8000,
    });
    const landCenterS = cyl.circumferenceM * (0.25 / 3);
    const ts0 = Math.floor(landCenterS / TILE_BASE_M);
    const s = landCenterS - ts0 * TILE_BASE_M;

    const cylPass = createShadowTugsPass() as ShadowTugsPass;
    const cylView = new FakeView();
    cylView.set(
      {
        ts0,
        s,
        u: -1500,
        h: 60,
        yaw: Math.PI * 0.5,
        pitch: 0.35,
        fovRad: Math.PI / 3,
        timeS: 4.0,
      },
      true,
    );
    const cylRenderer = new Renderer({
      size: { width: 320, height: 180 },
      view: cylView,
      flags: new Set([flag]),
      passes: [{ id: 'shadow-tugs', module: { default: () => cylPass, flag } }],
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
      expect(cylPass.lastTugCount).toBeGreaterThan(0);
      expect(cylPass.lastCeilingAltM).toBeLessThanOrEqual(
        cyl.radiusM * SHADOW_TUGS_CYLINDER_CEILING_FRAC + 1e-3,
      );
      expect(sumRgb(cylFrame.rgba).sum).toBeGreaterThan(80);
    } finally {
      const err = await cylDev?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('meets 1080p high real-GPU frame encode budget with 0 validation errors', async () => {
    const pass = createShadowTugsPass() as ShadowTugsPass;
    const view = new FakeView();
    view.set(
      { ts0: 20, s: 120, u: 0, h: 90, yaw: 0, pitch: 0.24, fovRad: Math.PI / 3, timeS: 2.0 },
      true,
    );
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'shadow-tugs', module: { default: () => pass, flag } }],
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

      // Hardware budget target 0.25 ms; 10x CI guard (2.5 ms) on real hardware per AGENTS.md rule 9.
      const capMs = isSoftware ? 50.0 : 2.5;
      console.info(
        `[shadow-tugs] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(3)} ms, f16=${pass.usedF16}, tugs=${pass.lastTugCount}, cacheHit=${pass.lastCacheHit}, scanned=${pass.lastScannedCells}, software=${isSoftware}, cap=${capMs} ms`,
      );
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastTugCount).toBeGreaterThan(0);
      expect(pass.lastCacheHit).toBe(true);
      expect(pass.lastScannedCells).toBe(0);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
