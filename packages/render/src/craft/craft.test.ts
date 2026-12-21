// Unit tests for render-craft (`packages/render/src/craft/`, docs/tasks/render-craft.md, #331).
// Covers pass discovery behind ?flags=craft, pure uniform/particle math, vacuum Mach fade,
// overWater spray tint, reducedMotion clamping, <= 3 Hz monotonic boost ramp, non-finite guards,
// CraftPass lifecycle/OOM rollback, and sharedColorPass coalescing.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import { skyPresetById } from '../sky/presets.ts';
import {
  CRAFT_PASS_ORDER,
  CRAFT_UNIFORM_FLOATS,
  computeCraftVisualUniformsInto,
  createCraftVisualState,
  MAX_TRAIL_INSTANCES,
  REDUCED_MOTION_MAX_ROLL_RAD,
  TRAIL_INSTANCE_FLOATS,
} from './particles.ts';
import * as localPassModule from './pass.ts';
import {
  CRAFT_HDR_CAP,
  CRAFT_ONEILL_SEAM_MARGIN,
  CRAFT_SHADER_F16_WGSL,
  CRAFT_SHADER_WGSL,
  CraftPass,
  craftOneillBandPairCount,
  createCraftPass,
  flag,
  isCraftPosInOneillWindow,
} from './pass.ts';

const ring = {
  radiusM: 1e6,
  widthM: 50_000,
  circumferenceM: 64 * 100_000,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.96, 0.9], angularRadiusRad: 0.005 },
} as unknown as RingSpec;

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

describe('render-craft discovery and order (#331)', () => {
  it('auto-discovers CraftPass strictly behind ?flags=craft at CRAFT_PASS_ORDER = 330', () => {
    expect(flag).toBe(CRAFT_FLAG);
    expect(CRAFT_PASS_ORDER).toBe(PASS_ORDER.clouds + 20);
    expect(CRAFT_PASS_ORDER).toBe(330);
    expect(CRAFT_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);

    const all = [{ id: 'craft', module: localPassModule }] satisfies PassEntry[];
    const craftEntry = all.find((e) => e.id === 'craft');
    expect(craftEntry).toBeDefined();
    expect(craftEntry?.module.flag).toBe(CRAFT_FLAG);

    const off = enabledPasses(all, new Set());
    expect(off.some((e) => e.id === 'craft')).toBe(false);

    const on = enabledPasses(all, new Set([CRAFT_FLAG]));
    expect(on.some((e) => e.id === 'craft')).toBe(true);

    const pass = createCraftPass();
    expect(pass.name).toBe('craft');
    expect(pass.order).toBe(330);
  });
});

