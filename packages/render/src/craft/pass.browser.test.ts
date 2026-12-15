// Browser WebGPU tests for CraftPass (`packages/render/src/craft/pass.ts`, #331).
// Verifies WGSL compilation, off-flag exclusion, unmounted 0-draw fast path, flycycle & ship
// pixel output within <= 14% bottom occlusion (0% center sightline occlusion), vacuum Mach fade,
// sharedColorPass coalescing, and clean init/destroy GPU resource parity.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  RENDER_TARGETS,
  type RenderPass,
  writeFrameUniforms,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { HIFI_FLAG, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { NEXTGEN_TAAU_REACTIVE_FLAG } from '../frame/nextgen-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import { CRAFT_HDR_CAP, CraftPass, createCraftPass, flag } from './pass.ts';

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
    const all = [{ id: 'craft', module: localPassModule }] satisfies PassEntry[];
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

  it('clamps extreme 1e6 and NaN/+Inf sunColor without f16 overflow or NaN pixels and hits 0-byte steady-state reducedMotion uploads on rgba16float', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const requiredFeatures: GPUFeatureName[] = [];
    if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice({ requiredFeatures });
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));

    const W = 128;
    const H = 72;
    const ring = debugRing();
    const color = device.createTexture({
      size: [W, H],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const halfToFloat = (h: number): number => {
      const s = h & 0x8000 ? -1 : 1;
      const e = (h >> 10) & 0x1f;
      const f = h & 0x3ff;
      if (e === 0) return s * 2 ** -14 * (f / 1024);
      if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
      return s * 2 ** (e - 15) * (1 + f / 1024);
    };

    const pass = new CraftPass({ reducedMotion: true });
    try {
      await pass.init(device, ring);
      expect(pass.usingF16).toBe(device.features.has('shader-f16'));
      expect(pass.lastUsedF16).toBe(pass.usingF16);

      pass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 520,
          altAglM: 120,
          airDensity: 1,
          boostActive: true,
          rollRad: 0,
        }),
      );

      const view = emptyViewState();
      view.s = 100;
      view.h = 120;
      view.fovRad = 1.1;
      const vp = mat4();
      const ivp = mat4();
      viewProjection(view.yaw, view.pitch, 1.1, W / H, vp);
      invert(vp, ivp);
      const uData = new Float32Array(FRAME_UNIFORM_FLOATS);

      const encodeAndRead = async (
        sunColor: [number, number, number, number],
        sunVis: number,
        timeS: number,
      ): Promise<Float32Array> => {
        writeFrameUniforms(
          {
            viewProj: vp,
            invViewProj: ivp,
            originToCamera: [0, 0, 0, 120],
            ring: [ring.radiusM, ring.widthM, 0, 1],
            cameraRing: [0, 0, 120, 0],
            sunDir: [0.35, 0.72, 0.6, sunVis],
            sunColor,
            light: new Float32Array(16),
            viewport: [W, H, 1 / W, 1 / H],
            time: [timeS, 0.5, 0, 1],
          },
          uData,
        );
        device.queue.writeBuffer(frameUniforms, 0, uData);
        const enc = device.createCommandEncoder();
        enc
          .beginRenderPass({
            colorAttachments: [
              {
                view: color.createView(),
                loadOp: 'clear',
                storeOp: 'store',
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
              },
            ],
          })
          .end();
        pass.encode({
          device,
          encoder: enc,
          colorView: color.createView(),
          depthView: undefined as unknown as GPUTextureView,
          frameUniforms,
          view,
          origin: { absS: 100, u: 0, h: 0 },
          ring,
          timeS,
          quality: 'high',
          width: W,
          height: H,
        } as HifiFrameContext);
        enc.copyTextureToBuffer(
          { texture: color },
          { buffer: readBuf, bytesPerRow },
          { width: W, height: H },
        );
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        const src = new Uint8Array(readBuf.getMappedRange());
        const packed = new Uint8Array(W * H * 8);
        for (let y = 0; y < H; y++) {
          packed.set(src.subarray(y * bytesPerRow, y * bytesPerRow + W * 8), y * W * 8);
        }
        readBuf.unmap();
        return Float32Array.from(new Uint16Array(packed.buffer), halfToFloat);
      };

      // Warm up exponential ramps (boostRamp tau=0.28s) to Float32 steady state.
      for (let i = 0; i < 240; i++) {
        const enc = device.createCommandEncoder();
        pass.encode({
          device,
          encoder: enc,
          colorView: color.createView(),
          depthView: undefined as unknown as GPUTextureView,
          frameUniforms,
          view,
          origin: { absS: 100, u: 0, h: 0 },
          ring,
          timeS: 1 + i / 60,
          quality: 'high',
          width: W,
          height: H,
        } as HifiFrameContext);
        device.queue.submit([enc.finish()]);
      }
      await pass.waitForPendingPipelines();

      // 1. Extreme 1e6 star radiance (>> f16 max 65504) must remain strictly finite <= CRAFT_HDR_CAP.
      const extreme = await encodeAndRead([1e6, 5e5, 2.5e5, 0.0047], 1, 10);
      let litPixels = 0;
      for (let i = 0; i < extreme.length; i += 4) {
        const r = extreme[i] as number;
        const g = extreme[i + 1] as number;
        const b = extreme[i + 2] as number;
        const a = extreme[i + 3] as number;
        expect(Number.isFinite(r)).toBe(true);
        expect(Number.isFinite(g)).toBe(true);
        expect(Number.isFinite(b)).toBe(true);
        expect(Number.isFinite(a)).toBe(true);
        expect(r).toBeGreaterThanOrEqual(0);
        expect(g).toBeGreaterThanOrEqual(0);
        expect(b).toBeGreaterThanOrEqual(0);
        expect(Math.max(r, g, b)).toBeLessThanOrEqual(CRAFT_HDR_CAP + 0.05);
        if (Math.max(r, g, b) > 0.05) litPixels++;
      }
      expect(litPixels).toBeGreaterThan(80);

      // 2. Poisoned NaN/+Inf/-100 sunColor & NaN sunVis -> 100% finite non-negative & 0-byte steady-state upload.
      const poisoned = await encodeAndRead(
        [Number.NaN, Number.POSITIVE_INFINITY, -100, 0.0047],
        Number.NaN,
        70,
      );
      expect(pass.lastUploadedBytes).toBe(0);
      for (let i = 0; i < poisoned.length; i++) {
        expect(Number.isFinite(poisoned[i])).toBe(true);
        expect(poisoned[i]).toBeGreaterThanOrEqual(0);
      }

      await device.queue.onSubmittedWorkDone();
      expect(errors).toEqual([]);
    } finally {
      pass.destroy();
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      readBuf.destroy();
      frameUniforms.destroy();
      color.destroy();
      device.destroy();
    }
  });

  it('zeroes cockpit cowl motion over fast terrain while keeping sharedColorPass coalesced and populating reactive mask (#6280)', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const width = 160;
    const height = 90;
    const ring = debugRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 100, u: 0, h: 120, yaw: 0, pitch: 0, fovRad: 1.1, timeS: 1.0 }, true);

    let bgMotionPipe: GPURenderPipeline | null = null;
    const prepassMock: RenderPass = {
      name: 'prepass',
      order: 150,
      async init(device) {
        const mod = device.createShaderModule({
          code: /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.5, 1.0);
}
@fragment fn fs() -> @location(0) vec2<f32> {
  return vec2<f32>(-0.18, 0.06);
}`,
        });
        bgMotionPipe = device.createRenderPipeline({
          layout: 'auto',
          vertex: { module: mod, entryPoint: 'vs' },
          fragment: {
            module: mod,
            entryPoint: 'fs',
            targets: [{ format: RENDER_TARGETS.motion.format }],
          },
          primitive: { topology: 'triangle-list' },
        });
      },
      setRing() {},
      encode(baseCtx) {
        const ctx = baseCtx as HifiFrameContext;
        const motionView = ctx.targets?.views?.motion;
        if (!motionView || !bgMotionPipe) return;
        ctx.prepassRan = true;
        const rp = ctx.encoder.beginRenderPass({
          label: 'mock.terrain.motion',
          colorAttachments: [
            {
              view: motionView,
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 2, g: 2, b: 0, a: 0 },
            },
          ],
        });
        rp.setPipeline(bgMotionPipe);
        rp.draw(3);
        rp.end();
      },
      destroy() {
        bgMotionPipe = null;
      },
    };

    // Deferred post-colour motion/reactive writes run when the frame reaches PASS_ORDER.resolve
    // (their only consumer), so the harness needs a pass at that order; a no-op stand-in suffices.
    const resolveStandIn: RenderPass = {
      name: 'resolve-stand-in',
      order: PASS_ORDER.resolve,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };

    const pass = createCraftPass() as CraftPass;
    const r = new Renderer({
      size: { width, height },
      view,
      flags: new Set([HIFI_FLAG, flag, NEXTGEN_TAAU_REACTIVE_FLAG]),
      reactiveMask: true,
      passes: [
        { id: 'prepass', module: { default: () => prepassMock, flag: HIFI_FLAG } },
        { id: 'backdrop', module: { default: () => depthlessBackdropPass() } },
        { id: 'craft', module: { default: () => pass, flag } },
        { id: 'resolve', module: { default: () => resolveStandIn } },
      ],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    await waitForPassInit(() => r.stats.passes.includes('craft'));

    pass.setCraftState(
      makeTelemetry({
        tier: 'ship',
        mounted: true,
        speedMps: 720,
        altAglM: 120,
        boostActive: true,
        energy: 0.85,
      }),
    );

    // Warm lazy pipelines and render moving flight frames.
    for (let i = 1; i <= 5; i++) {
      view.set(
        {
          ts0: 0,
          s: 100 + i * 120,
          u: 0,
          h: 120,
          yaw: 0,
          pitch: 0,
          fovRad: 1.1,
          timeS: 1.0 + i / 60,
        },
        true,
      );
      r.frame();
      await pass.waitForPendingPipelines();
    }
    expect(pass.stats.coalesced).toBe(true);
    expect(pass.stats.drawnFrameVerts).toBe(24);

    const motionTex = r.hifiTargets.frame.textures.motion as GPUTexture;
    const device = r.device as GPUDevice;
    const iw = r.hifiTargets.frame.internalWidth;
    const ih = r.hifiTargets.frame.internalHeight;
    const bpr = Math.ceil((iw * 4) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bpr * ih,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    try {
      const enc = device.createCommandEncoder();
      enc.copyTextureToBuffer(
        { texture: motionTex },
        { buffer: readBuf, bytesPerRow: bpr },
        { width: iw, height: ih },
      );
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readBuf.getMappedRange());
      const halfToFloat = (h: number): number => {
        const s = h & 0x8000 ? -1 : 1;
        const e = (h >> 10) & 0x1f;
        const f = h & 0x3ff;
        if (e === 0) return s * 2 ** -14 * (f / 1024);
        if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
        return s * 2 ** (e - 15) * (1 + f / 1024);
      };
      const readPx = (px: number, py: number): [number, number] => {
        const off = py * bpr + px * 4;
        const u16 = new Uint16Array(src.buffer, src.byteOffset + off, 2);
        return [halfToFloat(u16[0] ?? 0), halfToFloat(u16[1] ?? 0)];
      };
      // Center of screen (clear canopy glass): retains background terrain motion (-0.18, 0.06).
      const [bgX, bgY] = readPx(Math.floor(iw * 0.5), Math.floor(ih * 0.5));
      expect(bgX).toBeCloseTo(-0.18, 2);
      expect(bgY).toBeCloseTo(0.06, 2);
      // Lower center nose bow (solid cockpit hull, bottom ~4% of screen): zeroed to (0, 0).
      const [cowlX, cowlY] = readPx(Math.floor(iw * 0.5), Math.max(0, ih - 2));
      expect(Math.abs(cowlX)).toBeLessThan(1e-3);
      expect(Math.abs(cowlY)).toBeLessThan(1e-3);
      readBuf.unmap();
    } finally {
      readBuf.destroy();
    }
    expect(r.nextGen.reactiveView).not.toBeNull();
  });
});
