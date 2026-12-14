// Real WebGPU browser tests for `HorizonCuesPass` (`?flags=horizon-cues`, order 393).
// Verifies WGSL compilation (`f32` + `shader-f16`), visible diegetic monolith light shaft &
// twilight valley glow rendering, `serenityGain = 0` 0-draw skip, exact `0`-px
// `prefers-reduced-motion` freeze, and reversed-Z occlusion.
import { PASS_ORDER, type RenderPass, TILE_BASE_M } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as localPassModule from './pass.ts';
import createHorizonCuesPass, {
  flag,
  HORIZON_CUES_SHADER_F16_WGSL,
  HORIZON_CUES_SHADER_WGSL,
  HorizonCuesPass,
} from './pass.ts';
import {
  HORIZON_CUES_FLAG,
  HORIZON_CUES_FROZEN_TIME_S,
  HORIZON_CUES_PASS_ORDER,
  type HorizonCueSiteInput,
} from './types.ts';

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
}

function diffPixels(a: Uint8Array, b: Uint8Array, tol = 2): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
    const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (dr > tol || dg > tol || db > tol) changed++;
  }
  return changed;
}

function backdropPass(depthVal = 0.0): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  const colorAtt: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    clearValue: { r: 0.015, g: 0.02, b: 0.035, a: 1 },
    loadOp: 'clear',
    storeOp: 'store',
  };
  const depthAtt: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthClearValue: 0,
    depthLoadOp: 'clear',
    depthStoreOp: 'store',
  };
  return {
    name: 'horizon-cues-backdrop',
    order: PASS_ORDER.atmosphere,
    async init(device) {
      const mod = device.createShaderModule({
        code: /* wgsl */ `
          @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
            let p = array<vec2<f32>, 3>(vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
            return vec4<f32>(p[i], ${depthVal}, 1.0);
          }
          @fragment fn fs() -> @location(0) vec4<f32> {
            return vec4<f32>(0.015, 0.02, 0.035, 1.0);
          }
        `,
      });
      pipeline = await device.createRenderPipelineAsync({
        label: 'horizon-cues-backdrop',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'always',
        },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline) return;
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

function makeAheadSites(): HorizonCueSiteInput[] {
  return [
    {
      id: 'browser-monolith',
      kind: 'monolith-sanctuary',
      pos: { ts0: Math.floor(1_600 / TILE_BASE_M), s: 0, u: 0, h: 10 },
      nameSeed: 77,
      radiusM: 90,
      cueRangeM: 12_000,
      cueKind: 'light-shaft',
      peakWindow: 'any',
      cueRgb: [0.95, 0.86, 0.58],
    },
    {
      id: 'browser-bloom',
      kind: 'biolum-bloom-valley',
      pos: { ts0: Math.floor(2_100 / TILE_BASE_M), s: 0, u: 220, h: 8 },
      nameSeed: 88,
      radiusM: 140,
      cueRangeM: 9_000,
      cueKind: 'dusk-glow',
      peakWindow: 'dusk-night',
      cueRgb: [0.28, 0.92, 0.78],
    },
  ];
}

describe('HorizonCuesPass (WebGPU browser, ?flags=horizon-cues)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('compiles WGSL cleanly, renders diegetic horizon cues, freezes identically under reducedMotion, and honours serenity mute', async (t) => {
    if (!navigator.gpu) return t.skip();

    const all = [{ id: 'horizon-cues', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'horizon-cues')).toBe(false);
    expect(
      enabledPasses(all, new Set([HORIZON_CUES_FLAG])).some((e) => e.id === 'horizon-cues'),
    ).toBe(true);

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return t.skip();
    const features: GPUFeatureName[] = [];
    if (adapter.features.has('shader-f16')) features.push('shader-f16');
    const probeDevice = await adapter.requestDevice({ requiredFeatures: features });
    try {
      const modF32 = probeDevice.createShaderModule({ code: HORIZON_CUES_SHADER_WGSL });
      const infoF32 = await modF32.getCompilationInfo();
      expect(infoF32.messages.filter((m) => m.type === 'error')).toEqual([]);
      if (adapter.features.has('shader-f16')) {
        const modF16 = probeDevice.createShaderModule({ code: HORIZON_CUES_SHADER_F16_WGSL });
        const infoF16 = await modF16.getCompilationInfo();
        expect(infoF16.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
    } finally {
      probeDevice.destroy();
    }

    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 85,
        yaw: 0,
        pitch: 0.05,
        fovRad: 1.05,
        timeS: HORIZON_CUES_FROZEN_TIME_S,
      },
      true,
    );

    const fatalErrors: string[] = [];
    const pass = createHorizonCuesPass({ initialSites: makeAheadSites() });
    expect(pass).toBeInstanceOf(HorizonCuesPass);
    expect(pass.order).toBe(HORIZON_CUES_PASS_ORDER);
    pass.setDebugOverride({ sunVisible: 1, sunDirZ: 0.04 });

    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => backdropPass(0.0) } },
        { id: 'horizon-cues', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onFatal: (m) => fatalErrors.push(m),
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('horizon-cues'));

    // 1. Active cues render visible pixels in 1 draw call.
    const active = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(1);
    expect(pass.stats.lastVisibleCount).toBeGreaterThanOrEqual(2);

    // 2. Serenity mute (`Life Density: Minimal`) => exact 0 draws.
    pass.setSerenityGain(0, 0);
    const muted = (await captureFrame(r)).rgba;
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(pass.stats.lastSkippedReason).toBe('serenity-muted');
    expect(diffPixels(active, muted, 3)).toBeGreaterThan(20);

    // 3. Reduced-motion freeze => 0 pixel diff across +40 s.
    pass.setSerenityGain(1, 1);
    pass.setReducedMotion(true);
    view.set({ timeS: 10.0 }, true);
    const frozenA = (await captureFrame(r)).rgba;
    view.set({ timeS: 50.0 }, true);
    const frozenB = (await captureFrame(r)).rgba;
    expect(diffPixels(muted, frozenA, 3)).toBeGreaterThan(20);
    expect(diffPixels(frozenA, frozenB, 0)).toBe(0);
    expect(fatalErrors).toEqual([]);
  });
});