describe('computeCraftVisualUniformsInto pure visual math (#331)', () => {
  it('emits zero draws when unmounted (tier none) or unboosted on foot (suit)', () => {
    const state = createCraftVisualState();
    const uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

    const walkRes = computeCraftVisualUniformsInto(
      state,
      makeTelemetry({ tier: 'none', speedMps: 6 }),
      1 / 60,
      16 / 9,
      'high',
      uniforms,
      instances,
    );
    expect(walkRes.shouldDraw).toBe(false);
    expect(walkRes.trailCount).toBe(0);

    const suitIdle = computeCraftVisualUniformsInto(
      state,
      makeTelemetry({ tier: 'suit', boostActive: false, speedMps: 12 }),
      1 / 60,
      16 / 9,
      'high',
      uniforms,
      instances,
    );
    expect(suitIdle.shouldDraw).toBe(false);
    expect(suitIdle.trailCount).toBe(0);

    const suitBoost = computeCraftVisualUniformsInto(
      state,
      makeTelemetry({ tier: 'suit', boostActive: true, speedMps: 38 }),
      1 / 60,
      16 / 9,
      'high',
      uniforms,
      instances,
    );
    expect(suitBoost.shouldDraw).toBe(true);
    expect(suitBoost.trailCount).toBeGreaterThan(0);
  });

  it('fades ship Mach glow to exact 0 in vacuum (airDensity === 0) and ramps cleanly in atmosphere', () => {
    const state = createCraftVisualState();
    const uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

    for (let i = 0; i < 60; i++) {
      computeCraftVisualUniformsInto(
        state,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 950,
          airDensity: 1.0,
          altAglM: 1200,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(uniforms[6]).toBeGreaterThan(0.9); // machGlow

    // Transition to vacuum (airDensity = 0): Mach glow decays cleanly to 0.
    for (let i = 0; i < 240; i++) {
      computeCraftVisualUniformsInto(
        state,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 1400,
          airDensity: 0.0,
          altAglM: 80_000,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(uniforms[5]).toBeLessThan(1e-4); // airDensity
    expect(uniforms[6]).toBe(0); // machGlow === 0 in vacuum
    expect(uniforms[24]).toBe(0); // groundWashIntensity === 0 in vacuum

    // Vacuum boost activates slipstream + orbitalWake while keeping machGlow & groundWash at exact 0.
    let vacBoostRes = { shouldDraw: false, trailCount: 0, frameVertCount: 0 };
    for (let i = 0; i < 60; i++) {
      vacBoostRes = computeCraftVisualUniformsInto(
        state,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 1800,
          airDensity: 0.0,
          altAglM: 90_000,
          boostActive: true,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(uniforms[6]).toBe(0); // machGlow stays exact 0 in vacuum
    expect(uniforms[24]).toBe(0); // groundWashIntensity stays exact 0 in vacuum
    expect(uniforms[25]).toBeGreaterThan(0.5); // slipstreamIntensity active during vacuum boost
    expect(uniforms[26]).toBeGreaterThan(0.8); // orbitalWakeIntensity active in vacuum
    expect(vacBoostRes.trailCount).toBeGreaterThan(0);
    // Every ship radial streak stays strictly outside the central 60% horizontal sightline (|xNdc| > 0.65),
    // including on narrow portrait mobile viewports (aspect < 1).
    for (const aspect of [16 / 9, 390 / 844]) {
      const checkRes = computeCraftVisualUniformsInto(
        state,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 1800,
          airDensity: 0.0,
          altAglM: 90_000,
          boostActive: true,
        }),
        1 / 60,
        aspect,
        'high',
        uniforms,
        instances,
      );
      expect(checkRes.trailCount).toBeGreaterThan(0);
      for (let i = 0; i < checkRes.trailCount; i++) {
        const o = i * TRAIL_INSTANCE_FLOATS;
        const xNdc = Math.abs(instances[o] ?? 0);
        const halfLen = instances[o + 2] ?? 0;
        expect(xNdc - halfLen).toBeGreaterThan(0.65);
      }
    }
  });

  it('switches flycycle low-altitude skim wake tint between dusty ochre and aerated cyan-white water spray', () => {
    const landState = createCraftVisualState();
    const waterState = createCraftVisualState();
    const uLand = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const uWater = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const iLand = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);
    const iWater = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

    let landRes = { shouldDraw: false, trailCount: 0 };
    let waterRes = { shouldDraw: false, trailCount: 0 };
    for (let i = 0; i < 60; i++) {
      landRes = computeCraftVisualUniformsInto(
        landState,
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 45,
          altAglM: 1.8,
          overWater: false,
        }),
        1 / 60,
        16 / 9,
        'high',
        uLand,
        iLand,
      );
      waterRes = computeCraftVisualUniformsInto(
        waterState,
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 45,
          altAglM: 1.8,
          overWater: true,
        }),
        1 / 60,
        16 / 9,
        'high',
        uWater,
        iWater,
      );
    }
    expect(landRes.shouldDraw).toBe(true);
    expect(landRes.trailCount).toBeGreaterThan(0);
    expect(waterRes.trailCount).toBeGreaterThan(0);
    // Land dust is warmer (R > B); water spray is cyan-white (B > R).
    expect(uLand[16]).toBeGreaterThan(uLand[18] ?? 1);
    expect(uWater[18]).toBeGreaterThan(uWater[16] ?? 1);

    // High altitude (> 6 m AGL) drops flycycle skim wake intensity to 0.
    for (let i = 0; i < 120; i++) {
      landRes = computeCraftVisualUniformsInto(
        landState,
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 45,
          altAglM: 25,
          overWater: false,
        }),
        1 / 60,
        16 / 9,
        'high',
        uLand,
        iLand,
      );
    }
    expect(uLand[7]).toBeLessThan(1e-3); // skimIntensity
    expect(landRes.trailCount).toBe(0);
  });

  it('honors reducedMotion roll clamp, suppresses dash streaks, and enforces monotonic >= 250 ms boost ramp (<= 3 Hz)', () => {
    const state = createCraftVisualState();
    const uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

    let prevBoost = 0;
    for (let i = 0; i < 90; i++) {
      const res = computeCraftVisualUniformsInto(
        state,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 600,
          boostActive: true,
          rollRad: 0.45,
          reducedMotion: true,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
      const boostRamp = uniforms[2] ?? 0;
      const roll = uniforms[3] ?? 0;
      expect(boostRamp).toBeGreaterThanOrEqual(prevBoost);
      expect(Math.abs(roll)).toBeLessThanOrEqual(REDUCED_MOTION_MAX_ROLL_RAD + 1e-6);
      expect(res.trailCount).toBe(0); // peripheral radial dash streaks disabled in reducedMotion
      prevBoost = boostRamp;
    }
    // After 10 frames (~167 ms), boost ramp must still be rising smoothly (tau >= 250 ms => < 0.7).
    const rampCheck = createCraftVisualState();
    for (let i = 0; i < 10; i++) {
      computeCraftVisualUniformsInto(
        rampCheck,
        makeTelemetry({ tier: 'suit', boostActive: true, speedMps: 30 }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(uniforms[2]).toBeGreaterThan(0.2);
    expect(uniforms[2]).toBeLessThan(0.65);

    // Monotonic fall on cutoff (zero oscillation / strobe).
    let prevFall = uniforms[2] ?? 1;
    for (let i = 0; i < 60; i++) {
      computeCraftVisualUniformsInto(
        rampCheck,
        makeTelemetry({ tier: 'suit', boostActive: false, speedMps: 10 }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
      expect(uniforms[2] ?? 1).toBeLessThanOrEqual(prevFall + 1e-7);
      prevFall = uniforms[2] ?? 0;
    }
  });

  it('sanitizes NaN and Infinity telemetry inputs without leaking non-finite floats', () => {
    const state = createCraftVisualState();
    const uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

    const res = computeCraftVisualUniformsInto(
      state,
      makeTelemetry({
        tier: 'flycycle',
        mounted: true,
        speedMps: Number.NaN,
        altAglM: Number.NEGATIVE_INFINITY,
        energy: Number.NaN,
        airDensity: Number.POSITIVE_INFINITY,
        rollRad: Number.NaN,
        boostActive: true,
      }),
      Number.NaN,
      Number.NaN,
      'high',
      uniforms,
      instances,
    );
    expect(res.shouldDraw).toBe(true);
    for (let i = 0; i < uniforms.length; i++) {
      expect(Number.isFinite(uniforms[i])).toBe(true);
    }
    for (let i = 0; i < res.trailCount * TRAIL_INSTANCE_FLOATS; i++) {
      expect(Number.isFinite(instances[i])).toBe(true);
    }
  });

  it('emits volumetric boost slipstream ribbons, orbital wake shimmer, and altitude/vacuum-gated ground-wash dust (#1104)', () => {
    const uniforms = new Float32Array(CRAFT_UNIFORM_FLOATS);
    const instances = new Float32Array(MAX_TRAIL_INSTANCES * TRAIL_INSTANCE_FLOATS);

    // 1. Flycycle boosting at low altitude in atmosphere emits BOTH dust puffs (>0 alpha) and slipstream ribbons (<0 alpha).
    const flyState = createCraftVisualState();
    let res = { shouldDraw: false, trailCount: 0, frameVertCount: 0 };
    for (let i = 0; i < 45; i++) {
      res = computeCraftVisualUniformsInto(
        flyState,
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 65,
          altAglM: 3.0,
          airDensity: 1.0,
          boostActive: true,
          overWater: false,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(flyState.groundWashIntensity).toBeGreaterThan(0.5);
    expect(flyState.slipstreamIntensity).toBeGreaterThan(0.7);
    expect(flyState.orbitalWakeIntensity).toBe(0);
    expect(uniforms[24]).toBeCloseTo(flyState.groundWashIntensity, 5);
    expect(uniforms[25]).toBeCloseTo(flyState.slipstreamIntensity, 5);
    let dustCount = 0;
    let ribbonCount = 0;
    for (let i = 0; i < res.trailCount; i++) {
      const xNdc = instances[i * TRAIL_INSTANCE_FLOATS] ?? 0;
      const alpha = instances[i * TRAIL_INSTANCE_FLOATS + 7] ?? 0;
      if (alpha > 0) {
        dustCount++;
      } else if (alpha < 0) {
        ribbonCount++;
        // Ribbons stay strictly outside the central sightline.
        expect(Math.abs(xNdc)).toBeGreaterThanOrEqual(0.72);
      }
    }
    expect(dustCount).toBeGreaterThan(0);
    expect(ribbonCount).toBeGreaterThan(0);

    // 2. Low-altitude ship in atmosphere produces ground-wash dust; exact 0 dust in vacuum AND at high altitude.
    const shipState = createCraftVisualState();
    for (let i = 0; i < 45; i++) {
      res = computeCraftVisualUniformsInto(
        shipState,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 90,
          altAglM: 8.0,
          airDensity: 1.0,
          boostActive: true,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(shipState.groundWashIntensity).toBeGreaterThan(0.6);

    // Exact 0 ground-wash dust in vacuum (even at 2 m AGL with boost active!).
    const vacShip = createCraftVisualState();
    for (let i = 0; i < 45; i++) {
      computeCraftVisualUniformsInto(
        vacShip,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 90,
          altAglM: 2.0,
          airDensity: 0.0,
          boostActive: true,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(vacShip.groundWashIntensity).toBe(0);
    expect(uniforms[24]).toBe(0);
    expect(vacShip.machGlow).toBe(0);

    // High altitude (> 45 m AGL) in atmosphere: exact 0 ground-wash dust, orbital wake activates at orbital altitude.
    const orbitalShip = createCraftVisualState();
    for (let i = 0; i < 60; i++) {
      computeCraftVisualUniformsInto(
        orbitalShip,
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 980,
          altAglM: 40_000,
          airDensity: 0.0,
          boostActive: false,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(orbitalShip.groundWashIntensity).toBe(0);
    expect(orbitalShip.machGlow).toBe(0);
    expect(orbitalShip.orbitalWakeIntensity).toBeGreaterThan(0.9);
    expect(uniforms[26]).toBeGreaterThan(0.9);

    // 3. reducedMotion suppresses all fast slipstream ribbons and attenuates washAlphaScale.
    const rmFly = createCraftVisualState();
    for (let i = 0; i < 30; i++) {
      res = computeCraftVisualUniformsInto(
        rmFly,
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 85,
          altAglM: 2.0,
          airDensity: 1.0,
          boostActive: true,
          reducedMotion: true,
        }),
        1 / 60,
        16 / 9,
        'high',
        uniforms,
        instances,
      );
    }
    expect(uniforms[31]).toBeCloseTo(0.35, 5);
    for (let i = 0; i < res.trailCount; i++) {
      expect(instances[i * TRAIL_INSTANCE_FLOATS + 7]).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('CraftPass lifecycle, OOM safety, and sharedColorPass coalescing (#331)', () => {
  it('fences mid-init destroy(), cleans partial OOM allocations, coalesces depthless sharedColorPass, and skips draws when unmounted', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 });
    try {
      const makeMockDevice = (opts?: { deferPipelines?: boolean; failOnBufferCall?: number }) => {
        const buffers: Array<{ label: string; destroyed: boolean }> = [];
        const resolveGates: Array<() => void> = [];
        let bufCalls = 0;
        const device = {
          createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
          createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
          createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
          createRenderPipelineAsync: vi.fn(async () => {
            if (opts?.deferPipelines) {
              await new Promise<void>((resolve) => {
                resolveGates.push(resolve);
              });
            }
            return {} as GPURenderPipeline;
          }),
          createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
          createBuffer: vi.fn((desc: { label?: string }) => {
            bufCalls++;
            if (opts?.failOnBufferCall && bufCalls === opts.failOnBufferCall) {
              throw new Error('craft buffer oom');
            }
            const rec = { label: desc.label ?? '', destroyed: false };
            buffers.push(rec);
            return {
              destroy: () => {
                rec.destroyed = true;
              },
            } as unknown as GPUBuffer;
          }),
          queue: { writeBuffer: vi.fn() },
        } as unknown as GPUDevice;
        return { device, buffers, resolveGates };
      };

      // 1. Mid-init destroy() prevents zombie GPU buffer allocation.
      const deferred = makeMockDevice({ deferPipelines: true });
      const pass1 = new CraftPass();
      const initPromise = pass1.init(deferred.device, ring);
      expect(deferred.resolveGates).toHaveLength(2);
      pass1.destroy();
      for (const r of deferred.resolveGates) r();
      await initPromise;
      expect(deferred.buffers).toHaveLength(0);

      // 2. Partial post-await buffer OOM destroys previously created buffers.
      const failing = makeMockDevice({ failOnBufferCall: 2 });
      const pass2 = new CraftPass();
      await expect(pass2.init(failing.device, ring)).rejects.toThrow('craft buffer oom');
      expect(failing.buffers).toHaveLength(1);
      expect(failing.buffers[0]?.destroyed).toBe(true);

      // 3. Zero draws when unmounted, coalesces when sharedColorPass hasDepth=false, falls back when hasDepth=true.
      const ok = makeMockDevice();
      const pass3 = new CraftPass();
      await pass3.init(ok.device, ring);

      const sharedDraw = vi.fn();
      const sharedPass = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn(),
        setBindGroup: vi.fn(),
        draw: sharedDraw,
      } as unknown as GPURenderPassEncoder;

      const ownDraw = vi.fn();
      const ownEnd = vi.fn();
      const encoder = {
        beginRenderPass: vi.fn(() => ({
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: ownDraw,
          end: ownEnd,
        })),
      } as unknown as GPUCommandEncoder;

      const baseCtx = {
        encoder,
        frameUniforms: {} as GPUBuffer,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        width: 1920,
        height: 1080,
        quality: 'high',
        timeS: 1,
        ring,
        origin: { absS: 0, u: 0 },
        view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
        sharedColorPass: { encoder: sharedPass, hasDepth: false },
      } as unknown as HifiFrameContext;

      // Unmounted default: 0 GPU draws and 0 render passes.
      pass3.encode(baseCtx);
      expect(sharedDraw).not.toHaveBeenCalled();
      expect(encoder.beginRenderPass).not.toHaveBeenCalled();

      // Mounted flycycle over water: coalesces directly into depthless sharedColorPass.
      pass3.setCraftState(
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 45,
          altAglM: 1.5,
          overWater: true,
        }),
      );
      pass3.encode({ ...baseCtx, timeS: 1.016 } as HifiFrameContext);
      expect(encoder.beginRenderPass).not.toHaveBeenCalled();
      expect(sharedDraw).toHaveBeenCalled();
      expect(pass3.stats.coalesced).toBe(true);
      expect(pass3.stats.drawnFrameVerts).toBe(6);
      expect(pass3.stats.drawnTrails).toBeGreaterThan(0);

      // sharedColorPass with hasDepth=true falls back safely to standalone depthless pass.
      pass3.encode({
        ...baseCtx,
        timeS: 1.032,
        sharedColorPass: { encoder: sharedPass, hasDepth: true },
      } as HifiFrameContext);
      expect(encoder.beginRenderPass).toHaveBeenCalledTimes(1);
      expect(ownDraw).toHaveBeenCalled();
      expect(ownEnd).toHaveBeenCalledTimes(1);
      expect(pass3.stats.coalesced).toBe(false);

      // 4. TAA dynres coalesced viewport/scissor uses targets.internalWidth/Height and standalone finally clears colorAttachment.view (#1425).
      expect(CRAFT_SHADER_WGSL).toContain(
        'let invH = select(frame.viewport.w, frame.internalSize.w, frame.internalSize.y > 0.5);',
      );
      const vpMock = sharedPass.setViewport as ReturnType<typeof vi.fn>;
      const scMock = sharedPass.setScissorRect as ReturnType<typeof vi.fn>;
      vpMock.mockClear();
      scMock.mockClear();
      pass3.encode({
        ...baseCtx,
        timeS: 1.048,
        targets: {
          internalWidth: 960,
          internalHeight: 540,
          outputWidth: 1920,
          outputHeight: 1080,
          views: {},
        },
      } as unknown as HifiFrameContext);
      expect(vpMock).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
      expect(scMock).toHaveBeenCalledWith(0, 0, 960, 540);

      let capturedDesc: GPURenderPassDescriptor | undefined;
      let throwEnds = 0;
      const throwingEncoder = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          capturedDesc = desc;
          return {
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(() => {
              throw new Error('craft draw boom');
            }),
            end: vi.fn(() => {
              throwEnds++;
            }),
          };
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass3.encode({
          ...baseCtx,
          encoder: throwingEncoder,
          timeS: 1.064,
          sharedColorPass: undefined,
        } as unknown as HifiFrameContext),
      ).toThrow('craft draw boom');
      expect(throwEnds).toBe(1);
      const att = capturedDesc?.colorAttachments
        ? Array.from(capturedDesc.colorAttachments)[0]
        : undefined;
      expect(att?.view).toBeUndefined();

      // 5. Partial/invalid targets dimensions fall back to ctx.width/height, sync pipeline fallback works, and WGSL guards pow(0)/normalize (#1612).
      vpMock.mockClear();
      scMock.mockClear();
      pass3.encode({
        ...baseCtx,
        timeS: 1.08,
        targets: {
          internalWidth: Number.NaN,
          internalHeight: 0,
          outputWidth: 1920,
          outputHeight: 1080,
          views: {},
        },
      } as unknown as HifiFrameContext);
      expect(vpMock).toHaveBeenCalledWith(0, 0, 1920, 1080, 0, 1);
      expect(scMock).toHaveBeenCalledWith(0, 0, 1920, 1080);

      const syncPipelines = vi.fn(() => ({}) as GPURenderPipeline);
      const syncDevice = {
        ...ok.device,
        createRenderPipelineAsync: undefined,
        createRenderPipeline: syncPipelines,
      } as unknown as GPUDevice;
      const passSync = new CraftPass();
      await passSync.init(syncDevice, ring);
      expect(syncPipelines).toHaveBeenCalledTimes(2);
      passSync.destroy();

      expect(CRAFT_SHADER_WGSL).toContain('fn safeNormalizeCraft');
      expect(CRAFT_SHADER_WGSL).toContain('inverseSqrt(max(len2, 1e-8))');
      expect(CRAFT_SHADER_WGSL).not.toMatch(/\bpow\s*\(/);
      expect(CRAFT_SHADER_WGSL).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      expect(CRAFT_SHADER_WGSL).toContain('if (ndoth > 1e-6)');
      expect(CRAFT_SHADER_WGSL).not.toContain('pow(1.0 - ndotv, 4.0)');
      expect(CRAFT_SHADER_WGSL).not.toContain('pow(1.0 - min(yNorm / 0.24, 1.0), 2.0)');
      expect(CRAFT_SHADER_WGSL).not.toContain('pow(max((yNorm - 0.80) / 0.20, 0.0), 2.0)');
      expect(CRAFT_SHADER_WGSL).not.toContain('let n = normalize(normal)');

      pass3.destroy();
      expect(ok.buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('suppresses procedural silhouette when external 3D model is active while keeping trails, and hardens end()/destroy() teardown (#1809)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 });
    try {
      const destroyedLabels: string[] = [];
      const writeBuffer = vi.fn();
      const device = {
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync: vi.fn(async (desc: { label?: string }) => ({
          label: desc.label ?? '',
        })),
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createBuffer: vi.fn((desc: { label?: string }) => ({
          destroy() {
            destroyedLabels.push(desc.label ?? 'buf');
            throw new Error(`lost device destroy ${desc.label ?? ''}`);
          },
        })),
        queue: { writeBuffer },
      } as unknown as GPUDevice;

      const pass = new CraftPass();
      expect(pass.hasExternalModelTier('ship')).toBe(false);
      expect(pass.hasExternalModelTier('none')).toBe(false);
      pass.setExternalModelTier('none', true);
      expect(pass.hasExternalModelTier('none')).toBe(false);

      await pass.init(device, ring);

      const drawPipelines: string[] = [];
      const sharedPass = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn((p: { label: string }) => {
          drawPipelines.push(p.label);
        }),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
      } as unknown as GPURenderPassEncoder;

      const makeCtx = (timeS: number, extra?: Partial<HifiFrameContext>): HifiFrameContext =>
        ({
          encoder: {
            beginRenderPass: vi.fn(),
          } as unknown as GPUCommandEncoder,
          frameUniforms: {} as GPUBuffer,
          colorView: { tag: 'color' } as unknown as GPUTextureView,
          depthView: { tag: 'depth' } as unknown as GPUTextureView,
          width: 1280,
          height: 720,
          quality: 'high',
          timeS,
          ring,
          origin: { absS: 0, u: 0 },
          view: { ts0: 0, s: 0, u: 0, h: 10, yaw: 0, pitch: 0, fovRad: 1 },
          sharedColorPass: { encoder: sharedPass, hasDepth: false },
          ...extra,
        }) as unknown as HifiFrameContext;

      // 1. Default (external model off): hovering ship draws its procedural 24-vertex frame.
      pass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 0,
          altAglM: 120,
          boostActive: false,
          airDensity: 1,
        }),
      );
      pass.encode(makeCtx(1.0));
      expect(pass.stats.externalModelReplaced).toBe(false);
      expect(pass.stats.drawnFrameVerts).toBe(24);
      expect(drawPipelines).toContain('craft.frame');

      // 2. External 3D model active on 'ship' while hovering (0 trails): skips ALL GPU work.
      pass.setExternalModelTiers(['ship']);
      expect(pass.hasExternalModelTier('ship')).toBe(true);
      expect(pass.hasExternalModelTier('flycycle')).toBe(false);
      writeBuffer.mockClear();
      drawPipelines.length = 0;
      pass.encode(makeCtx(1.016));
      expect(pass.stats.externalModelReplaced).toBe(true);
      expect(pass.stats.drawnFrameVerts).toBe(0);
      expect(pass.stats.drawnTrails).toBe(0);
      expect(pass.stats.active).toBe(false);
      expect(writeBuffer).not.toHaveBeenCalled();
      expect(drawPipelines).toEqual([]);

      // 3. External 3D model active on 'ship' while boosting at high speed: keeps trails, suppresses frame.
      pass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 420,
          velS: 420,
          altAglM: 80,
          boostActive: true,
          airDensity: 1,
        }),
      );
      drawPipelines.length = 0;
      pass.encode(makeCtx(1.032));
      expect(pass.stats.externalModelReplaced).toBe(true);
      expect(pass.stats.drawnFrameVerts).toBe(0);
      expect(pass.stats.drawnTrails).toBeGreaterThan(0);
      expect(pass.stats.active).toBe(true);
      expect(drawPipelines).toEqual(['craft.trails']);

      // 4. Clearing external model tiers restores procedural frame immediately.
      pass.setExternalModelTiers(null);
      expect(pass.hasExternalModelTier('ship')).toBe(false);
      drawPipelines.length = 0;
      pass.encode(makeCtx(1.048));
      expect(pass.stats.externalModelReplaced).toBe(false);
      expect(pass.stats.drawnFrameVerts).toBe(24);
      expect(drawPipelines).toContain('craft.frame');

      // 5. Standalone rp.end() throwing still clears #colorAttachment.view.
      let capturedDesc: GPURenderPassDescriptor | undefined;
      const endThrowsEncoder = {
        beginRenderPass: vi.fn((desc: GPURenderPassDescriptor) => {
          capturedDesc = desc;
          return {
            setPipeline: vi.fn(),
            setBindGroup: vi.fn(),
            draw: vi.fn(),
            end: vi.fn(() => {
              throw new Error('craft rp.end boom');
            }),
          };
        }),
      } as unknown as GPUCommandEncoder;
      expect(() =>
        pass.encode(
          makeCtx(1.064, {
            encoder: endThrowsEncoder,
            sharedColorPass: undefined,
          }),
        ),
      ).toThrow('craft rp.end boom');
      const att = capturedDesc?.colorAttachments
        ? Array.from(capturedDesc.colorAttachments)[0]
        : undefined;
      expect(att?.view).toBeUndefined();

      // 6. Throwing buffer.destroy() calls are isolated so both buffers are destroyed cleanly.
      expect(() => pass.destroy()).not.toThrow();
      expect(destroyedLabels).toEqual(['craft.params', 'craft.trails']);

      // 7. WGSL optimization contract: frame-uniform lighting, half-vector & roll trig live in vsFrame,
      //    hull normals normalize once inside shadeCraftMetal, and fsTrail rejects v2 >= 1 before smoothsteps.
      const fsStart = CRAFT_SHADER_WGSL.indexOf('fn fsFrame(');
      const vsSection = CRAFT_SHADER_WGSL.slice(0, fsStart);
      const fsSection = CRAFT_SHADER_WGSL.slice(fsStart);
      expect(vsSection).toContain('viewSpaceSunDir()');
      expect(vsSection).toContain('cos(roll)');
      expect(vsSection).toContain('sin(roll)');
      expect(vsSection).toContain('sunHWrap');
      expect(fsSection).not.toContain('viewSpaceSunDir()');
      expect(fsSection).not.toContain('cos(roll)');
      expect(fsSection).not.toContain('sin(roll)');
      expect(fsSection).toContain('if (v2 >= 1.0) {\n      discard;\n    }');
      expect(CRAFT_SHADER_WGSL).toContain('ax >= halfSpan + aa || abs(dy) >= halfThick + aa * 0.7');
      expect(CRAFT_SHADER_WGSL).toContain('ax < 0.0032');
      expect(CRAFT_SHADER_WGSL).toContain('ax < 0.0034');

      // 8. Defensive telemetry/tiers/ctx guards do not throw and clear frame stats safely.
      const guardPass = new CraftPass();
      await guardPass.init(device, ring);
      expect(() => guardPass.setCraftState(null as unknown as CraftTelemetry)).not.toThrow();
      expect(() =>
        guardPass.setExternalModelTiers(
          123 as unknown as Parameters<CraftPass['setExternalModelTiers']>[0],
        ),
      ).not.toThrow();
      guardPass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 50,
          altAglM: 120,
          airDensity: 1,
        }),
      );
      guardPass.encode(makeCtx(2.0));
      expect(guardPass.stats.drawnFrameVerts).toBe(24);
      guardPass.encode(makeCtx(2.016, { width: Number.NaN }));
      expect(guardPass.stats).toMatchObject({
        active: false,
        drawnFrameVerts: 0,
        drawnTrails: 0,
        coalesced: false,
        externalModelReplaced: false,
      });
      guardPass.destroy();

      // 9. Standalone fallback applies HiFi-TAA dynamic resolution viewport/scissor and skips cleanly on missing frameUniforms/colorView.
      const standalonePass = new CraftPass();
      await standalonePass.init(device, ring);
      standalonePass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 50,
          altAglM: 120,
          airDensity: 1,
        }),
      );
      const standaloneSetViewport = vi.fn();
      const standaloneSetScissorRect = vi.fn();
      const standaloneEncoder = {
        beginRenderPass: vi.fn(() => ({
          setViewport: standaloneSetViewport,
          setScissorRect: standaloneSetScissorRect,
          setPipeline: vi.fn(),
          setBindGroup: vi.fn(),
          draw: vi.fn(),
          end: vi.fn(),
        })),
      } as unknown as GPUCommandEncoder;
      standalonePass.encode(
        makeCtx(2.032, {
          encoder: standaloneEncoder,
          sharedColorPass: undefined,
          targets: {
            internalWidth: 960,
            internalHeight: 540,
            outputWidth: 1920,
            outputHeight: 1080,
            views: {},
          } as unknown as HifiFrameContext['targets'],
        }),
      );
      expect(standaloneSetViewport).toHaveBeenCalledWith(0, 0, 960, 540, 0, 1);
      expect(standaloneSetScissorRect).toHaveBeenCalledWith(0, 0, 960, 540);
      expect(standalonePass.stats.coalesced).toBe(false);
      expect(standalonePass.stats.drawnFrameVerts).toBe(24);

      standalonePass.encode(
        makeCtx(2.048, {
          encoder: standaloneEncoder,
          sharedColorPass: undefined,
          colorView: undefined as unknown as GPUTextureView,
        }),
      );
      expect(standalonePass.stats.drawnFrameVerts).toBe(0);
      standalonePass.encode(
        makeCtx(2.064, {
          frameUniforms: undefined as unknown as GPUBuffer,
        }),
      );
      expect(standalonePass.stats.drawnFrameVerts).toBe(0);
      standalonePass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('specializes frame and trail pipelines asynchronously by tier/state while preserving fallback and destroy safety (#736)', async () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', { UNIFORM: 64, STORAGE: 128, COPY_DST: 8 });
    try {
      expect(CRAFT_SHADER_WGSL).toContain('override C_USE_SPEC: bool = false;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_TIER: u32 = 0u;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_HAS_ROLL: bool = true;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_HAS_MACH: bool = true;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_HAS_PULSE: bool = true;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_HAS_WAKE: bool = true;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_HAS_WASH: bool = true;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_REDUCED_MOTION: bool = false;');
      expect(CRAFT_SHADER_WGSL).toContain('override C_TRAIL_KIND: u32 = 0u;');
      expect(CRAFT_SHADER_WGSL).toContain(
        '@location(1) @interpolate(flat, either) colorAlpha: vec4<f32>,',
      );
      expect(CRAFT_SHADER_WGSL).toContain('if (peak * longTaper <= 0.002)');

      interface PipeCall {
        label?: string;
        vEntry?: string;
        fEntry?: string;
        vConst?: Record<string, number>;
        fConst?: Record<string, number>;
        resolve: (p: GPURenderPipeline) => void;
        reject: (err: unknown) => void;
      }
      const pipeCalls: PipeCall[] = [];
      let failNext = false;
      const createRenderPipelineAsync = vi.fn(
        (desc: {
          label?: string;
          vertex: { entryPoint?: string; constants?: Record<string, number> };
          fragment: { entryPoint?: string; constants?: Record<string, number> };
        }) => {
          if (failNext) {
            failNext = false;
            return Promise.reject(new Error('spec compile fail'));
          }
          return new Promise<GPURenderPipeline>((resolve, reject) => {
            pipeCalls.push({
              label: desc.label,
              vEntry: desc.vertex.entryPoint,
              fEntry: desc.fragment.entryPoint,
              vConst: desc.vertex.constants,
              fConst: desc.fragment.constants,
              resolve,
              reject,
            });
          });
        },
      );

      const device = {
        createBindGroupLayout: vi.fn(() => ({}) as GPUBindGroupLayout),
        createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
        createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
        createRenderPipelineAsync,
        createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
        createBuffer: vi.fn(() => ({ destroy: vi.fn() }) as unknown as GPUBuffer),
        queue: { writeBuffer: vi.fn() },
      } as unknown as GPUDevice;

      const pass = new CraftPass();
      const initP = pass.init(device, ring);
      expect(pipeCalls).toHaveLength(2);
      const baseFrame = { label: 'craft.frame', tag: 'base-frame' } as unknown as GPURenderPipeline;
      const baseTrails = {
        label: 'craft.trails',
        tag: 'base-trails',
      } as unknown as GPURenderPipeline;
      pipeCalls[0]?.resolve(baseFrame);
      pipeCalls[1]?.resolve(baseTrails);
      await initP;

      const usedPipes: Array<{ label: string; tag?: string }> = [];
      const sharedPass = {
        setViewport: vi.fn(),
        setScissorRect: vi.fn(),
        setPipeline: vi.fn((p: { label: string; tag?: string }) => {
          usedPipes.push(p);
        }),
        setBindGroup: vi.fn(),
        draw: vi.fn(),
      } as unknown as GPURenderPassEncoder;

      const mkCtx = (timeS: number): HifiFrameContext =>
        ({
          encoder: { beginRenderPass: vi.fn() } as unknown as GPUCommandEncoder,
          frameUniforms: {} as GPUBuffer,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          width: 1920,
          height: 1080,
          quality: 'high',
          timeS,
          ring,
          origin: { absS: 0, u: 0 },
          view: { ts0: 0, s: 0, u: 0, h: 1200, yaw: 0, pitch: 0, fovRad: 1 },
          sharedColorPass: { encoder: sharedPass, hasDepth: false },
        }) as unknown as HifiFrameContext;

      // 1. Ship atmospheric Mach boost: emits 1 specialized frame + 1 specialized slipstream trail.
      pass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 880,
          airDensity: 1,
          altAglM: 1200,
          boostActive: true,
          rollRad: 0.15,
        }),
      );
      usedPipes.length = 0;
      pass.encode(mkCtx(1.0));
      // Frame 0 uses baseline fallbacks while async specialization compiles.
      expect(usedPipes.map((p) => p.tag)).toEqual(['base-trails', 'base-frame']);
      expect(pipeCalls).toHaveLength(4);
      const specFrameCall = pipeCalls[2];
      const specTrailCall = pipeCalls[3];
      if (!specFrameCall || !specTrailCall) throw new Error('expected specialized calls');
      expect(specFrameCall.label).toBe('craft.frame');
      expect(specFrameCall.vConst).toEqual({
        C_USE_SPEC: 1,
        C_TIER: 3,
        C_HAS_ROLL: 1,
        C_HAS_WASH: 0,
      });
      expect(specFrameCall.fConst).toEqual({
        C_USE_SPEC: 1,
        C_TIER: 3,
        C_HAS_ROLL: 1,
        C_HAS_MACH: 1,
        C_HAS_PULSE: 0,
        C_HAS_WAKE: 1,
        C_HAS_WASH: 0,
        C_REDUCED_MOTION: 0,
      });
      expect(specTrailCall.label).toBe('craft.trails');
      expect(specTrailCall.vConst).toEqual({ C_USE_SPEC: 1, C_TIER: 3, C_TRAIL_KIND: 1 });
      expect(specTrailCall.fConst).toEqual({
        C_USE_SPEC: 1,
        C_REDUCED_MOTION: 0,
        C_TRAIL_KIND: 1,
      });

      // Deduplicated while pending on repeat frame.
      pass.encode(mkCtx(1.016));
      expect(pipeCalls).toHaveLength(4);

      const specFrame = { label: 'craft.frame', tag: 'spec-frame' } as unknown as GPURenderPipeline;
      const specTrails = {
        label: 'craft.trails',
        tag: 'spec-trails',
      } as unknown as GPURenderPipeline;
      specFrameCall.resolve(specFrame);
      specTrailCall.resolve(specTrails);
      await Promise.resolve();

      usedPipes.length = 0;
      pass.encode(mkCtx(1.032));
      expect(usedPipes.map((p) => p.tag)).toEqual(['spec-trails', 'spec-frame']);

      // 2. Async rejection fallback preserves baseline rendering without crashing or retrying on every frame.
      failNext = true;
      pass.setCraftState(
        makeTelemetry({
          tier: 'flycycle',
          mounted: true,
          speedMps: 95,
          altAglM: 1.5,
          overWater: true,
          boostActive: true,
        }),
      );
      usedPipes.length = 0;
      pass.encode(mkCtx(1.048));
      await Promise.resolve();
      expect(usedPipes.map((p) => p.tag)).toEqual(['base-trails', 'base-frame']);
      const callCountAfterFail = createRenderPipelineAsync.mock.calls.length;
      pass.encode(mkCtx(1.064));
      expect(createRenderPipelineAsync.mock.calls.length).toBe(callCountAfterFail);

      // 3. Stale async specialization settled after destroy() + re-init() is discarded safely.
      pass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 120,
          altAglM: 400,
          airDensity: 1,
          boostActive: false,
          rollRad: 0,
        }),
      );
      pass.encode(mkCtx(1.08));
      const staleCall = pipeCalls[pipeCalls.length - 1];
      if (!staleCall) throw new Error('expected stale specialization call');
      pass.destroy();
      const reInitP = pass.init(device, ring);
      const reBaseFrame = {
        label: 'craft.frame',
        tag: 're-base-f',
      } as unknown as GPURenderPipeline;
      const reBaseTrails = {
        label: 'craft.trails',
        tag: 're-base-t',
      } as unknown as GPURenderPipeline;
      pipeCalls[pipeCalls.length - 2]?.resolve(reBaseFrame);
      pipeCalls[pipeCalls.length - 1]?.resolve(reBaseTrails);
      await reInitP;

      const stalePipe = { label: 'craft.frame', tag: 'stale-spec' } as unknown as GPURenderPipeline;
      staleCall.resolve(stalePipe);
      await Promise.resolve();

      usedPipes.length = 0;
      pass.encode(mkCtx(2.0));
      expect(usedPipes.every((p) => p.tag !== 'stale-spec')).toBe(true);
      pass.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('supports shader-f16 power-free metallic catchlights & hue-safe HDR cap, freezes reducedMotion uniforms 0-byte, and awaits pending async pipelines cleanly', async () => {
    // 1. WGSL f16/f32 polish invariants (zero pow(), zero derivatives, NaN/+Inf-safe HDR cap, [0, 64] pre-cast clamps).
    expect(CRAFT_HDR_CAP).toBe(2.6);
    expect(CRAFT_SHADER_F16_WGSL).toContain('enable f16;');
    expect(CRAFT_SHADER_F16_WGSL).toContain('alias cf16 = f16;');
    expect(CRAFT_SHADER_F16_WGSL).toContain('const CRAFT_HDR_CAP: f32 = 2.6;');
    expect(CRAFT_SHADER_F16_WGSL).toContain('fn hdrClampCraft(rgb: vec3<f32>) -> vec3<f32>');
    expect(CRAFT_SHADER_F16_WGSL).toContain(
      'let sunKeyH = cvec3(clamp(sunKey, vec3<f32>(0.0), vec3<f32>(64.0)));',
    );
    expect(CRAFT_SHADER_F16_WGSL).toContain('let starCanopyGlint =');
    for (const src of [CRAFT_SHADER_WGSL, CRAFT_SHADER_F16_WGSL]) {
      const noComments = src.replace(/\/\/[^\n]*/g, '');
      expect(noComments).not.toMatch(/\bpow\s*\(/);
      expect(noComments).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);
      for (const m of noComments.matchAll(
        /smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,/g,
      )) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }
    }
    expect(CRAFT_SHADER_WGSL).not.toContain('enable f16;');

    // Runs cleanly with ZERO global WebGPU enum stubs (safe numeric bitflag fallbacks).
    vi.unstubAllGlobals();
    try {
      const writes: Float32Array[] = [];
      const shaderCodes: string[] = [];
      const pendingResolvers: Array<(p: GPURenderPipeline) => void> = [];
      let callIdx = 0;

      const makeDevice = (hasF16: boolean) =>
        ({
          features: new Set(hasF16 ? ['shader-f16'] : []),
          createBindGroupLayout: () => ({}),
          createPipelineLayout: () => ({}),
          createShaderModule: (desc: { code: string }) => {
            shaderCodes.push(desc.code);
            return {};
          },
          createRenderPipelineAsync: () => {
            const idx = callIdx++;
            if (idx < 2) return Promise.resolve({} as GPURenderPipeline);
            return new Promise<GPURenderPipeline>((resolve) => {
              pendingResolvers.push(resolve);
            });
          },
          createBuffer: () => ({ destroy: () => {} }),
          createBindGroup: () => ({}),
          queue: {
            writeBuffer: (_buf: unknown, _off: number, data: ArrayBufferView) => {
              if (data instanceof Float32Array && data.length === CRAFT_UNIFORM_FLOATS) {
                writes.push(new Float32Array(data));
              }
            },
          },
        }) as unknown as GPUDevice;

      const devF16 = makeDevice(true);
      const pass = createCraftPass({ reducedMotion: true });
      expect(pass.reducedMotion).toBe(true);
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      await pass.init(devF16, ring);
      expect(pass.usingF16).toBe(true);
      expect(pass.lastUsedF16).toBe(true);
      expect(shaderCodes[0]).toContain('enable f16;');

      const rpEnc = {
        setViewport: () => {},
        setScissorRect: () => {},
        setPipeline: () => {},
        setBindGroup: () => {},
        draw: () => {},
        end: () => {},
      } as unknown as GPURenderPassEncoder;
      const mkCtx = (timeS: number) =>
        ({
          device: devF16,
          encoder: { beginRenderPass: () => rpEnc } as unknown as GPUCommandEncoder,
          colorView: {} as GPUTextureView,
          depthView: {} as GPUTextureView,
          frameUniforms: {} as GPUBuffer,
          width: 1280,
          height: 720,
          view: { ts0: 0, s: 0, u: 0, h: 1200, yaw: 0, pitch: 0.1, fovRad: 1.1 },
          origin: { absS: 0, u: 0, h: 0 },
          ring,
          quality: 'high',
          timeS,
        }) as unknown as HifiFrameContext;

      pass.setCraftState(
        makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: 880,
          altAglM: 1200,
          airDensity: 1.0,
          boostActive: true,
          reducedMotion: false,
        }),
      );
      // Warm up ramps to steady state.
      for (let i = 0; i < 240; i++) pass.encode(mkCtx(1 + i / 60));
      const lastWarm = writes[writes.length - 1];
      expect(lastWarm?.[10]).toBe(1);
      expect(lastWarm?.[11]).toBe(0);
      writes.length = 0;
      pass.encode(mkCtx(10));
      expect(pass.lastUploadedBytes).toBe(0);
      pass.encode(mkCtx(610));
      expect(pass.lastUploadedBytes).toBe(0);
      expect(writes).toHaveLength(0);

      // Pending specialized pipeline tracking & waitForPendingPipelines() across resolve & destroy().
      expect(pass.pendingSpecializedPipelineCount).toBe(1);
      let resolved = false;
      const waitP = pass.waitForPendingPipelines().then(() => {
        resolved = true;
      });
      await Promise.resolve();
      expect(resolved).toBe(false);
      pendingResolvers[0]?.({} as GPURenderPipeline);
      await waitP;
      expect(resolved).toBe(true);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);

      // Disable reducedMotion -> triggers a new specialized compile; destroy() wakes waiter without hanging.
      pass.setReducedMotion(false);
      expect(pass.reducedMotion).toBe(false);
      pass.encode(mkCtx(610.016));
      expect(pass.pendingSpecializedPipelineCount).toBeGreaterThanOrEqual(1);
      const destroyWait = pass.waitForPendingPipelines();
      pass.destroy();
      await destroyWait;
      expect(pass.usingF16).toBe(false);
      expect(pass.lastUsedF16).toBe(false);
      expect(pass.lastUploadedBytes).toBe(0);
      expect(pass.pendingSpecializedPipelineCount).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('suppresses phantom ground-wash dust & water spray over O’Neill Option B glass bays (explicit & defaulted oneill-banded-v1, multi-tile)', async () => {
    expect(CRAFT_ONEILL_SEAM_MARGIN).toBe(0.015);
    const openRing = skyPresetById('tuned').spec;
    const cylEven = buildOneillCylinderRingSpec(openRing, 'island-three-banded', { bands: 6 });
    const cylOdd = buildOneillCylinderRingSpec(openRing, 'island-three-banded', { bands: 3 });
    const cylDefaultBanded: RingSpec = {
      ...cylEven,
      generator: 'oneill-banded-v1',
      bands: undefined,
    };
    const cylNanBanded: RingSpec = {
      ...cylEven,
      generator: 'oneill-banded-v1',
      bands: Number.NaN,
    };
    const cylOptionA: RingSpec = {
      ...cylEven,
      generator: 'oneill-solid-v1',
      bands: 1,
    };

    expect(craftOneillBandPairCount(openRing)).toBe(0);
    expect(craftOneillBandPairCount(null)).toBe(0);
    expect(craftOneillBandPairCount(cylOptionA)).toBe(0);
    expect(craftOneillBandPairCount(cylEven)).toBe(3);
    expect(craftOneillBandPairCount(cylOdd)).toBe(3);
    expect(craftOneillBandPairCount(cylDefaultBanded)).toBe(3);
    expect(craftOneillBandPairCount(cylNanBanded)).toBe(3);

    for (const cyl of [cylEven, cylOdd, cylDefaultBanded, cylNanBanded]) {
      const c = cyl.circumferenceM;
      const landPos: RingPos = { ts0: 0, s: c * 0.08, u: 0, h: 4 };
      const glassPos: RingPos = { ts0: 0, s: c * 0.25, u: 0, h: 4 };
      const seamPos: RingPos = { ts0: 0, s: c * (1 / 6 - 0.005), u: 0, h: 4 };
      const glassAbsS = c * 0.25;
      const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
      const multiTileGlass: RingPos = {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 4,
      };
      expect(glassTs0).toBeGreaterThan(0);
      expect(isCraftPosInOneillWindow(cyl, landPos)).toBe(false);
      expect(isCraftPosInOneillWindow(cyl, glassPos)).toBe(true);
      expect(isCraftPosInOneillWindow(cyl, seamPos)).toBe(true);
      expect(isCraftPosInOneillWindow(cyl, multiTileGlass)).toBe(true);
    }

    // Encode low-flight over-water flycycle over Land Strip vs defaulted Option B glass bay:
    // Land Strip emits dust/spray (alpha > 0); glass bay drops ALL dust/spray while preserving canopy & air slipstream (alpha < 0).
    vi.unstubAllGlobals();
    let latestUniforms: Float32Array | null = null;
    let latestTrails: Float32Array = new Float32Array(0);
    const device = {
      features: new Set<string>(),
      createBindGroupLayout: () => ({}),
      createPipelineLayout: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
      createBuffer: () => ({ destroy: () => {} }),
      createBindGroup: () => ({}),
      queue: {
        writeBuffer: (
          _buf: unknown,
          _off: number,
          data: ArrayBufferView | ArrayBuffer,
          dataOff = 0,
          size?: number,
        ) => {
          if (data instanceof Float32Array && data.length === CRAFT_UNIFORM_FLOATS) {
            latestUniforms = new Float32Array(data);
          } else if (data instanceof ArrayBuffer && typeof size === 'number' && size > 0) {
            latestTrails = new Float32Array(data.slice(dataOff, dataOff + size));
          }
        },
      },
    } as unknown as GPUDevice;
    const rpEnc = {
      setViewport: () => {},
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
      end: () => {},
    } as unknown as GPURenderPassEncoder;

    const pass = new CraftPass();
    await pass.init(device, cylDefaultBanded);
    pass.setCraftState(
      makeTelemetry({
        tier: 'flycycle',
        mounted: true,
        speedMps: 110,
        altAglM: 3,
        airDensity: 1,
        boostActive: false,
        overWater: true,
      }),
    );

    const countDustTrails = (arr: Float32Array): number => {
      let n = 0;
      for (let i = 7; i < arr.length; i += TRAIL_INSTANCE_FLOATS) {
        if ((arr[i] ?? 0) > 0) n++;
      }
      return n;
    };

    const landAbsS = cylDefaultBanded.circumferenceM * 0.08;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    const landS = landAbsS - landTs0 * TILE_BASE_M;
    for (let i = 1; i <= 10; i++) {
      pass.encode({
        device,
        encoder: { beginRenderPass: () => rpEnc } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        view: { ts0: landTs0, s: landS, u: 0, h: 3, yaw: 0, pitch: 0, fovRad: 1.1 },
        origin: { absS: landAbsS, u: 0, h: 0 },
        ring: cylDefaultBanded,
        quality: 'high',
        timeS: i / 60,
      } as unknown as HifiFrameContext);
    }
    expect(latestUniforms?.[7]).toBeGreaterThan(0);
    expect(countDustTrails(latestTrails)).toBeGreaterThan(0);

    const glassAbsS = cylDefaultBanded.circumferenceM * 0.25;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    const glassS = glassAbsS - glassTs0 * TILE_BASE_M;
    for (let i = 11; i <= 25; i++) {
      pass.encode({
        device,
        encoder: { beginRenderPass: () => rpEnc } as unknown as GPUCommandEncoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        width: 1280,
        height: 720,
        view: { ts0: glassTs0, s: glassS, u: 0, h: 3, yaw: 0, pitch: 0, fovRad: 1.1 },
        origin: { absS: glassAbsS, u: 0, h: 0 },
        ring: cylDefaultBanded,
        quality: 'high',
        timeS: i / 60,
      } as unknown as HifiFrameContext);
    }
    expect(latestUniforms).not.toBeNull();
    expect(latestUniforms?.[7]).toBe(0);
    expect(latestUniforms?.[19]).toBe(0);
    expect(latestUniforms?.[24]).toBe(0);
    expect(countDustTrails(latestTrails)).toBe(0);
    expect(pass.stats.drawnFrameVerts).toBeGreaterThan(0);
    expect(pass.stats.drawnTrails).toBeGreaterThan(0);
    pass.destroy();
  });
});
