// Real WebGPU tests for `RingPulsePass`: nothing is drawn without a pulse, the light climbs the
// arch over time, nearer ground hides it, and it ends by itself.
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { ringPulseSeenAt } from './model.ts';
import { flag, RingPulsePass } from './pass.ts';
import { RING_PULSE_AFTERGLOW_S } from './types.ts';

const PLAY_S = 30;

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

/** The picture row with the most light in it, from the top. */
function brightestRow(rgba: Uint8Array, width: number): number {
  let best = 0;
  let bestSum = -1;
  for (let y = 0; y < rgba.length / 4 / width; y++) {
    const sum = sumRgb(rgba.subarray(y * width * 4, (y + 1) * width * 4));
    if (sum > bestSum) {
      bestSum = sum;
      best = y;
    }
  }
  return best;
}

function occluder(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: PASS_ORDER.terrain,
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

describe('RingPulsePass (WebGPU, ?flags=ring-pulse)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  async function start(extra: RenderPass[] = []) {
    const clock = { ms: 0 };
    const pass = new RingPulsePass(() => clock.ms);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0.45, fovRad: 1.3, timeS: 12 }, true);
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        ...extra.map((p) => ({ id: p.name, module: { default: () => p } })),
        { id: 'ring-pulse', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();
    const at = async (tripFraction: number): Promise<Uint8Array> => {
      clock.ms = tripFraction * PLAY_S * 1000 + 300;
      return (await captureFrame(r)).rgba;
    };
    return { pass, at, clock };
  }

  it('draws nothing until a pulse is sent, then climbs the arch', async () => {
    const { pass, at, clock } = await start();
    expect(sumRgb(await at(0))).toBe(0);
    expect(pass.lastDrawCalls).toBe(0);

    clock.ms = 0;
    pass.setPulse({ originS: 0, playS: PLAY_S });
    const low = await at(ringPulseSeenAt(0.5));
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(low)).toBeGreaterThan(50);
    const high = await at(ringPulseSeenAt(1.5));
    expect(brightestRow(high, 160)).toBeLessThan(brightestRow(low, 160));
  }, 180_000);

  it('picks a pulse up part way when it is handed over late', async () => {
    const { pass, at, clock } = await start();
    clock.ms = 0;
    pass.setPulse({ originS: 0, playS: PLAY_S, ageS: ringPulseSeenAt(1.5) * PLAY_S });
    const late = await at(0);
    clock.ms = 0;
    pass.setPulse({ originS: 0, playS: PLAY_S });
    const onTime = await at(ringPulseSeenAt(1.5));
    expect(brightestRow(late, 160)).toBe(brightestRow(onTime, 160));
  }, 180_000);

  it('is hidden by nearer ground', async () => {
    const { pass, at } = await start([occluder()]);
    pass.setPulse({ originS: 0, playS: PLAY_S });
    expect(sumRgb(await at(ringPulseSeenAt(0.9)))).toBe(0);
    expect(pass.lastDrawCalls).toBe(1);
  }, 180_000);

  it('ends by itself after the glow has faded', async () => {
    const { pass, at } = await start();
    pass.setPulse({ originS: 0, playS: PLAY_S });
    await at(1 + (RING_PULSE_AFTERGLOW_S + 1) / PLAY_S);
    expect(pass.active).toBe(false);
    expect(pass.lastDrawCalls).toBe(0);
  }, 180_000);

  it('brightens the whole arch evenly under reduced motion', async () => {
    const { pass, at } = await start();
    pass.setReducedMotion(true);
    pass.setPulse({ originS: 0, playS: PLAY_S });
    const early = await at(0.3);
    const middle = await at(0.5);
    expect(sumRgb(middle)).toBeGreaterThan(sumRgb(early));
    expect(brightestRow(middle, 160)).toBe(brightestRow(early, 160));
  }, 180_000);
});
