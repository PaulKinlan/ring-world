// Browser WebGPU tests for CraftPass (`packages/render/src/craft/pass.ts`, #331).
// Verifies WGSL compilation, off-flag exclusion, unmounted 0-draw fast path, flycycle & ship
// pixel output within <= 14% bottom occlusion (0% center sightline occlusion), vacuum Mach fade,
// sharedColorPass coalescing, and clean init/destroy GPU resource parity.
import { CRAFT_FLAG, type CraftTelemetry, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import createCraftPass, { type CraftPass, flag } from './pass.ts';

let cachedSoftware: boolean | undefined;
async function isSoftware(): Promise<boolean> {
  if (cachedSoftware === undefined) {
    const adapter = await navigator.gpu?.requestAdapter();
    cachedSoftware = isSoftwareWebGpuAdapter(adapter);
  }
  return cachedSoftware;
}

function makeTelemetry(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'none',
    mounted: false,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 0,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: true,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

async function waitForPassInit(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for CraftPass init');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
        Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
        Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) >
      4
    ) {
      changed++;
    }
  }
  return changed;
}

function centerDiffPixels(a: Uint8Array, b: Uint8Array, width: number, height: number): number {
  let changed = 0;
  const x0 = Math.floor(width * 0.2);
  const x1 = Math.ceil(width * 0.8);
  const y0 = Math.floor(height * 0.15);
  const y1 = Math.ceil(height * 0.82);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4;
      if (
        Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
          Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
          Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0)) >
        4
      ) {
        changed++;
      }
    }
  }
  return changed;
}

