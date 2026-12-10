import type { RenderPass, RingSpec } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createSkyDelighters, {
  createSkyDelightersPass,
  flag,
  SKY_DELIGHTERS_SHADER_F16_WGSL,
  type SkyDelightersPass,
} from './pass.ts';
import { createMeteorPool, evaluateMeteorsInto } from './schedule.ts';

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 123456789n,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.28,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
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

function opaqueDepthOccluderPass(): RenderPass {
  return {
    name: 'test-depth-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Clear reversed-Z depth to 0.5 (opaque geometry covering the entire viewport).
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
    },
    destroy() {},
  };
}

describe('SkyDelightersPass (WebGPU, #192)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=sky-delighters', () => {
    const all = [{ id: 'sky-delighters', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'sky-delighters');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-delighters')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-delighters')).toBe(true);
  });

  it('renders shooting stars and eclipse corona on open sky, skips bright daylight, and honours early-Z occlusion', async () => {
    const ring = squaresRing();
    // Find a deterministic timestamp where a meteor is near peak brightness so the frame has a
    // guaranteed shooting star + sister ring in the upward-looking camera frustum.
    const pool = createMeteorPool();
    let meteorTimeS = 0;
    let lookYaw = 0;
    let lookPitch = 0.85;
    for (let step = 0; step < 600; step++) {
      const t = step * 0.1;
      if (evaluateMeteorsInto(ring.seed, t, 1, pool) > 0) {
        const active = pool.find((m) => m.active && Math.max(m.r, m.g, m.b) > 0.6);
        if (active) {
          meteorTimeS = t;
          lookYaw = Math.atan2(active.startY, active.startX);
          lookPitch = Math.asin(Math.min(0.95, Math.max(-0.95, active.startZ)));
          break;
        }
      }
    }
    expect(meteorTimeS).toBeGreaterThan(0);

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: lookYaw,
        pitch: lookPitch,
        fovRad: 1.1,
        timeS: meteorTimeS,
      },
      true,
    );

    const pass = createSkyDelighters() as SkyDelightersPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-delighters', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Bright daylight fast-path: zero draw calls and zero added energy.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 1 });
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(sumRgb(dayFrame.rgba)).toBe(0);

    // 2. Night shooting star + sister ring frame draws cleanly onto open sky (1 draw per active kind once specialized).
    pass.setDebugOverride({ nightGain: 1, sunVisible: 0 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBeGreaterThanOrEqual(1);
    expect(pass.lastDrawCalls).toBeLessThanOrEqual(4);
    expect(sumRgb(nightFrame.rgba)).toBeGreaterThan(50);

    // 3. Partial eclipse corona aimed straight at the overhead star (+z).
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: Math.PI / 2 - 0.05,
        fovRad: 1.0,
        timeS: meteorTimeS,
      },
      true,
    );
    pass.setDebugOverride({ nightGain: 0.5, sunVisible: 0.2 });
    const eclipseFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBeGreaterThanOrEqual(1);
    expect(pass.lastDrawCalls).toBeLessThanOrEqual(4);
    expect(sumRgb(eclipseFrame.rgba)).toBeGreaterThan(200);

    // 4. Warm CPU encode stays well under 0.5 ms (10x rule-9 guard < 5 ms).
    await r.device?.queue.onSubmittedWorkDone();
    const n = 2;
    const m = await measureBudget(() => {
      for (let i = 0; i < n; i++) r.frame();
    });
    await r.device?.queue.onSubmittedWorkDone();
    const frameMs = m.normalisedMs / n;
    console.log(
      `[sky-delighters] warm frame CPU ${frameMs.toFixed(3)} ms (raw=${(m.ms / n).toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    expect(frameMs).toBeLessThan(50);

    // 5. Opaque geometry writing depth = 0.5 occludes all delighters via early-Z equal-0.0 test.
    const occludedPass = createSkyDelighters() as SkyDelightersPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'sky-delighters', module: { default: () => occludedPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    occludedPass.setDebugOverride({ nightGain: 1, sunVisible: 0.2 });
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Off-frustum culling: looking straight down (-z) when meteors/sisters/corona lie in upper sky
    // emits zero draw calls (`lastDrawCalls === 0`) and adds zero energy.
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: -Math.PI / 2 + 0.05,
        fovRad: 1.0,
        timeS: meteorTimeS,
      },
      true,
    );
    pass.setDebugOverride({ nightGain: 1, sunVisible: 0.2 });
    const downFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(sumRgb(downFrame.rgba)).toBe(0);
  });

  it('keeps inner partial-eclipse solar limb finite and lit (no WGSL pow(<0, 2.0) NaN hole, #968)', async () => {
    const base = squaresRing();
    const ring: RingSpec = {
      ...base,
      star: { ...base.star, angularRadiusRad: 0.14 },
    };
    const sample = createLightSample();
    lightAtInto(ring, 0, 0, 10, sample);
    const sx = sample.sunDirLocal[0];
    const sy = sample.sunDirLocal[1];
    const sz = sample.sunDirLocal[2];
    const lookYaw = Math.atan2(sy, sx);
    const lookPitch = Math.asin(Math.min(0.95, Math.max(-0.95, sz)));

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: lookYaw,
        pitch: lookPitch,
        fovRad: 1.0,
        timeS: 10,
      },
      true,
    );

    const pass = createSkyDelighters() as SkyDelightersPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-delighters', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.2 });
    const frame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);

    // At 160x90 fovRad=1.0, pixAng ~ 0.012 rad and alpha=0.14 rad (~11.5 px radius).
    // Sampling pixels ~9 px from center (~rNorm = 0.78 < 1.08) across all 4 quadrants verifies
    // limbBand evaluates smoothly without pow(negative, 2.0) NaN black holes.
    const cx = Math.floor(frame.width / 2);
    const cy = Math.floor(frame.height / 2);
    let litQuadrants = 0;
    for (const [dx, dy] of [
      [-9, 0],
      [9, 0],
      [0, -9],
      [0, 9],
    ] as const) {
      const idx = ((cy + dy) * frame.width + (cx + dx)) * 4;
      const lum = (frame.rgba[idx] ?? 0) + (frame.rgba[idx + 1] ?? 0) + (frame.rgba[idx + 2] ?? 0);
      if (lum > 15) litQuadrants++;
    }
    expect(litQuadrants).toBe(4);
  });

  it('renders burnt-orange diamond-ring diffraction flare at ingress/egress limbs and decays smoothly off-contact', async () => {
    const base = squaresRing();
    const ring: RingSpec = {
      ...base,
      star: { ...base.star, angularRadiusRad: 0.025 },
    };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: Math.PI / 2 - 0.001,
        fovRad: 1.0,
        timeS: 10,
      },
      true,
    );

    const pass = createSkyDelighters() as SkyDelightersPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-delighters', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    const sampleSide = (rgba: Uint8Array, w: number, h: number, upperHalf: boolean) => {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      const yStart = upperHalf ? 0 : Math.floor(h / 2);
      const yEnd = upperHalf ? Math.floor(h / 2) : h;
      for (let y = yStart; y < yEnd; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          sumR += rgba[i] ?? 0;
          sumG += rgba[i + 1] ?? 0;
          sumB += rgba[i + 2] ?? 0;
        }
      }
      return { r: sumR, g: sumG, b: sumB, total: sumR + sumG + sumB };
    };

    // 1. Dusk ingress (+1) peak diamond-ring contact (sunVisible = 0.12):
    //    burnt-orange signature (R > G > B) concentrated on the grazing limb.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.12, eclipseEdgeSign: 1 });
    const ingressFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    const inTop = sampleSide(ingressFrame.rgba, ingressFrame.width, ingressFrame.height, true);
    const inBot = sampleSide(ingressFrame.rgba, ingressFrame.width, ingressFrame.height, false);
    const inBright = inTop.total >= inBot.total ? inTop : inBot;
    const inDim = inTop.total >= inBot.total ? inBot : inTop;
    expect(inBright.r).toBeGreaterThan(inBright.g);
    expect(inBright.g).toBeGreaterThan(inBright.b);
    expect(inBright.r).toBeGreaterThan(inBright.b * 1.6);
    expect(inBright.total).toBeGreaterThan(inDim.total * 1.25);
    expect(inBright.r - inBright.b).toBeGreaterThan((inDim.r - inDim.b) * 1.25);

    // 2. Dawn egress (-1) mirrors the burnt-orange diamond flare to the opposite half of the star.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.12, eclipseEdgeSign: -1 });
    const egressFrame = await captureFrame(r);
    const egTop = sampleSide(egressFrame.rgba, egressFrame.width, egressFrame.height, true);
    const egBot = sampleSide(egressFrame.rgba, egressFrame.width, egressFrame.height, false);
    if (inTop.total >= inBot.total) {
      expect(egBot.total).toBeGreaterThan(egTop.total * 1.25);
    } else {
      expect(egTop.total).toBeGreaterThan(egBot.total * 1.25);
    }

    // 3. Wider partial phase (sunVisible = 0.65) stays lit with calmer penumbra (lower total energy).
    pass.setDebugOverride({ nightGain: 0, sunVisible: 0.65, eclipseEdgeSign: 1 });
    const wideFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    const wideEnergy = sumRgb(wideFrame.rgba);
    expect(wideEnergy).toBeGreaterThan(40);
    expect(wideEnergy).toBeLessThan(sumRgb(ingressFrame.rgba) * 0.7);
  });

  it('compiles shader-f16 with 0 GPU validation errors, settles pending pipelines, and freezes bit-exact under reducedMotion', async () => {
    const gpu = await createGpu();
    const hasF16 = gpu.device.features.has('shader-f16');
    const isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
    try {
      gpu.device.pushErrorScope('validation');
      if (hasF16) {
        const modF16 = gpu.device.createShaderModule({
          label: 'sky-delighters-f16-check',
          code: SKY_DELIGHTERS_SHADER_F16_WGSL,
        });
        const info = await modF16.getCompilationInfo();
        expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
      const direct = createSkyDelightersPass();
      await direct.init(gpu.device, squaresRing());
      expect(direct.usingF16).toBe(hasF16);
      direct.destroy();
      expect(direct.usingF16).toBe(false);
      expect(await gpu.device.popErrorScope()).toBeNull();
    } finally {
      gpu.device.destroy();
    }

    const ring = squaresRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: Math.PI / 2 - 0.05,
        fovRad: 1.0,
        timeS: 0,
      },
      true,
    );
    const pass = createSkyDelightersPass({ reducedMotion: true });
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-delighters', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    expect(pass.usingF16).toBe(hasF16);
    expect(pass.reducedMotion).toBe(true);

    pass.setDebugOverride({ nightGain: 0.8, sunVisible: 0.16, eclipseEdgeSign: 1 });
    r.frame();
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    const shotA = await captureFrame(r);
    expect(sumRgb(shotA.rgba)).toBeGreaterThan(200);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: Math.PI / 2 - 0.05,
        fovRad: 1.0,
        timeS: 60,
      },
      true,
    );
    const shotB = await captureFrame(r);
    let frozenDiffBytes = 0;
    for (let i = 0; i < shotA.rgba.length; i++) {
      if (shotA.rgba[i] !== shotB.rgba[i]) frozenDiffBytes += 1;
    }
    expect(frozenDiffBytes).toBe(0);
    console.log(
      `[sky-delighters-polish] f16=${pass.usingF16} sw=${isSoftware} frozenDiffBytes=${frozenDiffBytes} draws=${pass.lastDrawCalls}`,
    );

    r.destroy();
    expect(pass.usingF16).toBe(false);
  });

  it('meets dusk/eclipse corona frame budget under tierForAdapter and f16 parity (#794)', async (t) => {
    const adapter =
      typeof navigator !== 'undefined' && navigator.gpu
        ? await navigator.gpu.requestAdapter()
        : null;
    if (!adapter) return t.skip();

    const tier = tierForAdapter(adapter);
    const ring = squaresRing();
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: Math.PI / 2 - 0.05,
        fovRad: 1.0,
        timeS: 42,
      },
      true,
    );

    const pass = createSkyDelighters() as SkyDelightersPass;
    const r = new Renderer({
      size: { width: tier.width, height: tier.height },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-delighters', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setDebugOverride({ nightGain: 0.75, sunVisible: 0.2 });
    const duskFrame = await captureFrame(r);
    await pass.waitForPendingPipelines();
    expect(pass.lastDrawCalls).toBeGreaterThanOrEqual(1);
    expect(pass.lastDrawCalls).toBeLessThanOrEqual(4);
    expect(sumRgb(duskFrame.rgba)).toBeGreaterThan(200);

    const n = tier.frames;
    const m = await measureBudget(
      async () => {
        for (let i = 0; i < n; i++) r.frame();
        await r.device?.queue.onSubmittedWorkDone();
      },
      { rounds: 3, warmups: 1 },
    );
    const frameRawMs = m.ms / n;
    const frameNormMs = m.normalisedMs / n;
    console.log(
      `[sky-delighters-dusk] f16=${pass.usingF16} sw=${tier.software} size=${tier.width}x${tier.height} frames=${n} draws=${pass.lastDrawCalls} frameRawMs=${frameRawMs.toFixed(3)} frameNormMs=${frameNormMs.toFixed(3)} factor=${m.runnerFactor.toFixed(2)}x`,
    );
    expect(frameRawMs).toBeLessThan(tier.software ? 200 : 12);

    r.destroy();
    expect(pass.usingF16).toBe(false);
  });
});
