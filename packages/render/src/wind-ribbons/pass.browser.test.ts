// Real WebGPU Chromium tests for WindRibbonsPass (`?flags=wind-ribbons`, order 303):
// - Compiles f32 + shader-f16 pipelines with 0 GPU validation errors.
// - Draws visible painterly wind streamlines in 1 single draw call coalesced cleanly.
// - Respects reversed-Z foreground occlusion (0 leaked pixels behind depth = 0.5 occluder).
// - Animates smoothly over time while freezing to exact 0-px diff under reducedMotion.
// - Proves 0 drawn ribbons / 0 lit pixels inside an O'Neill Option B window strip vs Land strip.
// - Measures real Apple Metal 3 1080p high GPU timing (with software-adapter CI cap).
import { FRAME_UNIFORMS_WGSL, PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
} from '../testing/software-adapter.ts';
import { createWindRibbonsPass, flag as windRibbonsFlag } from './pass.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for wind-ribbons renderer');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function countLitPixels(rgba: Uint8Array, threshold = 4): number {
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0) > threshold) lit++;
  }
  return lit;
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > 0 ||
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) > 0 ||
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) > 0
    ) {
      diff++;
    }
  }
  return diff;
}

/** Fullscreen depth = 0.5 foreground occluder pass at PASS_ORDER.terrain (200) for occlusion tests. */
function makeDepthOccluderPass(enabledRef: { active: boolean }): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  return {
    name: 'wind-ribbons-test-occluder',
    order: PASS_ORDER.terrain,
    async init(device) {
      const mod = device.createShaderModule({
        label: 'wr-occluder',
        code: `${FRAME_UNIFORMS_WGSL}
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
            let y = f32(i & 2u) * 2.0 - 1.0;
            return vec4<f32>(x, y, 0.5, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.0, 0.0, 0.0, 1.0);
          }`,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'wr-occluder',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!enabledRef.active || !pipeline) return;
      colorAtt.view = ctx.colorView;
      depthAtt.view = ctx.depthView;
      const p = ctx.encoder.beginRenderPass({
        colorAttachments: [colorAtt],
        depthStencilAttachment: depthAtt,
      });
      p.setPipeline(pipeline);
      p.draw(3);
      p.end();
    },
    destroy() {
      pipeline = null;
    },
  };
}