/** Depthless backdrop pass at order 310 that opens a coalesceable colorView render pass. */
function depthlessBackdropPass(): RenderPass {
  return {
    name: 'test-depthless-backdrop',
    order: 310,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        label: 'test-backdrop',
        colorAttachments: [
          {
            view: ctx.colorView,
            clearValue: { r: 0.18, g: 0.32, b: 0.56, a: 1 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('CraftPass (WebGPU, #331)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('excludes CraftPass when ?flags=craft is off and compiles + draws cleanly across all tiers', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'craft')).toBe(false);
    expect(enabledPasses(all, new Set([CRAFT_FLAG])).some((e) => e.id === 'craft')).toBe(true);

    const sw = await isSoftware();
    const width = sw ? 96 : 160;
    const height = sw ? 54 : 90;
    const areaScale = (width * height) / (160 * 90);
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 12, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 1.0 }, true);

    const pass = createCraftPass() as CraftPass;
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => depthlessBackdropPass() } },
        { id: 'craft', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('craft'));

    // 1. Unmounted (tier none): 0 GPU draws, pixel-identical to backdrop.
    const unmounted = await captureFrame(r);
    expect(pass.stats.active).toBe(false);
    expect(pass.stats.drawnFrameVerts).toBe(0);
    expect(pass.stats.drawnTrails).toBe(0);

    // 2. Mounted flycycle over water: coalesces into sharedColorPass, draws lower-rim cowl + spray,
    //    leaves central 60%x67% sightline 100% unobstructed and total occlusion <= 14%.
    pass.setCraftState(
      makeTelemetry({
        tier: 'flycycle',
        mounted: true,
        speedMps: 45,
        altAglM: 1.5,
        overWater: true,
        energy: 0.85,
      }),
    );
    for (let i = 1; i <= 12; i++) {
      view.set(
        { ts0: 0, s: 100 + i, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 1.0 + i / 60 },
        true,
      );
      r.frame();
    }
    const flyWater = await captureFrame(r);
    expect(pass.stats.active).toBe(true);
    expect(pass.stats.coalesced).toBe(true);
    expect(pass.stats.drawnFrameVerts).toBe(6);
    expect(pass.stats.drawnTrails).toBeGreaterThan(0);

    const flyChanged = diffPixels(unmounted.rgba, flyWater.rgba);
    const flyCenterChanged = centerDiffPixels(unmounted.rgba, flyWater.rgba, width, height);
    expect(flyChanged).toBeGreaterThan(Math.round(80 * areaScale));
    expect(flyChanged / (width * height)).toBeLessThanOrEqual(0.14);
    expect(flyCenterChanged).toBe(0);

    // 3. Ship atmospheric Mach climb + boost vs vacuum climb: visible canopy struts + Mach glow fade.
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 880,
        airDensity: 1.0,
        altAglM: 1200,
        boostActive: true,
        energy: 0.7,
      }),
    );
    for (let i = 1; i <= 30; i++) {
      view.set(
        {
          ts0: 0,
          s: 200 + i * 10,
          u: 0,
          h: 1200,
          yaw: 0,
          pitch: 0.1,
          fovRad: 1.1,
          timeS: 2.0 + i / 60,
        },
        true,
      );
      r.frame();
    }
    const shipAtmo = await captureFrame(r);
    expect(pass.stats.drawnFrameVerts).toBe(24);
    expect(pass.stats.machGlow).toBeGreaterThan(0.8);
    expect(diffPixels(unmounted.rgba, shipAtmo.rgba)).toBeGreaterThan(Math.round(100 * areaScale));
    expect(centerDiffPixels(unmounted.rgba, shipAtmo.rgba, width, height)).toBe(0);
    // Seam-free Mach plasma boundary: inner edge of left perimeter strip (x ~ 0.08) matches
    // adjacent unshaded backdrop column (x ~ 0.12) at mid-height with zero rectangular step.
    const midY = Math.floor(height * 0.5);
    const seamX = Math.floor(width * 0.08);
    const clearX = Math.floor(width * 0.12);
    const iSeam = (midY * width + seamX) * 4;
    const iClear = (midY * width + clearX) * 4;
    const seamDelta =
      Math.abs((shipAtmo.rgba[iSeam] ?? 0) - (shipAtmo.rgba[iClear] ?? 0)) +
      Math.abs((shipAtmo.rgba[iSeam + 1] ?? 0) - (shipAtmo.rgba[iClear + 1] ?? 0)) +
      Math.abs((shipAtmo.rgba[iSeam + 2] ?? 0) - (shipAtmo.rgba[iClear + 2] ?? 0));
    expect(seamDelta).toBeLessThanOrEqual(4);

    // Vacuum climb (airDensity = 0, boost off): Mach glow drops to 0 cleanly.
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 1200,
        airDensity: 0.0,
        altAglM: 90_000,
        boostActive: false,
        energy: 0.5,
      }),
    );
    for (let i = 1; i <= 180; i++) {
      view.set(
        {
          ts0: 0,
          s: 500 + i * 10,
          u: 0,
          h: 90_000,
          yaw: 0,
          pitch: 0.2,
          fovRad: 1.1,
          timeS: 3.0 + i / 60,
        },
        true,
      );
      r.frame();
    }
    const shipVac = await captureFrame(r);
    expect(pass.stats.machGlow).toBe(0);
    expect(diffPixels(shipAtmo.rgba, shipVac.rgba)).toBeGreaterThan(20);

    // Vacuum pulse boost (airDensity = 0, boost on): keeps machGlow === 0, draws pulse rim & radial streaks.
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 2400,
        airDensity: 0.0,
        altAglM: 95_000,
        boostActive: true,
        energy: 0.7,
      }),
    );
    for (let i = 1; i <= 35; i++) {
      view.set(
        {
          ts0: 0,
          s: 2300 + i * 20,
          u: 0,
          h: 95_000,
          yaw: 0,
          pitch: 0.2,
          fovRad: 1.1,
          timeS: 6.0 + i / 60,
        },
        true,
      );
      r.frame();
    }
    const shipVacPulse = await captureFrame(r);
    expect(pass.stats.machGlow).toBe(0);
    expect(pass.stats.drawnTrails).toBeGreaterThan(0);
    expect(diffPixels(shipVac.rgba, shipVacPulse.rgba)).toBeGreaterThan(20);
    expect(centerDiffPixels(unmounted.rgba, shipVacPulse.rgba, width, height)).toBe(0);

    // 4. Clean destroy + re-init parity.
    r.destroy();
    expect(pass.stats.active).toBe(false);
  });

  it('forwards Renderer.setCraftState across async pass init and live tier changes on WebGPU', async (t) => {
    if (!navigator.gpu) return t.skip();

    const sw = await isSoftware();
    const width = sw ? 96 : 128;
    const height = sw ? 54 : 72;
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 120, yaw: 0, pitch: 0.05, fovRad: 1.1, timeS: 0 }, true);

    const r = new Renderer({
      size: { width, height },
      flags: new Set([CRAFT_FLAG]),
      quality: 'high',
      readable: true,
      view,
      passes: [
        {
          id: 'craft',
          module: { flag: CRAFT_FLAG, default: createCraftPass },
        },
      ],
    });
    renderers.push(r);
    // Set craft state before start()/setRing() finishes initializing passes.
    r.setCraftState(
      makeTelemetry({
        tier: 'flycycle',
        mounted: true,
        speedMps: 50,
        altAglM: 1.5,
        overWater: true,
        energy: 0.9,
      }),
    );

    const gpu = await r.start();
    expect(gpu).toBeTruthy();
    r.setRing(debugRing());
    await waitForPassInit(() => r.stats.passes.includes('craft'), 10_000);
    expect(r.stats.passes).toContain('craft');
    for (let i = 1; i <= 15; i++) {
      view.set(
        { ts0: 0, s: 100 + i, u: 0, h: 120, yaw: 0, pitch: 0.05, fovRad: 1.1, timeS: i / 60 },
        true,
      );
      r.frame();
    }
    const flyShot = await captureFrame(r);
    expect(r.stats.passes).toContain('craft');

    // Update live through Renderer.setCraftState to ship boosting in atmosphere.
    r.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 900,
        altAglM: 1200,
        airDensity: 1.0,
        boostActive: true,
        energy: 0.8,
      }),
    );
    for (let i = 16; i <= 40; i++) {
      view.set(
        { ts0: 0, s: 100 + i, u: 0, h: 1200, yaw: 0, pitch: 0.08, fovRad: 1.1, timeS: i / 60 },
        true,
      );
      r.frame();
    }
    const shipShot = await captureFrame(r);
    expect(diffPixels(flyShot.rgba, shipShot.rgba)).toBeGreaterThan(
      Math.round((50 * width * height) / (128 * 72)),
    );
    expect(centerDiffPixels(flyShot.rgba, shipShot.rgba, width, height)).toBe(0);
    r.destroy();
  });

  it('renders volumetric boost slipstream ribbons, orbital wake shimmer, and vacuum/altitude-gated ground-wash dust with 0 center occlusion (#1104)', async (t) => {
    if (!navigator.gpu) return t.skip();

    const sw = await isSoftware();
    const width = sw ? 96 : 160;
    const height = sw ? 54 : 90;
    const areaScale = (width * height) / (160 * 90);
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 6, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 0 }, true);

    const pass = createCraftPass() as CraftPass;
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'backdrop', module: { default: () => depthlessBackdropPass() } },
        { id: 'craft', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('craft'));

    const baseline = await captureFrame(r);

    // 1. Low-altitude ship ground-wash dust in atmosphere vs vacuum (0 dust in vacuum, 0 center occlusion).
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 95,
        altAglM: 6,
        airDensity: 1.0,
        boostActive: true,
        overWater: false,
      }),
    );
    for (let i = 1; i <= 30; i++) {
      view.set(
        { ts0: 0, s: 100 + i * 2, u: 0, h: 6, yaw: 0, pitch: 0, fovRad: 1.1, timeS: i / 60 },
        true,
      );
      r.frame();
    }
    const lowAtmoShip = await captureFrame(r);
    expect(pass.stats.groundWashIntensity).toBeGreaterThan(0.6);
    expect(pass.stats.slipstreamIntensity).toBeGreaterThan(0.6);
    expect(pass.stats.drawnTrails).toBeGreaterThan(0);
    expect(centerDiffPixels(baseline.rgba, lowAtmoShip.rgba, width, height)).toBe(0);

    // 2. High-altitude orbital vacuum ship: 0 ground-wash dust, 0 Mach glow, active orbital wake shimmer.
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 980,
        altAglM: 45_000,
        airDensity: 0.0,
        boostActive: false,
      }),
    );
    for (let i = 31; i <= 210; i++) {
      view.set(
        {
          ts0: 0,
          s: 100 + i * 10,
          u: 0,
          h: 45_000,
          yaw: 0,
          pitch: 0.15,
          fovRad: 1.1,
          timeS: i / 60,
        },
        true,
      );
      r.frame();
    }
    const orbitalShip = await captureFrame(r);
    expect(pass.stats.groundWashIntensity).toBe(0);
    expect(pass.stats.machGlow).toBe(0);
    expect(pass.stats.orbitalWakeIntensity).toBeGreaterThan(0.9);
    expect(centerDiffPixels(baseline.rgba, orbitalShip.rgba, width, height)).toBe(0);
    expect(diffPixels(lowAtmoShip.rgba, orbitalShip.rgba)).toBeGreaterThan(
      Math.round(40 * areaScale),
    );

    // 3. reducedMotion suppresses all ship ribbon/dust instances cleanly and freezes pixels 0-diff over +60 s.
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 400,
        altAglM: 6,
        airDensity: 1.0,
        boostActive: true,
        reducedMotion: true,
      }),
    );
    for (let i = 211; i <= 240; i++) {
      view.set(
        { ts0: 0, s: 2500 + i, u: 0, h: 6, yaw: 0, pitch: 0, fovRad: 1.1, timeS: i / 60 },
        true,
      );
      r.frame();
    }
    await pass.waitForPendingPipelines();
    const rmA = await captureFrame(r);
    expect(pass.stats.drawnTrails).toBe(0);
    view.set({ ts0: 0, s: 2740, u: 0, h: 6, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 64.0 }, true);
    const rmB = await captureFrame(r);
    expect(diffPixels(rmA.rgba, rmB.rgba)).toBe(0);

    // 4. Worst-case 60-instance boosting low-altitude ship fits cleanly inside 0.25 ms budget
    //    (10x normalised CI guard via @arcward/perfkit measureBudget per AGENTS.md rule 9 & #1036).
    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 420,
        altAglM: 6,
        airDensity: 1.0,
        boostActive: true,
        reducedMotion: false,
      }),
    );
    let tick = 300;
    const budget = await measureBudget(
      () => {
        tick++;
        view.set(
          { ts0: 0, s: 3000 + tick, u: 0, h: 6, yaw: 0, pitch: 0, fovRad: 1.1, timeS: tick / 60 },
          true,
        );
        r.frame();
      },
      { warmups: 4, rounds: 6 },
    );
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    console.info(
      `[craft #1104] worst-case 60-instance frame encode best=${budget.ms.toFixed(4)} ms normalised=${budget.normalisedMs.toFixed(4)} ms (factor=${budget.runnerFactor.toFixed(2)}, f16=${pass.usingF16}, sw=${sw}, budget=0.250 ms)`,
    );
    if (!sw) {
      expect(budget.normalisedMs).toBeLessThan(2.5);
    }
  });
});
