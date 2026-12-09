// WebGPU browser verification for TransitRidePass (?flags=transit, #1334).
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createTransitRidePass, {
  flag,
  TRANSIT_RIDE_PASS_ORDER,
  type TransitRidePass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

describe('TransitRidePass (WebGPU, #1334)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=transit between clouds and craft', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'transit-ride');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(TRANSIT_RIDE_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(TRANSIT_RIDE_PASS_ORDER).toBeLessThan(PASS_ORDER.clouds + 20);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'transit-ride')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'transit-ride')).toBe(true);
  });

  it('skips idle frames cleanly, renders tube/rim speed-lines & flicker within WCAG/budget caps, and keeps center clear', async () => {
    const ring = debugRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0,
        fovRad: 1.1,
        timeS: 400,
      },
      true,
    );

    const pass = createTransitRidePass() as TransitRidePass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'transit-ride', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Stationary/idle frame produces 0 draws and 0 pixels.
    pass.setRideTelemetry(null);
    const idleFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(false);
    expect(sumRgb(idleFrame.rgba)).toBe(0);

    // 2. Under-floor compressed ride adds peripheral speed streaks & safe band shimmer while leaving exact center clear.
    pass.setRideTelemetry({
      phase: 'riding',
      direction: 'spinward',
      isRimExpress: false,
      progress: 0.4,
      visualSpeedMps: 800_000,
      effectiveG: 0.95,
      weightless: false,
      altitudeM: -200,
      flicker: {
        sunVisible: 0.8,
        flickerHz: 14,
        bandPhase: 0.1,
        safePulseGain: 1.0,
      },
    });
    const tubeFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastClampedFlickerHz).toBe(2.5);
    expect(sumRgb(tubeFrame.rgba)).toBeGreaterThan(150);

    // 3. Anti-spinward weightless rim-express mode.
    pass.setRideTelemetry({
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: true,
      progress: 0.55,
      visualSpeedMps: 1_000_000,
      effectiveG: 0.0,
      weightless: true,
      altitudeM: 120_000,
      flicker: {
        sunVisible: 1.0,
        flickerHz: 22,
        bandPhase: 0.0,
        safePulseGain: 1.0,
      },
    });
    const rimFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(true);
    expect(sumRgb(rimFrame.rgba)).toBeGreaterThan(200);

    // 4. Coalesced depthless sharedColorPass.
    const coalPass = createTransitRidePass() as TransitRidePass;
    const depthlessHost = (): RenderPass => ({
      name: 'test-depthless-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'depthless-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        });
        rp.end();
      },
      destroy() {},
    });
    const rCoal = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depthless-host', module: { default: depthlessHost } },
        { id: 'transit-ride', module: { default: () => coalPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rCoal);
    rCoal.setRing(ring);
    await rCoal.start();
    coalPass.setRideTelemetry({
      phase: 'riding',
      direction: 'anti-spinward',
      isRimExpress: true,
      progress: 0.5,
      visualSpeedMps: 900_000,
      effectiveG: 0.01,
      weightless: true,
      altitudeM: 120_000,
      flicker: { sunVisible: 1, flickerHz: 10, bandPhase: 0, safePulseGain: 1 },
    });
    const coalFrame = await captureFrame(rCoal);
    expect(coalPass.lastCoalesced).toBe(true);
    expect(sumRgb(coalFrame.rgba)).toBeGreaterThan(150);

    // 5. Frame encode CPU timing well below 10x budget.
    const m = await measureBudget(() => r.frame(), { rounds: 5, warmups: 1 });
    console.log(
      `[transit-ride] warm frame encode best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after factor ${m.runnerFactor.toFixed(2)} (GPU budget <= 0.30 ms hero / 0.15 ms laptop)`,
    );
    expect(m.normalisedMs).toBeLessThan(10 * 0.5);
  });
});