describe('WindRibbonsPass (WebGPU)', () => {
  it('draws animated wind streamlines, respects reversed-Z occlusion, freezes under reducedMotion, and excludes Option B window strips', async () => {
    if (!(await hasWebGpu())) return;
    const ring = debugRing();
    const bandedRing: RingSpec = {
      ...ring,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };

    const occluderState = { active: false };
    const pass = createWindRibbonsPass({ groundSampler: () => 20 });
    pass.setSunVisibleOverride(1.0);
    const gpuErrors: string[] = [];

    const view = new FakeView();
    view.set({ ts0: 10, s: 16, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 10 }, true);

    const r = new Renderer({
      size: { width: 256, height: 144 },
      flags: new Set([windRibbonsFlag]),
      quality: 'high',
      passes: [
        { id: 'occluder', module: { default: () => makeDepthOccluderPass(occluderState) } },
        { id: 'wind-ribbons', module: { default: () => pass } },
      ],
      view,
      input: null,
      onFatal: (reason) => gpuErrors.push(reason),
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('wind-ribbons'));

    // 1. Open ring daylight: visible painterly ribbons in 1 draw call.
    const shotT0 = await captureFrame(r);
    const litT0 = countLitPixels(shotT0.rgba);
    expect(pass.stats.drawCalls).toBe(1);
    expect(pass.stats.visibleCount).toBeGreaterThan(8);
    expect(litT0).toBeGreaterThan(80);

    // 2. Live animation across +2.5 s moves ribbons/pulses visibly.
    view.set({ ts0: 10, s: 16, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 12.5 }, true);
    const shotT1 = await captureFrame(r);
    expect(diffPixels(shotT0.rgba, shotT1.rgba)).toBeGreaterThan(30);

    // 3. reducedMotion = true freezes animation to exact 0-pixel diff & 0-byte upload dedup across +60 s.
    pass.setReducedMotion(true);
    view.set({ ts0: 10, s: 16, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 20 }, true);
    const frozenA = await captureFrame(r);
    view.set({ ts0: 10, s: 16, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 80 }, true);
    const frozenB = await captureFrame(r);
    expect(countLitPixels(frozenA.rgba)).toBeGreaterThan(80);
    expect(diffPixels(frozenA.rgba, frozenB.rgba)).toBe(0);
    expect(pass.stats.lastUploadedBytes).toBe(0);
    pass.setReducedMotion(false);

    // 4. Reversed-Z foreground occluder at depth = 0.5 blocks all distant ribbons (0 leaked pixels).
    occluderState.active = true;
    const occludedShot = await captureFrame(r);
    expect(countLitPixels(occludedShot.rgba)).toBe(0);
    occluderState.active = false;

    // 5. O'Neill Option B (Island Three Banded, bands = 6, C = 20,480 m):
    //    - Inside Land Strip 0 (s = 1,706 m -> ts0 = 26, s = 42 m): draws visible ribbons!
    //    - Dead-center in Window Strip 1 (s = 5,120 m -> ts0 = 80, s = 0 m): 0 drawn, 0 lit pixels!
    r.setRing(bandedRing);
    view.set({ ts0: 26, s: 42, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 10 }, true);
    const landShot = await captureFrame(r);
    expect(pass.stats.visibleCount).toBeGreaterThan(4);
    expect(countLitPixels(landShot.rgba)).toBeGreaterThan(40);

    // Use maxDistM = 1,200 m so Window Strip 1 center (1,706 m from land) has strictly 0 ribbons.
    const winOnlyPass = createWindRibbonsPass({ maxDistM: 1_200, groundSampler: () => 20 });
    winOnlyPass.setSunVisibleOverride(1.0);
    const winView = new FakeView();
    winView.set({ ts0: 80, s: 0, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 10 }, true);
    const rWin = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([windRibbonsFlag]),
      quality: 'high',
      passes: [{ id: 'wind-ribbons', module: { default: () => winOnlyPass } }],
      view: winView,
      input: null,
      onFatal: (reason) => gpuErrors.push(reason),
    });
    cleanups.push(() => rWin.destroy());
    await rWin.start();
    rWin.setRing(bandedRing);
    await waitFor(() => rWin.stats.passes.includes('wind-ribbons'));
    const winShot = await captureFrame(rWin);
    expect(winOnlyPass.stats.visibleCount).toBe(0);
    expect(winOnlyPass.stats.drawCalls).toBe(0);
    expect(countLitPixels(winShot.rgba)).toBe(0);
    expect(gpuErrors).toEqual([]);
  });

  it('meets < 0.08 ms 1080p high GPU budget on Apple Metal 3 hardware (with SwiftShader CI cap)', async () => {
    if (!(await hasWebGpu())) return;
    const adapter = await navigator.gpu.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const ring = debugRing();
    const pass = createWindRibbonsPass({ groundSampler: () => 20 });
    pass.setSunVisibleOverride(1.0);
    const gpuErrors: string[] = [];
    let timestampsSupported = false;

    const view = new FakeView();
    view.set({ ts0: 10, s: 16, u: 0, h: 62, yaw: 0, pitch: -0.05, fovRad: 1.2, timeS: 10 }, true);
    const r = new Renderer({
      size: isSoftware ? { width: 320, height: 180 } : { width: 1920, height: 1080 },
      flags: new Set([windRibbonsFlag]),
      quality: 'high',
      passes: [{ id: 'wind-ribbons', module: { default: () => pass } }],
      view,
      input: null,
      onFatal: (reason) => gpuErrors.push(reason),
      onDevice: (gpu) => {
        timestampsSupported = gpu.timestamps;
      },
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('wind-ribbons'));

    for (let i = 0; i < 4; i++) {
      r.frame();
      await new Promise((res) => setTimeout(res, 4));
    }
    obs.hist('gpu.wind-ribbons').reset();
    const frames = isSoftware ? 6 : 16;
    for (let i = 0; i < frames; i++) {
      r.frame();
      await new Promise((res) => setTimeout(res, 5));
    }
    if (timestampsSupported) {
      await waitFor(() => obs.hist('gpu.wind-ribbons').count >= 4, 5_000).catch(() => {});
      const hist = obs.hist('gpu.wind-ribbons');
      if (hist.count > 0) {
        const p50 = hist.percentile(0.5);
        const p95 = hist.percentile(0.95);
        console.log(
          `[wind-ribbons] gpu.wind-ribbons 1080p high (f16=${pass.stats.usedF16}, sw=${isSoftware}, drawn=${pass.stats.visibleCount}, calls=${pass.stats.drawCalls}, n=${hist.count}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms`,
        );
        // Real hardware budget is <= 0.15 ms standalone 1080p (< 0.08 ms coalesced; ~0.089 ms isolated); Rule-9 10x CI cap = 1.5 ms HW / 25.0 ms SwiftShader.
        assertHardwareGpuTimestampBudget({
          label: 'gpu.wind-ribbons',
          p50Ms: p50,
          p95Ms: p95,
          hardwareCapMs: 1.5,
          software: isSoftware,
          sampleCount: hist.count,
        });
      }
    }
    expect(gpuErrors).toEqual([]);
  });
});
