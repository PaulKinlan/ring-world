import type { RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createSunShafts, { flag, type SunShaftsPass } from './pass.ts';

function sumChannels(rgba: Uint8Array) {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
  }
  return { r, g, b, total: r + g + b };
}

/**
 * Writes a deterministic reversed-Z depth silhouette:
 * - `'ridge'`: alternating mountain peaks/notches across the bottom half of the screen
 *   so golden crepuscular shafts stream through the valley gaps past the ridge silhouettes.
 * - `'solid-wall'`: opaque wall (`depth = 0.5`) across the entire viewport blocking all sunlight.
 */
function makeDepthSilhouettePass(mode: { current: 'ridge' | 'solid-wall' }): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  return {
    name: 'test-depth-silhouette',
    order: 200,
    async init(device) {
      const code = /* wgsl */ `
        @vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
          var pos = array<vec2<f32>, 3>(
            vec2<f32>(-1.0, -1.0),
            vec2<f32>(3.0, -1.0),
            vec2<f32>(-1.0, 3.0),
          );
          return vec4<f32>(pos[min(vid, 2u)], 0.5, 1.0);
        }
        @fragment fn fs(@builtin(position) p: vec4<f32>) -> @location(0) vec4<f32> {
          // Draw a jagged mountain ridge silhouette across the lower half with open valley notches.
          let ridgeY = 46.0 + 14.0 * sin(p.x * 0.14);
          if (p.y < ridgeY) {
            discard;
          }
          return vec4<f32>(0.0, 0.0, 0.0, 1.0);
        }
      `;
      const mod = device.createShaderModule({ label: 'test-ridge', code });
      pipeline = device.createRenderPipeline({
        label: 'test-ridge',
        layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (mode.current === 'solid-wall') {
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
        return;
      }
      if (!pipeline) return;
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.setPipeline(pipeline);
      rp.draw(3);
      rp.end();
    },
    destroy() {
      pipeline = null;
    },
  };
}

describe('SunShaftsPass (WebGPU, ?flags=sun-shafts)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('streams golden crepuscular shafts past mountain silhouettes, blocks on solid wall, skips behind-camera, and freezes under reducedMotion', async () => {
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 100 }, true);

    const mode: { current: 'ridge' | 'solid-wall' } = { current: 'ridge' };
    const pass = createSunShafts() as SunShaftsPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-silhouette', module: { default: () => makeDepthSilhouettePass(mode) } },
        { id: 'sun-shafts', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Golden dawn sun just above the jagged ridge silhouette (+x, sunZ = 0.16):
    //    warm golden-amber crepuscular rays stream cleanly across the silhouetted valley.
    pass.setDebugOverride({ sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 });
    const ridgeFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    const ridgeSums = sumChannels(ridgeFrame.rgba);
    expect(ridgeSums.total).toBeGreaterThan(2_000);
    expect(ridgeSums.r).toBeGreaterThan(ridgeSums.g);
    expect(ridgeSums.g).toBeGreaterThan(ridgeSums.b);

    // 2. Solid opaque wall occluding the whole viewport blocks all shafts completely (`0` energy).
    mode.current = 'solid-wall';
    const wallFrame = await captureFrame(r);
    expect(sumChannels(wallFrame.rgba).total).toBe(0);

    // 3. Behind-camera sun fast-skips with 0 draws and 0 energy.
    mode.current = 'ridge';
    view.set(
      { ts0: 0, s: 0, u: 0, h: 12, yaw: Math.PI, pitch: 0.14, fovRad: 1.1, timeS: 100 },
      true,
    );
    const behindFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('behind-camera');
    expect(sumChannels(behindFrame.rgba).total).toBe(0);

    // 4. reducedMotion freezes temporal IGN dither to exact 0-byte diff & 0-byte uniform dedup across frames.
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: 0.14, fovRad: 1.1, timeS: 100 }, true);
    pass.setReducedMotion(true);
    const rm1 = (await captureFrame(r)).rgba;
    const rm2 = (await captureFrame(r)).rgba;
    let rmDiff = 0;
    for (let i = 0; i < rm1.length; i++) {
      if (rm1[i] !== rm2[i]) rmDiff++;
    }
    expect(rmDiff).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // 5. High-resolution 1080p warm frame CPU/GPU encode stays well within budget with 0 GPU validation errors.
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sun-shafts', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const dev = r1080.device;
    dev?.pushErrorScope('validation');
    try {
      pass.setReducedMotion(false);
      pass.setDebugOverride({ sunDirLocal: [0.987, 0, 0.16], sunVisible: 0.9 });
      r1080.frame();
      await dev?.queue.onSubmittedWorkDone();
      const n = isSoftware ? 1 : 4;
      const m = await measureBudget(
        () => {
          for (let i = 0; i < n; i++) r1080.frame();
        },
        isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : undefined,
      );
      await dev?.queue.onSubmittedWorkDone();
      const frameMs = m.normalisedMs / n;
      const capMs = isSoftware ? 50 : 5;
      console.log(
        `[sun-shafts] 1080p warm frame CPU ${frameMs.toFixed(3)} ms (raw=${(m.ms / n).toFixed(3)} ms, f16=${pass.usingF16}, sw=${isSoftware}, ridgeRGB=${ridgeSums.r}/${ridgeSums.g}/${ridgeSums.b})`,
      );
      expect(frameMs).toBeLessThan(capMs);
    } finally {
      const err = await dev?.popErrorScope();
      expect(err).toBeNull();
    }
  });
});
