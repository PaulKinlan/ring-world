// Real WebGPU tests for `SignalFiresPass` (#4925): the shader compiles, fires put light on
// screen, nearer geometry hides them, and a ring of 2,000 fires stays cheap.
import { PASS_ORDER, type RenderPass, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createSignalFiresPass, { flag, type SignalFiresPass } from './pass.ts';
import type { SignalFireRenderInput } from './types.ts';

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

  it('a ring of 2,000 fires and four near ones stays inside the frame budget', async () => {
    const ring = debugRing();
    const pass = createSignalFiresPass() as SignalFiresPass;
    const far: SignalFireRenderInput[] = [];
    for (let i = 0; i < 2_000; i++)
      far.push(onRing(ring, 0.01 + (0.98 * i) / 2_000, (i % 9) * 700));
    const near = [12, 20, 28, 36].map((s) => ({ pos: { ts0: 0, s, u: 2, h: 0 } }));
    const r = await start(pass, [], { width: 1280, height: 720 });
    pass.setFires(near, far);
    await captureFrame(r);
    expect(pass.lastFarCount).toBeGreaterThan(1_000);
    expect(PASS_ORDER.clouds).toBeLessThan(pass.order);
    const m = await measureBudget(() => r.frame());
    console.info(
      `[render-signal-fires] frame CPU+submit with 4 near + ${pass.lastFarCount} far points: best=${m.ms.toFixed(3)} ms (${m.normalisedMs.toFixed(3)} ms norm, factor ${m.runnerFactor.toFixed(2)}); software GPU, so this is the CPU side only`,
    );
    // Real budget: 0.1 ms of GPU on the hero tier, measured on a real GPU (see the log).
    // CPU side here should be well under 0.3 ms; the test fails only at ten times that.
    expect(m.normalisedMs).toBeLessThan(3);
  }, 180_000);
});
