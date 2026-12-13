// Browser WebGPU tests for TreePass (render-trees, #85):
// - Pass discovery at PASS_ORDER.trees (220) gated behind `?flags=render-trees`.
// - WGSL compilation and pipeline validation across all four shaders (cull, bake, mesh, impostor).
// - End-to-end JobPool streaming for genPlants + genTreeMesh, amortized impostor atlas bake,
//   and visible pixel output in Band 0 (full mesh), Band 1 (simplified mesh), and Band 2 (impostor).
// - Ring change (`setRing`) cleanly drops resident tiles/meshes and rebuilds impostor layers.
// - Device loss / re-init recovers cleanly without uncaught errors.
// - Render CPU encode time printed (CI threshold is 10x the 3 ms renderCpu budget per AGENTS.md rule 9).
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_WGSL,
  type GenJob,
  type GenResult,
  PASS_ORDER,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TreeMesh,
  VIEW_MODE,
  writeFrameUniforms,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { JobPool, serveJobs } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { CascadeShadowPart } from '../shadows/cascade-part.ts';
import { shadowCasters } from '../shadows/casters.ts';
import { ShadowsPass } from '../shadows/pass.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { TerrainPass, flag as terrainFlag } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createFallbackHiZTexture, TREE_CULL_CONFIG_BYTES } from './hiz-cull.ts';
import impostorBakeWgsl from './impostor-bake.wgsl?raw';
import * as localPassModule from './pass.ts';
import {
  TREE_CULL_SHADER_F16_WGSL,
  TREE_CULL_SHADER_WGSL,
  TREE_IMPOSTOR_SHADER_F16_WGSL,
  TREE_IMPOSTOR_SHADER_WGSL,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
  TreePass,
  type TreePassOptions,
  flag as treesFlag,
} from './pass.ts';
import {
  TREE_SHADOW_CULL_SHADER_F16_WGSL,
  TREE_SHADOW_CULL_SHADER_WGSL,
  TREE_SHADOW_DRAW_SHADER_WGSL,
} from './shadow-caster.ts';
import { generateSyntheticTreeMesh } from './synthetic.ts';

const W = 128;
const H = 72;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function getWebGpuTier(): Promise<{ available: boolean; software: boolean; f16: boolean }> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { available: false, software: false, f16: false };
  return {
    available: true,
    software: isSoftwareWebGpuAdapter(adapter),
    f16: adapter.features.has('shader-f16'),
  };
}

function rendererSizeForTier(software: boolean): {
  width: number;
  height: number;
  areaScale: number;
} {
  if (!software) return { width: W, height: H, areaScale: 1 };
  const width = 96;
  const height = 54;
  return { width, height, areaScale: (width * height) / (W * H) };
}

