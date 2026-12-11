// Real WebGPU tests for `SignalFiresPass` (#4925): the shader compiles, fires put light on
// screen, nearer geometry hides them, and a ring of 2,000 fires stays cheap.
import {
  FRAME_UNIFORMS_WGSL,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  assertHardwareGpuTimestampBudget,
  isSoftwareWebGpuAdapter,
  tierForAdapter,
} from '../testing/software-adapter.ts';
import createSignalFiresPass, { flag, type SignalFiresPass } from './pass.ts';
import type { SignalFireRenderInput } from './types.ts';

const GROUND_PLANE_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@vertex
fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  // Large flat dark ground slab at camera-relative z = -2.0 (h = 0 when camH = 2.0).
  var x: f32 = 2.0;
  var y: f32 = -20.0;
  switch vid {
    case 0u: { x = 1.0; y = -22.0; }
    case 1u: { x = 35.0; y = -22.0; }
    case 2u: { x = 35.0; y = 22.0; }
    case 3u: { x = 1.0; y = -22.0; }
    case 4u: { x = 35.0; y = 22.0; }
    default: { x = 1.0; y = 22.0; }
  }
  return frame.viewProj * vec4<f32>(x, y, -2.0, 1.0);
}
@fragment
fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(0.004, 0.004, 0.005, 1.0);
}
`;

function opaqueGroundSlab(): RenderPass {
  let pipeline: GPURenderPipeline | null = null;
  let layout: GPUBindGroupLayout | null = null;
  let bg: GPUBindGroup | null = null;
  let boundBuf: GPUBuffer | null = null;
  return {
    name: 'test-ground-slab',
    order: 200,
    async init(device) {
      layout = device.createBindGroupLayout({
        entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
      });
      const mod = device.createShaderModule({ code: GROUND_PLANE_WGSL });
      pipeline = await device.createRenderPipelineAsync({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      });
    },
    setRing() {},
    encode(ctx) {
      if (!pipeline || !layout || !ctx.frameUniforms) return;
      if (!bg || boundBuf !== ctx.frameUniforms) {
        bg = ctx.device.createBindGroup({
          layout,
          entries: [{ binding: 0, resource: { buffer: ctx.frameUniforms } }],
        });
        boundBuf = ctx.frameUniforms;
      }
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: ctx.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, bg);
      rp.draw(6);
      rp.end();
    },
    destroy() {
      pipeline = null;
      layout = null;
      bg = null;
      boundBuf = null;
    },
  };
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function onRing(ring: RingSpec, sNorm: number, u = 0): SignalFireRenderInput {
  const absS = sNorm * ring.circumferenceM;
  const ts0 = Math.floor(absS / TILE_BASE_M);
  return { pos: { ts0, s: absS - ts0 * TILE_BASE_M, u, h: 0 } };
}

function occluder(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      ctx.encoder
        .beginRenderPass({
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: {
            view: ctx.depthView,
            depthClearValue: 0.99,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
    },
    destroy() {},
  };
}

describe('SignalFiresPass (WebGPU, ?flags=signal-fires)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  // Looking along +s and up 0.35 rad: the arch 0.7 rad round the ring is in the middle of
  // the picture (its elevation is half its angle).
  function lookingAlongTheRing(pitch = 0.35): FakeView {
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch, fovRad: 1.15, timeS: 12 }, true);
    return view;
  }
  const ARCH = 0.7 / (2 * Math.PI);

  async function start(
    pass: SignalFiresPass,
    extra: RenderPass[] = [],
    size = { width: 160, height: 90 },
    pitch = 0.35,
  ): Promise<Renderer> {
    const r = new Renderer({
      size,
      view: lookingAlongTheRing(pitch),
      flags: new Set([flag]),
      passes: [
        ...extra.map((p) => ({ id: p.name, module: { default: () => p } })),
        { id: 'signal-fires', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();
    return r;
  }

  it('draws nothing without fires, and a far fire puts warm light on the arch', async () => {
    const ring = debugRing();
    const pass = createSignalFiresPass() as SignalFiresPass;
    const r = await start(pass);
    const empty = await captureFrame(r);
    expect(pass.lastFarCount).toBe(0);
    expect(sumRgb(empty.rgba)).toBe(0);

    pass.setFires([], [onRing(ring, ARCH)]);
    const lit = await captureFrame(r);
    expect(pass.lastFarCount).toBe(1);
    let red = 0;
    let blue = 0;
    for (let i = 0; i < lit.rgba.length; i += 4) {
      red += lit.rgba[i] ?? 0;
      blue += lit.rgba[i + 2] ?? 0;
    }
    expect(red).toBeGreaterThan(20);
    expect(red).toBeGreaterThan(blue * 1.5);
  }, 180_000);

  it('a fire behind nearer ground is hidden', async () => {
    const ring = debugRing();
    const pass = createSignalFiresPass() as SignalFiresPass;
    pass.setFires([], [onRing(ring, ARCH)]);
    const r = await start(pass, [occluder()]);
    const frame = await captureFrame(r);
    expect(pass.lastFarCount).toBe(1);
    expect(sumRgb(frame.rgba)).toBe(0);
  }, 180_000);

  it('a near fire is drawn by the hearth effect', async () => {
    const pass = createSignalFiresPass() as SignalFiresPass;
    const r = await start(pass, [], { width: 160, height: 90 }, 0);
    pass.setFires([{ pos: { ts0: 0, s: 14, u: 0, h: 0 } }], []);
    const frame = await captureFrame(r);
    expect(pass.lastNearCount).toBe(1);
    expect(pass.lastFarCount).toBe(0);
    expect(sumRgb(frame.rgba)).toBeGreaterThan(50);
  }, 180_000);

  it('a near fire draws a sculpted flickering flame and illuminates surrounding opaque ground in warm light', async () => {
    const pass = createSignalFiresPass() as SignalFiresPass;
    const view = lookingAlongTheRing(-0.18);
    const r = new Renderer({
      size: { width: 192, height: 108 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-ground-slab', module: { default: () => opaqueGroundSlab() } },
        { id: 'signal-fires', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();

    const device = r.device;
    device?.pushErrorScope('validation');
    pass.setFires([{ pos: { ts0: 0, s: 10, u: 0, h: 0 }, strength: 1 }], []);

    // Measure warm ground flanking left/right of the flame billboard (x outside center third, lower half).
    const measureFlankGround = (rgba: Uint8Array) => {
      let red = 0;
      let blue = 0;
      let lit = 0;
      for (let y = 58; y < 106; y++) {
        for (let x = 16; x < 176; x++) {
          if (x >= 72 && x <= 120) continue; // skip the flame billboard column itself
          const idx = (y * 192 + x) * 4;
          const cr = rgba[idx] ?? 0;
          const cb = rgba[idx + 2] ?? 0;
          red += cr;
          blue += cb;
          if (cr > cb + 10) lit++;
        }
      }
      return { red, blue, lit };
    };

    pass.setFirelightEnabled(false);
    const withoutLight = await captureFrame(r);
    const darkFlank = measureFlankGround(withoutLight.rgba);

    pass.setFirelightEnabled(true);
    const withLight = await captureFrame(r);
    const warmFlank = measureFlankGround(withLight.rgba);
    expect(pass.lastNearCount).toBe(1);
    expect(pass.lastFirelightActive).toBe(true);
    expect(warmFlank.red).toBeGreaterThan(darkFlank.red + 5000);
    expect(warmFlank.red).toBeGreaterThan(warmFlank.blue * 2.0);
    expect(warmFlank.lit).toBeGreaterThan(250);

    // Laptop quality tier also renders warm firelight & flame cleanly.
    r.setQuality('low');
    const laptopFrame = await captureFrame(r);
    const laptopFlank = measureFlankGround(laptopFrame.rgba);
    expect(laptopFlank.lit).toBeGreaterThan(200);
    r.setQuality('high');

    // Reduced motion freezes both sculpted flame and ground firelight to exact 0-pixel delta.
    pass.setReducedMotion(true);
    view.set({ timeS: 12 }, true);
    const rm0 = await captureFrame(r);
    view.set({ timeS: 54 }, true);
    const rm1 = await captureFrame(r);
    let diff = 0;
    for (let i = 0; i < rm0.rgba.length; i += 4) {
      if (
        rm0.rgba[i] !== rm1.rgba[i] ||
        rm0.rgba[i + 1] !== rm1.rgba[i + 1] ||
        rm0.rgba[i + 2] !== rm1.rgba[i + 2]
      ) {
        diff++;
      }
    }
    expect(diff).toBe(0);
    pass.setReducedMotion(false);

    const err = await device?.popErrorScope();
    expect(err).toBeNull();
  }, 180_000);

  it('a ring of 2,000 fires and four near ones stays inside the frame budget', async () => {
    const ring = debugRing();
    const pass = createSignalFiresPass() as SignalFiresPass;
    const far: SignalFireRenderInput[] = [];
    for (let i = 0; i < 2_000; i++)
      far.push(onRing(ring, 0.01 + (0.98 * i) / 2_000, (i % 9) * 700));
    const near = [12, 20, 28, 36].map((s) => ({ pos: { ts0: 0, s, u: 2, h: 0 } }));
    let isSoftware = false;
    let timestampsSupported = false;
    let adapterRef: GPUAdapter | null = null;
    const r = new Renderer({
      size: { width: 1280, height: 720 },
      view: lookingAlongTheRing(0.35),
      flags: new Set([flag]),
      passes: [
        { id: 'test-ground-slab', module: { default: () => opaqueGroundSlab() } },
        { id: 'signal-fires', module: { default: () => pass, flag } },
      ],
      quality: 'high',
      onDevice: (gpu) => {
        adapterRef = gpu.adapter;
        isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
        timestampsSupported = gpu.timestamps;
      },
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    pass.setFires(near, far);
    await captureFrame(r);
    expect(pass.lastFarCount).toBeGreaterThan(1_000);
    expect(PASS_ORDER.clouds).toBeLessThan(pass.order);
    const m = await measureBudget(() => r.frame());
    console.info(
      `[render-signal-fires] frame CPU+submit with 4 near + ${pass.lastFarCount} far points: best=${m.ms.toFixed(3)} ms (${m.normalisedMs.toFixed(3)} ms norm, factor ${m.runnerFactor.toFixed(2)}); sw=${isSoftware}`,
    );
    expect(m.normalisedMs).toBeLessThan(3);

    if (timestampsSupported) {
      const tier = tierForAdapter(adapterRef, {
        hardware: {
          hero: { width: 2560, height: 1440, frames: 24 },
          laptop: { width: 1440, height: 810, frames: 24 },
        },
      });
      for (const [label, size, quality, frames, capMs] of [
        [
          '1440p high',
          { width: tier.hero.width, height: tier.hero.height },
          'high',
          tier.hero.frames,
          3.0,
        ],
        [
          '810p low',
          { width: tier.laptop.width, height: tier.laptop.height },
          'low',
          tier.laptop.frames,
          1.0,
        ],
      ] as const) {
        const bp = createSignalFiresPass() as SignalFiresPass;
        bp.setFires(near, far);
        const rb = new Renderer({
          size,
          view: lookingAlongTheRing(-0.12),
          flags: new Set([flag]),
          passes: [
            { id: 'test-ground-slab', module: { default: () => opaqueGroundSlab() } },
            { id: 'signal-fires', module: { default: () => bp, flag } },
          ],
          quality,
        });
        renderers.push(rb);
        rb.setRing(ring);
        await rb.start();
        for (let i = 0; i < 4; i++) {
          rb.frame(500 + i * 16.67);
          await rb.device?.queue.onSubmittedWorkDone();
        }
        const hist = obs.hist('gpu.signal-fires');
        hist.reset();
        for (let i = 0; i < frames; i++) {
          rb.frame(1000 + i * 16.67);
          await rb.device?.queue.onSubmittedWorkDone();
        }
        await new Promise((res) => setTimeout(res, 25));
        if (hist.count > 0) {
          const p50 = hist.percentile(0.5);
          const p95 = hist.percentile(0.95);
          console.info(
            `gpu.signal-fires ${label} (near=${bp.lastNearCount}, far=${bp.lastFarCount}, firelight=${bp.lastFirelightActive}): p50 = ${p50.toFixed(4)} ms, p95 = ${p95.toFixed(4)} ms (n=${hist.count})`,
          );
          // Hardware budget: ~0.11 ms marginal in coalesced sharedColorPass (~0.83-0.98 ms standalone
          // 1440p TBDR pass under single worker, up to ~2.3 ms under 4-worker GPU contention).
          assertHardwareGpuTimestampBudget({
            label: `gpu.signal-fires ${label}`,
            p50Ms: p50,
            p95Ms: p95,
            hardwareCapMs: capMs,
            software: isSoftware,
            sampleCount: hist.count,
          });
        }
      }
    }
  }, 180_000);
});