async function assertCompiles(device: GPUDevice, label: string, code: string): Promise<void> {
  const mod = device.createShaderModule({ label, code });
  const info = await mod.getCompilationInfo();
  const errs = info.messages.filter((m) => m.type === 'error');
  expect(errs, `${label} WGSL errors: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
}

function makeFlatRowTile(
  ringKey: string,
  ts: number,
  tu: number,
  species = 0,
  scale = 1.0,
): PlantTile {
  const positions: [number, number][] = [];
  for (let ds = 16; ds < 250; ds += 24) {
    for (let du = 16; du < 250; du += 24) {
      positions.push([ds, du]);
    }
  }
  const instances = new Float32Array(positions.length * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < positions.length; i++) {
    const [ds, du] = positions[i] as [number, number];
    const o = i * PLANT_INSTANCE_FLOATS;
    instances[o + PLANT_FIELD.ds] = ds;
    instances[o + PLANT_FIELD.du] = du;
    instances[o + PLANT_FIELD.h] = 0;
    instances[o + PLANT_FIELD.yaw] = (i * 0.61) % (Math.PI * 2);
    instances[o + PLANT_FIELD.scale] = scale;
    instances[o + PLANT_FIELD.species] = species;
    instances[o + PLANT_FIELD.variant] = 0;
    instances[o + PLANT_FIELD.tint] = 0.5;
  }
  return {
    key: { level: PLANT_TILE_LEVEL, ts, tu },
    ringKey,
    count: positions.length,
    instances,
  };
}

function countNonBlackPixels(rgba: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) > 2 || (rgba[i + 1] ?? 0) > 2 || (rgba[i + 2] ?? 0) > 2) n++;
  }
  return n;
}

function createHarness(
  opts: TreePassOptions = {},
  quality: 'low' | 'high' = 'low',
  sunVisRef: { current: number } = { current: 1 },
  size: { width: number; height: number } = { width: W, height: H },
) {
  const pass = new TreePass({ initialQuality: quality, bakeViewsPerFrame: 16, ...opts });
  const entry: PassEntry = {
    id: 'trees',
    module: { default: () => pass, flag: treesFlag },
  };
  const view = new FakeView();
  const r = new Renderer({
    size: { width: size.width, height: size.height },
    flags: new Set([treesFlag]),
    quality,
    passes: [entry],
    view,
    input: null,
  });
  r.uniforms.lightFill = (_ring, v, sunDir, sunColor, light, time) => {
    const inv = 1 / Math.hypot(0.6, 0.3, 0.74);
    sunDir[0] = 0.6 * inv;
    sunDir[1] = 0.3 * inv;
    sunDir[2] = 0.74 * inv;
    sunDir[3] = sunVisRef.current;
    sunColor[0] = 1;
    sunColor[1] = 0.96;
    sunColor[2] = 0.9;
    sunColor[3] = 0.0046;
    light.fill(0);
    time[0] = v.timeS;
    time[1] = 0.35;
  };
  cleanups.push(() => r.destroy());
  return { r, view, pass };
}

function makePool(ringRef: { current: RingSpec }) {
  const ch = new MessageChannel();
  let meshCalls = 0;
  const stop = serveJobs<GenJob, GenResult>(ch.port2, (job) => {
    if (job.kind === 'genPlants') {
      const onlyGrove = job.key.ts >= 0 && job.key.ts <= 4 && job.key.tu === 0;
      const data: PlantTile = onlyGrove
        ? makeFlatRowTile(job.ringKey, job.key.ts, job.key.tu, 0)
        : {
            key: job.key,
            ringKey: job.ringKey,
            count: 0,
            instances: new Float32Array(0),
          };
      return { result: { kind: 'plants', data }, transfer: [data.instances.buffer] };
    }
    if (job.kind === 'genTreeMesh') {
      meshCalls++;
      const data: TreeMesh = generateSyntheticTreeMesh(
        ringRef.current.seed,
        job.species,
        job.variant,
      );
      return {
        result: { kind: 'treeMesh', data },
        transfer: [
          data.positions.buffer,
          data.normals.buffer,
          data.attrs.buffer,
          data.indices.buffer,
        ],
      };
    }
    throw new Error(`unexpected job ${job.kind}`);
  });
  const pool = new JobPool<GenJob, GenResult>([ch.port1], { maxInFlightPerWorker: 4 });
  const close = () => {
    pool.close();
    stop();
  };
  cleanups.push(close);
  return { pool, getMeshCalls: () => meshCalls };
}

async function waitFor(cond: () => boolean, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for tree pass');
    await new Promise((res) => setTimeout(res, 10));
  }
}

describe('TreePass (WebGPU)', () => {
  it('is discovered behind ?flags=render-trees at PASS_ORDER.trees (220)', () => {
    const all = [{ id: 'trees', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'trees');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe('render-trees');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'trees')).toBe(false);
    expect(enabledPasses(all, new Set(['render-trees'])).some((e) => e.id === 'trees')).toBe(true);
    const instance = entry?.module.default();
    expect(instance?.order).toBe(PASS_ORDER.trees);
    expect(instance?.name).toBe('trees');
  });

  it('compiles all four WGSL shaders cleanly with zero diagnostics errors', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    await assertCompiles(gpu.device, 'impostor-bake', impostorBakeWgsl);
    await assertCompiles(gpu.device, 'trees-cull', TREE_CULL_SHADER_WGSL);
    await assertCompiles(gpu.device, 'trees-mesh', TREE_MESH_SHADER_WGSL);
    await assertCompiles(gpu.device, 'trees-impostor', TREE_IMPOSTOR_SHADER_WGSL);
    if (gpu.device.features.has('shader-f16')) {
      await assertCompiles(gpu.device, 'trees-cull.f16', TREE_CULL_SHADER_F16_WGSL);
      await assertCompiles(gpu.device, 'trees-shadow-cull.f16', TREE_SHADOW_CULL_SHADER_F16_WGSL);
      await assertCompiles(gpu.device, 'trees-mesh.f16', TREE_MESH_SHADER_F16_WGSL);
      await assertCompiles(gpu.device, 'trees-impostor.f16', TREE_IMPOSTOR_SHADER_F16_WGSL);
    }
  }, 60_000);

  it('streams tiles and meshes, draws near/mid meshes and far impostors, and resets on ring change', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const tierSize = rendererSizeForTier(tier.software);
    const ringRef = { current: { ...debugRing(), ringClass: 'orbital' as const, widthM: 100_000 } };
    const { pool, getMeshCalls } = makePool(ringRef);
    const { r, view, pass } = createHarness(
      { pool, frustumCull: true },
      'low',
      { current: 1 },
      tierSize,
    );
    await r.start();
    r.setRing(ringRef.current);
    await waitFor(() => r.stats.passes.includes('trees'));

    const settle = async () => {
      await waitFor(() => {
        r.frame();
        const st = pass.stats;
        return (
          st.selectedTiles > 0 &&
          st.stream.missingTiles === 0 &&
          st.stream.inFlight === 0 &&
          st.stream.readyQueue === 0 &&
          st.inFlightMeshes === 0 &&
          st.loadedVariants > 0 &&
          st.bakedVariants === st.loadedVariants &&
          st.pendingBakeViews === 0
        );
      });
    };

    // Band 0 (full mesh, <= 60 m on low quality): stand beside the grove looking across it.
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.05, fovRad: 1.2, timeS: 0 }, true);
    await settle();
    const nearImg = await captureFrame(r);
    expect(countNonBlackPixels(nearImg.rgba)).toBeGreaterThan(Math.floor(250 * tierSize.areaScale));

    // Band 1 (simplified mesh, 48..250 m on low): single tile at ts = 2 viewed from ~160 m west.
    const rk = computeRingKey(ringRef.current);
    pass.setRing(ringRef.current, `${rk}-b1`);
    const singleMesh = generateSyntheticTreeMesh(ringRef.current.seed, 0, 0);
    pass.setJobPool(null);
    pass.preloadMesh(singleMesh);
    pass.preloadTile(makeFlatRowTile(`${rk}-b1`, 2, 0, 0)); // s in [512, 768)
    pass.flushImpostorsNextFrame();
    view.set({ ts0: 5, s: 32, u: 128, h: 18, yaw: 0, pitch: -0.02, fovRad: 1.2, timeS: 1 }, true); // s = 352 -> dist 160..416 m
    r.frame();
    r.frame();
    const midImg = await captureFrame(r);
    expect(countNonBlackPixels(midImg.rgba)).toBeGreaterThan(Math.floor(80 * tierSize.areaScale));

    // Band 2 (impostor quads only, > 250 m and < 1500 m on low): view tile [512, 768) from s = -200 m (dist 712..968 m).
    const farTs0 = ringRef.current.circumferenceM / 64 - 4; // -256 m
    view.set(
      { ts0: farTs0, s: 56, u: 128, h: 24, yaw: 0, pitch: -0.02, fovRad: 1.2, timeS: 2 },
      true,
    );
    r.frame();
    const impImg = await captureFrame(r);
    expect(countNonBlackPixels(impImg.rgba)).toBeGreaterThan(Math.floor(20 * tierSize.areaScale));
    expect(pass.stats.bakedVariants).toBe(1);

    // Measure warm steady-state CPU encode time (real budget <= 3 ms renderCpu; assert <= 30 ms per AGENTS.md rule 9).
    let maxCpu = 0;
    const warmupFrames = tier.software ? 3 : 8;
    for (let i = 0; i < warmupFrames; i++) {
      r.frame();
      if (pass.stats.lastEncodeCpuMs > maxCpu) maxCpu = pass.stats.lastEncodeCpuMs;
    }
    console.info(`[render-trees] warm encode CPU max=${maxCpu.toFixed(3)} ms (budget 3 ms)`);
    expect(maxCpu).toBeLessThan(30);

    // Changing ring re-requests tree meshes instead of reusing the prior ring's atlas.
    const beforeCalls = getMeshCalls();
    ringRef.current = { ...ringRef.current, seed: ringRef.current.seed + 99n };
    pass.setJobPool(pool, computeRingKey(ringRef.current));
    r.setRing(ringRef.current);
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.05, fovRad: 1.2, timeS: 0 }, true);
    await settle();
    expect(getMeshCalls()).toBeGreaterThan(beforeCalls);

    // Simulated device loss & re-init recovers cleanly.
    const nextGpu = await createGpu();
    cleanups.push(() => nextGpu.device.destroy());
    pass.destroy();
    await pass.init(nextGpu.device, ringRef.current);
    expect(pass.stats.residentTiles).toBe(0);
    expect(pass.stats.loadedVariants).toBe(0);
  }, 120_000);

  it('responds to shadow-plate dimming (sunDir.w) and vertex wind sway (attrs.y)', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const tierSize = rendererSizeForTier(tier.software);
    const ring: RingSpec = { ...debugRing(), ringClass: 'orbital', widthM: 100_000 };
    const rk = computeRingKey(ring);
    const sunVisRef = { current: 1 };
    const { r, view, pass } = createHarness({ windStrength: 0 }, 'low', sunVisRef, tierSize);
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('trees'));

    pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
    pass.preloadTile(makeFlatRowTile(rk, 0, 0, 0));
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.2, timeS: 0 }, true);
    r.frame();
    const lit0 = await captureFrame(r);
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.2, timeS: 2.1 }, true);
    r.frame();
    const litStill = await captureFrame(r);
    // With windStrength = 0, changing timeS leaves output byte-identical.
    expect(litStill.rgba).toEqual(lit0.rgba);

    // Enabling wind sway moves foliage vertices over time.
    pass.setWindStrength(2.5);
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.2, timeS: 2.1 }, true);
    r.frame();
    const litWind = await captureFrame(r);
    let movedPixels = 0;
    for (let i = 0; i < lit0.rgba.length; i += 4) {
      if (
        lit0.rgba[i] !== litWind.rgba[i] ||
        lit0.rgba[i + 1] !== litWind.rgba[i + 1] ||
        lit0.rgba[i + 2] !== litWind.rgba[i + 2]
      ) {
        movedPixels++;
      }
    }
    expect(movedPixels).toBeGreaterThan(Math.floor(20 * tierSize.areaScale));

    // Reduced motion freezes wind sway byte-identical (0-px diff) without overwriting windStrength.
    pass.setReducedMotion(true);
    expect(pass.reducedMotion).toBe(true);
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.2, timeS: 0 }, true);
    r.frame();
    const rm0 = await captureFrame(r);
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.2, timeS: 2.1 }, true);
    r.frame();
    const rmLater = await captureFrame(r);
    expect(rm0.rgba).toEqual(lit0.rgba);
    expect(rmLater.rgba).toEqual(rm0.rgba);
    pass.setReducedMotion(false);
    expect(pass.reducedMotion).toBe(false);
    expect(pass.usingF16).toBe(tier.f16);
    expect(pass.cullUsingF16).toBe(tier.f16);

    // Plate shadow dimming strictly lowers total frame brightness.
    pass.setWindStrength(0);
    sunVisRef.current = 0.15;
    view.set({ ts0: 0, s: 2, u: 128, h: 12, yaw: 0, pitch: 0.06, fovRad: 1.2, timeS: 0 }, true);
    r.frame();
    const shadowed = await captureFrame(r);
    const lumaSum = (buf: Uint8Array) => {
      let sum = 0;
      for (let i = 0; i < buf.length; i += 4) {
        sum += (buf[i] ?? 0) + (buf[i + 1] ?? 0) + (buf[i + 2] ?? 0);
      }
      return sum;
    };
    expect(lumaSum(shadowed.rgba)).toBeLessThan(lumaSum(lit0.rgba) * 0.5);
    expect(lumaSum(shadowed.rgba)).toBeGreaterThan(0);
  }, 90_000);

  it('renders consistently at the ts = 0 wrap seam and halfway around a great ring (9.6e11 m)', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const tierSize = rendererSizeForTier(tier.software);
    const great: RingSpec = { ...debugRing(9.6e11), ringClass: 'great', widthM: 1_000_000 };
    const rk = computeRingKey(great);
    const { r, view, pass } = createHarness({ windStrength: 0 }, 'low', { current: 1 }, tierSize);
    await r.start();
    r.setRing(great);
    await waitFor(() => r.stats.passes.includes('trees'));

    const halfTs2 = Math.floor(great.circumferenceM / 256 / 2);
    const halfTs0 = halfTs2 * 4;
    pass.preloadMesh(generateSyntheticTreeMesh(great.seed, 0, 0));
    pass.preloadTile(makeFlatRowTile(rk, 0, 0, 0));
    pass.preloadTile(makeFlatRowTile(rk, halfTs2, 0, 0));

    // Look eastward across the ts = 0 wrap seam from ts0 = tilesAround0 - 1 (s = 40 -> 24 m west of seam).
    const wrapTs0 = great.circumferenceM / 64 - 1;
    view.set(
      { ts0: wrapTs0, s: 40, u: 128, h: 12, yaw: 0, pitch: 0.04, fovRad: 1.2, timeS: 0 },
      true,
    );
    r.frame();
    const seamImg = await captureFrame(r);
    expect(countNonBlackPixels(seamImg.rgba)).toBeGreaterThan(Math.floor(200 * tierSize.areaScale));

    // Equivalent relative offset halfway around the 9.6e11 m great ring.
    view.set(
      { ts0: halfTs0 - 1, s: 40, u: 128, h: 12, yaw: 0, pitch: 0.04, fovRad: 1.2, timeS: 0 },
      true,
    );
    r.frame();
    const farImg = await captureFrame(r);
    expect(countNonBlackPixels(farImg.rgba)).toBeGreaterThan(Math.floor(200 * tierSize.areaScale));
    // Relative pixel counts stay nearly identical with zero float32 great-ring jitter.
    const diffRatio =
      Math.abs(countNonBlackPixels(seamImg.rgba) - countNonBlackPixels(farImg.rgba)) /
      Math.max(1, countNonBlackPixels(seamImg.rgba));
    expect(diffRatio).toBeLessThan(0.05);
  }, 90_000);

  it('keeps shared windOffset world-locked when the camera translates laterally (#535)', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const tierSize = rendererSizeForTier(tier.software);
    expect(TREE_CULL_SHADER_WGSL).toContain('treeParams.windOrigin.x + ev.ds');
    expect(TREE_IMPOSTOR_SHADER_WGSL).toContain('treeParams.windOrigin.x + ds');

    const ring: RingSpec = { ...debugRing(), ringClass: 'orbital', widthM: 100_000 };
    const rk = computeRingKey(ring);
    const { r, view, pass } = createHarness({ windStrength: 0 }, 'low', { current: 1 }, tierSize);
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('trees'));

    // Place a single isolated tree at world (s = 30, u = 128, h = 0).
    const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
    instances[PLANT_FIELD.ds] = 30;
    instances[PLANT_FIELD.du] = 128;
    instances[PLANT_FIELD.h] = 0;
    instances[PLANT_FIELD.yaw] = 0;
    instances[PLANT_FIELD.scale] = 1.2;
    instances[PLANT_FIELD.species] = 0;
    instances[PLANT_FIELD.variant] = 0;
    instances[PLANT_FIELD.tint] = 0.5;
    pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
    pass.preloadTile({
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
      ringKey: rk,
      count: 1,
      instances,
    });

    const crownCentroidX = (rgba: Uint8Array): { cx: number; count: number } => {
      let sumX = 0;
      let count = 0;
      // Measure the upper half of the frame where sway weight approaches 1.
      for (let y = 0; y < Math.floor(tierSize.height * 0.55); y++) {
        for (let x = 0; x < tierSize.width; x++) {
          const i = (y * tierSize.width + x) * 4;
          if ((rgba[i] ?? 0) > 2 || (rgba[i + 1] ?? 0) > 2 || (rgba[i + 2] ?? 0) > 2) {
            sumX += x;
            count++;
          }
        }
      }
      return { cx: count > 0 ? sumX / count : 0, count };
    };

    const windRef: { current: readonly [number, number, number, number] } = {
      current: [0, 0, 0, 0],
    };
    const origWrite = r.uniforms.write.bind(r.uniforms);
    r.uniforms.write = (ui) => origWrite({ ...ui, wind: windRef.current });

    const measureWindShiftPx = async (camU: number): Promise<number> => {
      view.set({ ts0: 0, s: 10, u: camU, h: 9, yaw: 0, pitch: 0.05, fovRad: 1.2, timeS: 0 }, true);
      windRef.current = [0, 0, 0, 0];
      r.frame();
      const still = crownCentroidX((await captureFrame(r)).rgba);
      expect(still.count).toBeGreaterThan(Math.floor(60 * tierSize.areaScale));

      // Strong cross-wind along +u produces a clear lateral crown shift.
      windRef.current = [0, 20, 1.0, 1.7];
      r.frame();
      const windy = crownCentroidX((await captureFrame(r)).rgba);
      expect(windy.count).toBeGreaterThan(Math.floor(60 * tierSize.areaScale));
      return windy.cx - still.cx;
    };

    // Camera A (du = 0) vs Camera B strafed +8 m laterally (du = -8, same depth ds = 20):
    // world-locked windOrigin keeps the tree's lateral screen shift identical despite du changing.
    const shiftA = await measureWindShiftPx(128);
    const shiftB = await measureWindShiftPx(136);
    expect(Math.abs(shiftA)).toBeGreaterThan(tier.software ? 0.75 : 1.0);
    expect(Math.abs(shiftA - shiftB)).toBeLessThan(0.25);
  }, 90_000);

  it('computes parallel csPrefixSum bucket offsets, indirect args, and cap clamping (#794)', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());

    const module = gpu.device.createShaderModule({
      label: 'trees-cull-prefix-test',
      code: TREE_CULL_SHADER_WGSL,
    });
    const pipeline = await gpu.device.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'csPrefixSum' },
    });

    const maxMesh = 200;
    const maxImp = 50;
    const cfgData = new Uint32Array(TREE_CULL_CONFIG_BYTES / 4);
    cfgData[32] = 64;
    cfgData[33] = 0;
    cfgData[34] = maxMesh;
    cfgData[35] = maxImp;
    const cfgBuf = gpu.device.createBuffer({
      size: cfgData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(cfgBuf, 0, cfgData);

    const varData = new Uint32Array(64 * 12);
    for (let v = 0; v < 64; v++) {
      const o = v * 12;
      varData[o + 2] = 1000 + v * 10;
      varData[o + 4] = v * 100;
      varData[o + 5] = 300 + v;
      varData[o + 6] = v * 100 + 50;
      varData[o + 7] = 150 + v;
    }
    const variantsBuf = gpu.device.createBuffer({
      size: varData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(variantsBuf, 0, varData);

    const countersInit = new Uint32Array(960);
    countersInit.fill(999, 320, 640);
    countersInit[0] = 40;
    countersInit[1] = 100;
    countersInit[65] = 30;
    countersInit[130] = 50;
    countersInit[255] = 12;
    countersInit[256] = 20;
    countersInit[258] = 40;
    countersInit[319] = 5;

    const countersBuf = gpu.device.createBuffer({
      size: countersInit.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    gpu.device.queue.writeBuffer(countersBuf, 0, countersInit);

    const indirectBuf = gpu.device.createBuffer({
      size: (256 * 5 + 64 * 4) * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const countersRead = gpu.device.createBuffer({
      size: countersInit.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const indirectRead = gpu.device.createBuffer({
      size: indirectBuf.size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => {
      cfgBuf.destroy();
      variantsBuf.destroy();
      countersBuf.destroy();
      indirectBuf.destroy();
      countersRead.destroy();
      indirectRead.destroy();
    });

    const bg = gpu.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 1, resource: { buffer: cfgBuf } },
        { binding: 2, resource: { buffer: variantsBuf } },
        { binding: 6, resource: { buffer: countersBuf } },
        { binding: 7, resource: { buffer: indirectBuf } },
      ],
    });

    const enc = gpu.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(countersBuf, 0, countersRead, 0, countersInit.byteLength);
    enc.copyBufferToBuffer(indirectBuf, 0, indirectRead, 0, indirectBuf.size);
    gpu.device.queue.submit([enc.finish()]);

    await countersRead.mapAsync(GPUMapMode.READ);
    await indirectRead.mapAsync(GPUMapMode.READ);
    const countersOut = new Uint32Array(countersRead.getMappedRange()).slice();
    const indirectOut = new Uint32Array(indirectRead.getMappedRange()).slice();
    countersRead.unmap();
    indirectRead.unmap();

    let expectedMeshCursor = 0;
    for (let b = 0; b < 256; b++) {
      const req = countersInit[b] ?? 0;
      const granted = Math.min(req, maxMesh - expectedMeshCursor);
      expect(countersOut[b]).toBe(granted);
      expect(countersOut[640 + b]).toBe(expectedMeshCursor);
      expect(countersOut[320 + b]).toBe(0);
      expectedMeshCursor += granted;

      const vSlot = b % 64;
      const isLod1 = (Math.floor(b / 64) & 1) !== 0;
      const vo = vSlot * 12;
      const ao = b * 5;
      expect(indirectOut[ao + 0]).toBe(varData[vo + (isLod1 ? 7 : 5)]);
      expect(indirectOut[ao + 1]).toBe(granted);
      expect(indirectOut[ao + 2]).toBe(varData[vo + (isLod1 ? 6 : 4)]);
      expect(indirectOut[ao + 3]).toBe(varData[vo + 2]);
      expect(indirectOut[ao + 4]).toBe(0);
    }

    let expectedImpCursor = maxMesh;
    const impLimit = maxMesh + maxImp;
    for (let v = 0; v < 64; v++) {
      const b = 256 + v;
      const req = countersInit[b] ?? 0;
      const granted = Math.min(req, impLimit - expectedImpCursor);
      expect(countersOut[b]).toBe(granted);
      expect(countersOut[640 + b]).toBe(expectedImpCursor);
      expect(countersOut[320 + b]).toBe(0);
      expectedImpCursor += granted;

      const ao = 1280 + v * 4;
      expect(indirectOut[ao + 0]).toBe(6);
      expect(indirectOut[ao + 1]).toBe(granted);
      expect(indirectOut[ao + 2]).toBe(0);
      expect(indirectOut[ao + 3]).toBe(0);
    }
  }, 60_000);

  it('computes parallel csShadowPrefix per-cascade caps, global maxVisible, and LOD1 fallback args', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());

    const module = gpu.device.createShaderModule({
      label: 'trees-shadow-prefix-test',
      code: TREE_SHADOW_CULL_SHADER_WGSL,
    });
    const pipeline = await gpu.device.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'csShadowPrefix' },
    });

    const maxVis = 135;
    const cascadeCaps = [70, 50, 40, 0] as const;
    const cfgBufData = new ArrayBuffer(160);
    const cfgU32 = new Uint32Array(cfgBufData);
    cfgU32[20] = 64;
    cfgU32[22] = maxVis;
    cfgU32[23] = 3; // cascades 0..2 active
    cfgU32[28] = cascadeCaps[0];
    cfgU32[29] = cascadeCaps[1];
    cfgU32[30] = cascadeCaps[2];
    cfgU32[31] = cascadeCaps[3];
    const cfgBuf = gpu.device.createBuffer({
      size: cfgBufData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(cfgBuf, 0, cfgBufData);

    const varData = new Uint32Array(64 * 12);
    for (let v = 0; v < 64; v++) {
      const o = v * 12;
      varData[o + 2] = 500 + v * 4;
      varData[o + 4] = v * 10;
      varData[o + 5] = 200 + v; // lod0
      varData[o + 6] = v * 10 + 5;
      varData[o + 7] = v % 3 === 0 ? 0 : 80 + v; // test lod0 fallback when lod1 == 0
    }
    const variantsBuf = gpu.device.createBuffer({
      size: varData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(variantsBuf, 0, varData);

    const countersInit = new Uint32Array(768);
    countersInit[0] = 30;
    countersInit[5] = 55; // cascade 0 total = 85 -> capped by cascadeCaps[0] = 70 (base+0=0, granted=30; base+5=30, granted=40)
    countersInit[64 + 1] = 20;
    countersInit[64 + 9] = 40; // cascade 1 total = 60 -> capped by cascadeCaps[1] = 50 (running=120)
    countersInit[128 + 2] = 10;
    countersInit[128 + 3] = 15; // cascade 2 total = 25 -> capped by global maxVis = 135 (120+10+5=135)
    countersInit[192 + 0] = 99; // cascade 3 inactive

    const countersBuf = gpu.device.createBuffer({
      size: countersInit.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    gpu.device.queue.writeBuffer(countersBuf, 0, countersInit);

    const indirectBuf = gpu.device.createBuffer({
      size: 256 * 5 * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    gpu.device.queue.writeBuffer(indirectBuf, 0, new Uint32Array(256 * 5));
    const countersRead = gpu.device.createBuffer({
      size: countersInit.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const indirectRead = gpu.device.createBuffer({
      size: indirectBuf.size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => {
      cfgBuf.destroy();
      variantsBuf.destroy();
      countersBuf.destroy();
      indirectBuf.destroy();
      countersRead.destroy();
      indirectRead.destroy();
    });

    const bg = gpu.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 1, resource: { buffer: cfgBuf } },
        { binding: 2, resource: { buffer: variantsBuf } },
        { binding: 6, resource: { buffer: countersBuf } },
        { binding: 7, resource: { buffer: indirectBuf } },
      ],
    });

    const enc = gpu.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(countersBuf, 0, countersRead, 0, countersInit.byteLength);
    enc.copyBufferToBuffer(indirectBuf, 0, indirectRead, 0, indirectBuf.size);
    gpu.device.queue.submit([enc.finish()]);

    await countersRead.mapAsync(GPUMapMode.READ);
    await indirectRead.mapAsync(GPUMapMode.READ);
    const countersOut = new Uint32Array(countersRead.getMappedRange()).slice();
    const indirectOut = new Uint32Array(indirectRead.getMappedRange()).slice();
    countersRead.unmap();
    indirectRead.unmap();

    let running = 0;
    for (let c = 0; c < 3; c++) {
      const cap = cascadeCaps[c] ?? 0;
      let used = 0;
      for (let v = 0; v < 64; v++) {
        const b = c * 64 + v;
        const raw = countersInit[b] ?? 0;
        const availG = Math.max(0, maxVis - running);
        const availC = Math.max(0, cap - used);
        const granted = Math.min(raw, availG, availC);
        expect(countersOut[b]).toBe(granted);
        expect(countersOut[512 + b]).toBe(running);
        running += granted;
        used += granted;

        const vo = v * 12;
        const useLod1 = (varData[vo + 7] ?? 0) > 0;
        const expCount = varData[vo + (useLod1 ? 7 : 5)] ?? 0;
        const expFirst = varData[vo + (useLod1 ? 6 : 4)] ?? 0;
        const ao = b * 5;
        expect(indirectOut[ao + 0]).toBe(expCount);
        expect(indirectOut[ao + 1]).toBe(expCount > 0 ? granted : 0);
        expect(indirectOut[ao + 2]).toBe(expFirst);
        expect(indirectOut[ao + 3]).toBe(varData[vo + 2]);
      }
    }
    expect(running).toBe(135);
    expect(countersOut[192]).toBe(99);
    expect(indirectOut[192 * 5 + 1]).toBe(0);
  }, 60_000);

  it('writes 64-lane visibility masks in csCount and skips culled chunks/lanes in csScatter', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());

    const module = gpu.device.createShaderModule({
      label: 'trees-cull-mask-test',
      code: TREE_CULL_SHADER_WGSL,
    });
    const bgl = gpu.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 10, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        {
          binding: 11,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
        },
      ],
    });
    const layout = gpu.device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const [clearP, countP, prefixP, scatterP] = await Promise.all([
      gpu.device.createComputePipelineAsync({ layout, compute: { module, entryPoint: 'csClear' } }),
      gpu.device.createComputePipelineAsync({ layout, compute: { module, entryPoint: 'csCount' } }),
      gpu.device.createComputePipelineAsync({
        layout,
        compute: { module, entryPoint: 'csPrefixSum' },
      }),
      gpu.device.createComputePipelineAsync({
        layout,
        compute: { module, entryPoint: 'csScatter' },
      }),
    ]);

    const ring = debugRing();
    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, 0, 1.15, 16 / 9, vp);
    invert(vp, invVp);
    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 0],
        ring: [ring.radiusM, ring.widthM, ring.rimWallHeightM, ring.gravityG],
        cameraRing: [0, 0, 0, 0],
        sunDir: [0, 0, 1, 1],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(16),
        viewport: [128, 72, 1 / 128, 1 / 72],
        time: [0, 0.5, 0, 1],
      },
      frameData,
    );
    const frameBuf = gpu.device.createBuffer({
      size: frameData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(frameBuf, 0, frameData);

    const cfgData = new ArrayBuffer(TREE_CULL_CONFIG_BYTES);
    const cfgF32 = new Float32Array(cfgData);
    const cfgU32 = new Uint32Array(cfgData);
    // Frustum: +s >= 15 m passes plane0; wide open on planes 1..4.
    cfgF32[0] = 1;
    cfgF32[3] = -15;
    cfgF32[7] = 1e4;
    cfgF32[11] = 1e4;
    cfgF32[15] = 1e4;
    cfgF32[19] = 1e4;
    cfgF32[20] = 96;
    cfgF32[21] = 120;
    cfgF32[22] = 400;
    cfgF32[23] = 500;
    cfgF32[24] = 500;
    cfgF32[25] = 900;
    cfgF32[26] = 900;
    cfgF32[27] = 1400;
    cfgF32[28] = 1400;
    cfgF32[29] = 2500;
    cfgU32[32] = 1;
    cfgU32[33] = 2; // 2 chunks
    cfgU32[34] = 128;
    cfgU32[35] = 128;
    cfgU32[36] = 1;
    const cfgBuf = gpu.device.createBuffer({
      size: cfgData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(cfgBuf, 0, cfgData);

    const varBufData = new ArrayBuffer(64 * 48);
    const varU32 = new Uint32Array(varBufData);
    const varF32 = new Float32Array(varBufData);
    varU32[1] = 1;
    varU32[5] = 30;
    varF32[8] = 10;
    varF32[9] = 3;
    varF32[10] = 5;
    const varBuf = gpu.device.createBuffer({
      size: varBufData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(varBuf, 0, varBufData);

    const tileBufData = new ArrayBuffer(2 * 32);
    const tileF32 = new Float32Array(tileBufData);
    const tileU32 = new Uint32Array(tileBufData);
    tileF32[0] = -50;
    tileU32[4] = 0;
    tileU32[5] = 64;
    tileU32[6] = 1; // tile 0: full band active
    tileF32[8] = 50;
    tileU32[12] = 1;
    tileU32[13] = 64;
    tileU32[14] = 0; // tile 1: zero tileMask -> tests stale chunk-mask zeroing
    const tilesBuf = gpu.device.createBuffer({
      size: tileBufData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(tilesBuf, 0, tileBufData);

    const chunksBuf = gpu.device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(chunksBuf, 0, new Uint32Array([0, 1]));

    const pool = new Uint32Array(2 * 4096 * 4);
    const qScale = Math.round((1 / 16) * 65535) << 16;
    const qLocalVisible = Math.round((100 / 256) * 65535);
    for (let i = 0; i < 64; i++) {
      const o = i * 4;
      pool[o] = i % 2 === 0 ? qLocalVisible : 0; // ds = +50 vs -50
      pool[o + 2] = qScale >>> 0;
      pool[o + 3] = (i << 18) >>> 0;
    }
    const poolBuf = gpu.device.createBuffer({
      size: pool.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    gpu.device.queue.writeBuffer(poolBuf, 0, pool);

    // Pre-seed stale chunk mask bits for chunk 1 (indices 962..963) to ensure csCount resets them.
    const countersInit = new Uint32Array(964);
    countersInit[962] = 0xffffffff;
    countersInit[963] = 0xffffffff;
    const countersBuf = gpu.device.createBuffer({
      size: countersInit.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    gpu.device.queue.writeBuffer(countersBuf, 0, countersInit);

    const indirectBuf = gpu.device.createBuffer({
      size: (256 * 5 + 64 * 4) * 4,
      usage: GPUBufferUsage.STORAGE,
    });
    const visibleBuf = gpu.device.createBuffer({
      size: 128 * 32,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const treeParamsBuf = gpu.device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const visibleAuxBuf = gpu.device.createBuffer({
      size: (65536 + 128) * 16,
      usage: GPUBufferUsage.STORAGE,
    });
    const countersRead = gpu.device.createBuffer({
      size: countersInit.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const visibleRead = gpu.device.createBuffer({
      size: 64 * 32,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const fbHiZ = createFallbackHiZTexture(gpu.device);
    cleanups.push(() => {
      fbHiZ.texture.destroy();
      frameBuf.destroy();
      cfgBuf.destroy();
      varBuf.destroy();
      tilesBuf.destroy();
      chunksBuf.destroy();
      poolBuf.destroy();
      countersBuf.destroy();
      indirectBuf.destroy();
      visibleBuf.destroy();
      treeParamsBuf.destroy();
      visibleAuxBuf.destroy();
      countersRead.destroy();
      visibleRead.destroy();
    });

    const bg = gpu.device.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: frameBuf } },
        { binding: 1, resource: { buffer: cfgBuf } },
        { binding: 2, resource: { buffer: varBuf } },
        { binding: 3, resource: { buffer: tilesBuf } },
        { binding: 4, resource: { buffer: chunksBuf } },
        { binding: 5, resource: { buffer: poolBuf } },
        { binding: 6, resource: { buffer: countersBuf } },
        { binding: 7, resource: { buffer: indirectBuf } },
        { binding: 8, resource: { buffer: visibleBuf } },
        { binding: 9, resource: { buffer: treeParamsBuf } },
        { binding: 10, resource: { buffer: visibleAuxBuf } },
        { binding: 11, resource: fbHiZ.view },
      ],
    });

    const enc = gpu.device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setBindGroup(0, bg);
    cp.setPipeline(clearP);
    cp.dispatchWorkgroups(5);
    cp.setPipeline(countP);
    cp.dispatchWorkgroups(2);
    cp.setPipeline(prefixP);
    cp.dispatchWorkgroups(1);
    cp.setPipeline(scatterP);
    cp.dispatchWorkgroups(2);
    cp.end();
    enc.copyBufferToBuffer(countersBuf, 0, countersRead, 0, countersInit.byteLength);
    enc.copyBufferToBuffer(visibleBuf, 0, visibleRead, 0, 64 * 32);
    gpu.device.queue.submit([enc.finish()]);

    await countersRead.mapAsync(GPUMapMode.READ);
    await visibleRead.mapAsync(GPUMapMode.READ);
    const cOut = new Uint32Array(countersRead.getMappedRange()).slice();
    const vOut = new Float32Array(visibleRead.getMappedRange()).slice();
    countersRead.unmap();
    visibleRead.unmap();

    expect(cOut[0]).toBe(32);
    expect(cOut[960]).toBe(0x55555555);
    expect(cOut[961]).toBe(0x55555555);
    expect(cOut[962]).toBe(0);
    expect(cOut[963]).toBe(0);
    for (let i = 0; i < 32; i++) {
      expect(vOut[i * 8] ?? 0).toBeCloseTo(50, 1);
    }
  }, 60_000);

  it('registers with CascadeShadowPart and casts tree shadows onto sunlit ground (#1067)', async (t) => {
    if (!(await getWebGpuTier()).available) return t.skip();
    const gpu = await createGpu();
    const software = isSoftwareWebGpuAdapter(gpu);
    const texW = software ? 64 : W;
    const texH = software ? 36 : H;
    const { device } = gpu;
    const gpuErrors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      gpuErrors.push((e as GPUUncapturedErrorEvent).error.message);
    });

    await assertCompiles(device, 'trees shadow cull', TREE_SHADOW_CULL_SHADER_WGSL);
    await assertCompiles(device, 'trees shadow draw', TREE_SHADOW_DRAW_SHADER_WGSL);

    const ring = debugRing();
    const rk = computeRingKey(ring);
    const treePass = new TreePass({ initialQuality: 'high', windStrength: 0 });
    // Fixed overhead-angled sun shining from +s/+z (45 deg elevation) so a tree at s=12 casts
    // a clear shadow onto the ground at s=4..10, while s=25 (sunward side) stays fully lit.
    const sunX = Math.SQRT1_2;
    const sunZ = Math.SQRT1_2;
    const cascades = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = sunX;
        out.y = 0;
        out.z = sunZ;
        out.visible = 1;
        return out;
      },
    });
    const shadowsPass = new ShadowsPass(undefined, cascades);

    await treePass.init(device, ring);
    await shadowsPass.init(device, ring);
    expect(shadowCasters(device).some((c) => c.name === 'trees')).toBe(true);

    // Preload a dense line of tall trees at s = 12 m, u in [-4..4] m (tile ts=0, tu=0).
    const mesh = generateSyntheticTreeMesh(ring.seed, 0, 0);
    expect(treePass.preloadMesh(mesh)).toBe(true);
    const offsets = [-3, 0, 3];
    const instances = new Float32Array(offsets.length * PLANT_INSTANCE_FLOATS);
    for (let i = 0; i < offsets.length; i++) {
      const o = i * PLANT_INSTANCE_FLOATS;
      instances[o + PLANT_FIELD.ds] = 12;
      instances[o + PLANT_FIELD.du] = offsets[i] as number;
      instances[o + PLANT_FIELD.h] = 0;
      instances[o + PLANT_FIELD.yaw] = 0;
      instances[o + PLANT_FIELD.scale] = 1.4;
      instances[o + PLANT_FIELD.species] = 0;
      instances[o + PLANT_FIELD.variant] = 0;
      instances[o + PLANT_FIELD.tint] = 0.5;
    }
    const tile: PlantTile = {
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
      ringKey: rk,
      count: offsets.length,
      instances,
    };
    expect(treePass.preloadTile(tile)).toBe(true);

    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, -0.2, 1.1, texW / texH, vp);
    invert(vp, invVp);
    const fData = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 1.7],
        ring: [ring.radiusM, ring.widthM, ring.rimWallHeightM, ring.gravityG],
        cameraRing: [0, 0, 1.7, 0],
        sunDir: [sunX, 0, sunZ, 1],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(16),
        viewport: [texW, texH, 1 / texW, 1 / texH],
        time: [0, 0.5, 0, 1],
      },
      fData,
    );
    const fBuf = device.createBuffer({
      size: fData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(fBuf, 0, fData);

    const resources = shadowsPass.resources;
    expect(resources).not.toBeNull();
    if (!resources) throw new Error('ShadowsPass.resources missing');

    const evalMod = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${shadowAtWgsl(1)}
@group(0) @binding(1) var<storage, read_write> outVis: array<f32>;
@compute @workgroup_size(1)
fn main() {
  // Sample 8 points along the shadow trail behind s=12 (s = 3..10, z = -1.7 ground) + sunlit control at s=26.
  var minShadow = 1.0;
  for (var i = 0; i < 8; i++) {
    let sPos = 3.0 + f32(i);
    minShadow = min(minShadow, shadowAt(vec3<f32>(sPos, 0.0, -1.7), vec3<f32>(0.0, 0.0, 1.0)));
  }
  outVis[0] = minShadow;
  outVis[1] = shadowAt(vec3<f32>(26.0, 0.0, -1.7), vec3<f32>(0.0, 0.0, 1.0));
}`,
    });
    const evalIoLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const evalPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [evalIoLayout, resources.layout] }),
      compute: { module: evalMod, entryPoint: 'main' },
    });
    const outBuf = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const colorTex = device.createTexture({
      size: { width: texW, height: texH },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: { width: texW, height: texH },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });

    const view = emptyViewState();
    view.h = 1.7;
    view.pitch = -0.2;
    view.fovRad = 1.1;

    const enc = device.createCommandEncoder();
    shadowsPass.encode({
      device,
      encoder: enc,
      colorView: colorTex.createView(),
      depthView: depthTex.createView(),
      frameUniforms: fBuf,
      view,
      origin: { absS: 0, u: 0, h: 1.7 },
      ring,
      timeS: 0,
      quality: 'high',
      width: texW,
      height: texH,
    });

    const cp = enc.beginComputePass();
    cp.setPipeline(evalPipe);
    cp.setBindGroup(
      0,
      device.createBindGroup({
        layout: evalIoLayout,
        entries: [
          { binding: 0, resource: { buffer: fBuf } },
          { binding: 1, resource: { buffer: outBuf } },
        ],
      }),
    );
    cp.setBindGroup(1, resources.bindGroup);
    cp.dispatchWorkgroups(1);
    cp.end();
    enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 8);
    device.queue.submit([enc.finish()]);

    await readBuf.mapAsync(GPUMapMode.READ);
    const vis = Array.from(new Float32Array(readBuf.getMappedRange()));
    readBuf.unmap();

    expect(cascades.stats.casters).toBeGreaterThanOrEqual(1);
    expect(cascades.stats.cascades).toBe(4);
    expect(vis[0] as number).toBeLessThan(0.25);
    expect(vis[1] as number).toBeGreaterThan(0.95);

    // Live quality toggle high -> low -> high in the same GPUCommandEncoder as ShadowsPass
    // must keep the replaced `trees plant pool` buffer alive through Queue.Submit (#1221).
    device.pushErrorScope('validation');
    const toggleSeq = software
      ? (['low', 'high', 'low'] as const)
      : (['low', 'high', 'low', 'high'] as const);
    for (const [idx, q] of toggleSeq.entries()) {
      const qEnc = device.createCommandEncoder();
      const qCtx = {
        device,
        encoder: qEnc,
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        frameUniforms: fBuf,
        view,
        origin: { absS: 0, u: 0, h: 1.7 },
        ring,
        timeS: idx + 1,
        quality: q,
        width: texW,
        height: texH,
      };
      shadowsPass.encode(qCtx);
      treePass.encode(qCtx);
      device.queue.submit([qEnc.finish()]);
    }
    const toggleErr = await device.popErrorScope();
    expect(toggleErr).toBeNull();

    cleanups.push(() => {
      treePass.destroy();
      shadowsPass.destroy();
      expect(shadowCasters(device).some((c) => c.name === 'trees')).toBe(false);
      colorTex.destroy();
      depthTex.destroy();
      readBuf.destroy();
      outBuf.destroy();
      fBuf.destroy();
      expect(gpuErrors).toEqual([]);
      device.destroy();
    });
  }, 60_000);

  it('extends impostor forest draw distance beyond 3 km when flying and holds Band 1 solid while impostors bake', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const tierSize = rendererSizeForTier(tier.software);
    const ring: RingSpec = { ...debugRing(), ringClass: 'orbital', widthM: 100_000 };
    const rk = computeRingKey(ring);
    const { r, view, pass } = createHarness(
      { windStrength: 0, bakeViewsPerFrame: 16 },
      'high',
      { current: 1 },
      tierSize,
    );
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('trees'));

    pass.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
    // Place a dense tall-canopy forest tile at ts = 15 (s in [3840, 4096) m): outside ground
    // 3 km cutoff, inside the 5.2 km flying impostor skirt (ultra-far 10% tier, 1.0x uninflated
    // physical scale). Scale 2.5 + narrow telephoto FOV ensures >1.5 px coverage even on the
    // 96x54 software WebGPU tier used in Linux CI without inflating impostor quads.
    pass.preloadTile(makeFlatRowTile(rk, 15, 0, 0, 2.5));
    pass.flushImpostorsNextFrame();

    // 1. Ground walk (h = 12 m, mode = walk): maxDistM stays 3000 m, so 3.84 km tile is culled.
    view.set(
      { ts0: 0, s: 0, u: 128, h: 12, yaw: 0, pitch: -0.01, fovRad: 0.35, mode: VIEW_MODE.walk },
      true,
    );
    r.frame();
    r.frame();
    expect(pass.stats.maxDistM).toBe(3000);
    const groundImg = await captureFrame(r);
    expect(countNonBlackPixels(groundImg.rgba)).toBe(0);

    // 2. High-altitude fly (h = 350 m, mode = fly): maxDistM expands to 5200 m and renders the
    //    3.84..4.096 km forest tile cleanly via true-scale (1.0x) ultra-far impostors.
    view.set(
      { ts0: 0, s: 0, u: 128, h: 350, yaw: 0, pitch: -0.09, fovRad: 0.35, mode: VIEW_MODE.fly },
      true,
    );
    r.frame();
    r.frame();
    expect(pass.stats.maxDistM).toBe(5200);
    expect(pass.stats.visibleTiles).toBeGreaterThanOrEqual(1);
    const flyImg = await captureFrame(r);
    expect(countNonBlackPixels(flyImg.rgba)).toBeGreaterThan(0);

    // 3. Missing-impostor fallback guard: with a fresh ring & bakeViewsPerFrame = 1 (impostor not
    //    yet ready after 1 frame), a Band 1 tile at 464..500 m stays visibly rendered instead of
    //    fading out to transparent mid-frame.
    const {
      r: r2,
      view: view2,
      pass: pass2,
    } = createHarness({ windStrength: 0, bakeViewsPerFrame: 1 }, 'high', { current: 1 }, tierSize);
    await r2.start();
    r2.setRing(ring);
    await waitFor(() => r2.stats.passes.includes('trees'));
    pass2.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
    pass2.preloadTile(makeFlatRowTile(rk, 2, 0, 0)); // s in [512, 768)
    // View from s = 48 m -> tile spans 464..720 m (inside high-quality Band 1 400..500 m fade).
    view2.set(
      { ts0: 0, s: 48, u: 128, h: 16, yaw: 0, pitch: -0.02, fovRad: 1.0, mode: VIEW_MODE.walk },
      true,
    );
    r2.frame();
    expect(pass2.stats.bakedVariants).toBe(0);
    const bakingImg = await captureFrame(r2);
    expect(countNonBlackPixels(bakingImg.rgba)).toBeGreaterThan(0);
  }, 60_000);

  it('keeps f16 HDR crowns finite under 1e6 star radiance, freezes reducedMotion under live wind, and excludes defaulted oneill-banded-v1 glass bays', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const tierSize = rendererSizeForTier(tier.software);

    // 1. Defaulted oneill-banded-v1 (omitted bands) must exclude glass-bay tiles while drawing land strips.
    const defaultedOptionB: RingSpec = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480, // 80 level-2 tiles; Strip 0 Land [0, 3413 m), Strip 1 Window [3413, 6826 m)
      ends: 'caps',
      generator: 'oneill-banded-v1',
    };
    const rkB = computeRingKey(defaultedOptionB);
    const sunColorRef = { rgb: [1, 0.96, 0.9] as [number, number, number] };
    const { r, view, pass } = createHarness(
      { windStrength: 2.5, reducedMotion: true, bakeViewsPerFrame: 16 },
      'low',
      { current: 1 },
      tierSize,
    );
    r.uniforms.lightFill = (_ring, v, sunDir, sunColor, light, time) => {
      const inv = 1 / Math.hypot(0.6, 0.3, 0.74);
      sunDir[0] = 0.6 * inv;
      sunDir[1] = 0.3 * inv;
      sunDir[2] = 0.74 * inv;
      sunDir[3] = 1;
      sunColor[0] = sunColorRef.rgb[0];
      sunColor[1] = sunColorRef.rgb[1];
      sunColor[2] = sunColorRef.rgb[2];
      sunColor[3] = 0.0046;
      light.fill(0);
      time[0] = v.timeS;
      time[1] = 0.35;
    };
    await r.start();
    r.setRing(defaultedOptionB);
    await waitFor(() => r.stats.passes.includes('trees'));
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(tier.f16);
    expect(pass.cullUsingF16).toBe(tier.f16);
    expect(pass.lastUsedF16).toBe(tier.f16);

    pass.preloadMesh(generateSyntheticTreeMesh(defaultedOptionB.seed, 0, 0));
    // Preload a pure glass-bay tile (ts = 16 -> [4096, 4352) m) and a land-strip tile (ts = 0 -> [0, 256) m).
    pass.preloadTile(makeFlatRowTile(rkB, 16, 0, 0, 1.4));
    pass.preloadTile(makeFlatRowTile(rkB, 0, 0, 0, 1.4));

    // Looking into the glass bay must draw 0 non-black tree pixels.
    view.set({ ts0: 63, s: 32, u: 128, h: 16, yaw: 0, pitch: -0.05, fovRad: 1.0 }, true);
    r.frame();
    const glassImg = await captureFrame(r);
    expect(countNonBlackPixels(glassImg.rgba)).toBe(0);

    // 2. Looking into the land strip with reducedMotion = true AND strong 20 m/s live frame.wind:
    //    output must be bit-identical (exact 0-byte diff) across advancing timeS.
    const windRef: { current: readonly [number, number, number, number] } = {
      current: [0, 20, 1.0, 1.5],
    };
    const origWrite = r.uniforms.write.bind(r.uniforms);
    r.uniforms.write = (ui) => origWrite({ ...ui, wind: windRef.current });
    view.set({ ts0: 0, s: 4, u: 128, h: 16, yaw: 0, pitch: -0.08, fovRad: 1.0, timeS: 1.5 }, true);
    r.frame();
    const frozenA = await captureFrame(r);
    expect(countNonBlackPixels(frozenA.rgba)).toBeGreaterThan(0);
    windRef.current = [0, 20, 1.0, 8.75];
    view.set({ ts0: 0, s: 4, u: 128, h: 16, yaw: 0, pitch: -0.08, fovRad: 1.0, timeS: 8.75 }, true);
    r.frame();
    const frozenB = await captureFrame(r);
    let diffBytes = 0;
    for (let i = 0; i < frozenA.rgba.length; i++) {
      if (frozenA.rgba[i] !== frozenB.rgba[i]) diffBytes++;
    }
    expect(diffBytes).toBe(0);
    expect(pass.lastParamsUploadedBytes).toBe(0);

    // 3. Extreme star radiance (1e6, 1e5, 1e3): previously overflowed f16 sunColH * sunColH -> +Inf -> NaN.
    //    Must remain finite, visibly lit, and hue-preserved (red channel >> blue channel).
    sunColorRef.rgb = [1e6, 1e5, 1e3];
    r.frame();
    const hdrImg = await captureFrame(r);
    let litPixels = 0;
    let sumR = 0;
    let sumB = 0;
    for (let i = 0; i < hdrImg.rgba.length; i += 4) {
      const rr = hdrImg.rgba[i] ?? 0;
      const gg = hdrImg.rgba[i + 1] ?? 0;
      const bb = hdrImg.rgba[i + 2] ?? 0;
      if (rr > 2 || gg > 2 || bb > 2) {
        litPixels++;
        sumR += rr;
        sumB += bb;
      }
    }
    expect(litPixels).toBeGreaterThan(0);
    expect(sumR / litPixels).toBeGreaterThan(sumB / litPixels + 20);

    // 4. Non-finite sunColor channels (NaN / +Inf) stay finite under Metal 3 -ffast-math ordered guards.
    sunColorRef.rgb = [Number.NaN, 1.0, Number.POSITIVE_INFINITY];
    r.frame();
    const nanSafeImg = await captureFrame(r);
    expect(countNonBlackPixels(nanSafeImg.rgba)).toBeGreaterThan(0);
  }, 60_000);

  it('seats flared trunk bases flush on steep ridge crests without sky gaps and clips baked impostors below -0.05 m (#5432)', async (t) => {
    const tier = await getWebGpuTier();
    if (!tier.available) return t.skip();
    const dumpPath = import.meta.env.VITE_RIDGE_SHOTS as string | undefined;
    const tierSize = dumpPath
      ? { width: 320, height: 180, areaScale: (320 * 180) / (W * H) }
      : rendererSizeForTier(tier.software);
    const ring = { ...debugRing(), circumferenceM: 20_480, widthM: 8_192 };
    const rk = computeRingKey(ring);

    const buildFlaredTrunkMesh = (includeSkirt: boolean): TreeMesh => {
      const sides = 8;
      const rings: { y: number; r: number; sway: number; flute: number }[] = [];
      if (includeSkirt) {
        rings.push({ y: -1.6, r: 1.05, sway: 0, flute: 0.26 });
      }
      rings.push({ y: 0, r: 0.92, sway: 0, flute: 0.2 });
      rings.push({ y: 2.5, r: 0.56, sway: 0.04, flute: 0 });
      rings.push({ y: 8.0, r: 0.34, sway: 0.25, flute: 0 });
      rings.push({ y: 12.0, r: 0.14, sway: 0.45, flute: 0 });

      const pos: number[] = [];
      const norm: number[] = [];
      const attr: number[] = [];
      const idx: number[] = [];
      for (let r = 0; r < rings.length; r++) {
        const ringSpec = rings[r] as { y: number; r: number; sway: number; flute: number };
        for (let k = 0; k < sides; k++) {
          const theta = (k / sides) * Math.PI * 2;
          const wave = 0.72 * Math.cos(4 * theta) + 0.28 * Math.sin(3 * theta);
          const rad = ringSpec.r * (1 + ringSpec.flute * wave);
          const cs = Math.cos(theta);
          const sn = Math.sin(theta);
          pos.push(cs * rad, ringSpec.y, sn * rad);
          const nx = cs;
          const ny = 0.18;
          const nz = sn;
          const nLen = Math.hypot(nx, ny, nz);
          norm.push(nx / nLen, ny / nLen, nz / nLen);
          attr.push(0, ringSpec.sway);
        }
      }
      for (let r = 0; r < rings.length - 1; r++) {
        const a0 = r * sides;
        const b0 = (r + 1) * sides;
        for (let k = 0; k < sides; k++) {
          const next = (k + 1) % sides;
          idx.push(a0 + k, a0 + next, b0 + next, a0 + k, b0 + next, b0 + k);
        }
      }
      const lod0Count = idx.length;
      const positions = new Float32Array(pos);
      const normals = new Float32Array(norm);
      const attrs = new Float32Array(attr);
      const indices = new Uint32Array(idx);
      return {
        species: 0,
        variant: 0,
        positions,
        normals,
        attrs,
        indices,
        lods: [
          { first: 0, count: lod0Count },
          { first: 0, count: lod0Count },
        ],
        heightM: 12,
        radiusM: 1.15,
      };
    };

    const makeRidgeTile = (ts: number): TileData => {
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      const step = TILE_BASE_M / (TILE_HEIGHT_SAMPLES - 1);
      for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
        const u = gy * step;
        const h = 24 - Math.min(20, Math.abs(u - 32) * 0.95);
        for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
          heights[gy * TILE_HEIGHT_SAMPLES + gx] = h;
        }
      }
      return {
        key: { level: 0, ts, tu: 0 },
        ringKey: rk,
        heights,
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1),
        minH: 4,
        maxH: 24,
      };
    };

    const runRidgeScenario = async (includeSkirt: boolean, baseH: number) => {
      const terrain = new TerrainPass({
        initialQuality: 'high',
        detail: false,
        frustumCull: false,
      });
      const trees = new TreePass({
        initialQuality: 'high',
        windStrength: 0,
        bakeViewsPerFrame: 16,
      });
      const view = new FakeView();
      const r = new Renderer({
        size: { width: tierSize.width, height: tierSize.height },
        flags: new Set([terrainFlag, treesFlag]),
        quality: 'high',
        passes: [
          { id: 'terrain', module: { default: () => terrain, flag: terrainFlag } },
          { id: 'trees', module: { default: () => trees, flag: treesFlag } },
        ],
        view,
        input: null,
      });
      cleanups.push(() => r.destroy());
      r.uniforms.lightFill = (_ring, _v, sunDir, sunColor, light, time) => {
        const inv = 1 / Math.hypot(0.55, 0.3, 0.78);
        sunDir[0] = 0.55 * inv;
        sunDir[1] = 0.3 * inv;
        sunDir[2] = 0.78 * inv;
        sunDir[3] = 1;
        sunColor[0] = 1;
        sunColor[1] = 0.96;
        sunColor[2] = 0.9;
        sunColor[3] = 0.0046;
        light.fill(0);
        time[0] = 0;
        time[1] = 0.35;
      };
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.includes('terrain') && r.stats.passes.includes('trees'));
      await trees.waitForPendingPipelines();

      terrain.preloadTile(makeRidgeTile(0));
      terrain.preloadTile(makeRidgeTile(1));
      trees.preloadMesh(buildFlaredTrunkMesh(includeSkirt));
      const inst = new Float32Array(PLANT_INSTANCE_FLOATS);
      inst[PLANT_FIELD.ds] = 16;
      inst[PLANT_FIELD.du] = 32;
      inst[PLANT_FIELD.h] = baseH;
      inst[PLANT_FIELD.yaw] = 0;
      inst[PLANT_FIELD.scale] = 1.0;
      inst[PLANT_FIELD.species] = 0;
      inst[PLANT_FIELD.variant] = 0;
      inst[PLANT_FIELD.tint] = 0.5;
      trees.preloadTile({
        key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
        ringKey: rk,
        count: 1,
        instances: inst,
      });

      // Camera sits just above the steep ridge crest looking across the tree base and down both flanks.
      view.set({ ts0: 0, s: 10, u: 32, h: 24.25, yaw: 0, pitch: -0.04, fovRad: 0.9 }, true);
      r.frame();
      r.frame();
      return captureFrame(r);
    };

    const beforeImg = await runRidgeScenario(false, 24.0);
    const afterImg = await runRidgeScenario(true, 23.35);
    if (dumpPath) {
      const c = new OffscreenCanvas(beforeImg.width * 2 + 8, beforeImg.height + 24);
      const g = c.getContext('2d');
      if (g) {
        g.fillStyle = '#18202c';
        g.fillRect(0, 0, c.width, c.height);
        g.fillStyle = '#f0f4f8';
        g.font = '13px monospace';
        g.fillText('BEFORE (flat y=0 base on ridge)', 8, 16);
        g.fillText('AFTER (subterranean fluted skirt + embed + AO)', beforeImg.width + 16, 16);
        g.putImageData(
          new ImageData(new Uint8ClampedArray(beforeImg.rgba), beforeImg.width, beforeImg.height),
          0,
          24,
        );
        g.putImageData(
          new ImageData(new Uint8ClampedArray(afterImg.rgba), afterImg.width, afterImg.height),
          beforeImg.width + 8,
          24,
        );
        const buf = new Uint8Array(
          await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer(),
        );
        let bin = '';
        for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i] ?? 0);
        await commands.writeFile(dumpPath, btoa(bin), { encoding: 'base64' });
      }
    }

    // Inspect left/right base-shoulder contact zones around the ridge flanks: AFTER eliminates exposed
    // clear-background sky gaps underneath both flared trunk shoulders.
    const w = afterImg.width;
    const h = afterImg.height;
    const countBaseColClearGaps = (rgba: Uint8Array) => {
      let gaps = 0;
      const yMin = Math.floor(h * 0.45);
      const yMax = Math.floor(h * 0.72);
      const xMin = Math.floor(w * 0.38);
      const xMax = Math.floor(w * 0.62);
      for (let py = yMin; py < yMax; py++) {
        for (let px = xMin; px < xMax; px++) {
          const i = (py * w + px) * 4;
          const lum = (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
          if (lum <= 6) gaps++;
        }
      }
      return gaps;
    };
    const afterGaps = countBaseColClearGaps(afterImg.rgba);
    const beforeGaps = countBaseColClearGaps(beforeImg.rgba);
    expect(beforeGaps).toBeGreaterThan(afterGaps);

    // Verify impostor-bake.wgsl discards subterranean skirt (modelPos.y < -0.05) on Band 2 billboards:
    // draw an impostor with a wide subterranean skirt at h = 0 viewed horizontally at h = 0.0.
    const flatImpRing = { ...debugRing(), radiusM: 200_000, circumferenceM: 20_480, widthM: 8_192 };
    const flatImpRk = computeRingKey(flatImpRing);
    const {
      r: impR,
      view: impView,
      pass: impPass,
    } = createHarness({ windStrength: 0, bakeViewsPerFrame: 16 }, 'low', { current: 1 }, tierSize);
    await impR.start();
    impR.setRing(flatImpRing);
    await waitFor(() => impR.stats.passes.includes('trees'));
    await impPass.waitForPendingPipelines();
    impPass.preloadMesh(buildFlaredTrunkMesh(true));
    const uList = [20, 26, 32, 38, 44];
    const farInst = new Float32Array(uList.length * PLANT_INSTANCE_FLOATS);
    for (let idx = 0; idx < uList.length; idx++) {
      const o = idx * PLANT_INSTANCE_FLOATS;
      farInst[o + PLANT_FIELD.ds] = 70;
      farInst[o + PLANT_FIELD.du] = uList[idx] as number;
      farInst[o + PLANT_FIELD.h] = 0;
      farInst[o + PLANT_FIELD.scale] = 3.0;
    }
    impPass.preloadTile({
      key: { level: PLANT_TILE_LEVEL, ts: 1, tu: 0 }, // s = 326 m -> pure Band 2 on low
      ringKey: flatImpRk,
      count: uList.length,
      instances: farInst,
    });
    impPass.flushImpostorsNextFrame();
    impView.set({ ts0: 0, s: 0, u: 32, h: 0, yaw: 0, pitch: 0, fovRad: 0.7 }, true);
    for (let f = 0; f < 6 && impPass.stats.bakedVariants < 1; f++) {
      impR.frame();
    }
    impR.frame();
    const impShot = await captureFrame(impR);
    // Above horizon (top half) draws the trunk; deep below ground plane stays empty.
    let topLit = 0;
    let deepBelowGroundLit = 0;
    for (let py = 0; py < impShot.height; py++) {
      for (let px = 0; px < impShot.width; px++) {
        const i = (py * impShot.width + px) * 4;
        const lit =
          (impShot.rgba[i] ?? 0) > 2 ||
          (impShot.rgba[i + 1] ?? 0) > 2 ||
          (impShot.rgba[i + 2] ?? 0) > 2;
        if (!lit) continue;
        if (py < Math.floor(impShot.height * 0.5)) topLit++;
        if (py > Math.floor(impShot.height * 0.56)) deepBelowGroundLit++;
      }
    }
    expect(topLit).toBeGreaterThan(5);
    expect(deepBelowGroundLit).toBe(0);
  }, 60_000);
});
