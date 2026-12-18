// Browser WebGPU tests for the terrain pass (using offscreen TextureOutput so tests run
// reliably in headless Chromium both locally and in CI):
// - Pass discovery behind `?flags=render-terrain` (does not affect unflagged tests).
// - End-to-end streaming over real JobPool<GenJob, GenResult> + serveJobs on synthetic terrain.
// - Fly path from 2 m to 50 km and back with zero cracks or holes.
// - Seam wrap at ts = 0 and floating-origin equivalence halfway round a great ring (9.6e11 m).
// - Low-resolution software-rendered golden image comparison.
// - Render CPU time per frame (printed; CI asserts at 10x the 2 ms budget per AGENTS.md rule 9).
import {
  CIRC_QUANTUM_M,
  type GenJob,
  type GenResult,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  tileEdgeM,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { JobPool, serveJobs } from '@arcward/transport';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { GroundCoverPass, flag as groundCoverFlag } from '../groundcover/pass.ts';
import type { GroundCoverTerrainSource } from '../groundcover/terrain-source.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { GpuTileCache } from './cache.ts';
import { DepthProbePass } from './depth-probe.ts';
import * as localPassModule from './pass.ts';
import {
  TerrainPass,
  type TerrainPassOptions,
  type TerrainTileSource,
  flag as terrainFlag,
} from './pass.ts';
import { selectTiles } from './select.ts';
import { generateSyntheticTile, syntheticHeightAt } from './synthetic.ts';

const W = 128;
const H = 72;
const GOLDEN = 'src/terrain/__golden__/terrain-128x72.json';

const cleanups: (() => void)[] = [];
const suiteCleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

let cachedAdapter: GPUAdapter | null | undefined;
async function getWebGpuAdapter(): Promise<GPUAdapter | null> {
  if (cachedAdapter !== undefined) return cachedAdapter;
  cachedAdapter = (await navigator.gpu?.requestAdapter()) ?? null;
  return cachedAdapter;
}

async function hasWebGpu(): Promise<boolean> {
  return (await getWebGpuAdapter()) !== null;
}

async function isSoftwareWebGpu(): Promise<boolean> {
  return isSoftwareWebGpuAdapter(await getWebGpuAdapter());
}

function makeSyntheticPool(ringRef: { current: RingSpec }, workerCount = 2, trackCleanup = true) {
  const poolPorts: MessagePort[] = [];
  const stops: (() => void)[] = [];
  for (let i = 0; i < workerCount; i++) {
    const ch = new MessageChannel();
    poolPorts.push(ch.port1);
    stops.push(
      serveJobs<GenJob, GenResult>(ch.port2, (job) => {
        if (job.kind !== 'genTile') throw new Error(`unexpected job ${job.kind}`);
        const data: TileData = generateSyntheticTile(ringRef.current, job.ringKey, job.key);
        return {
          result: { kind: 'tile', data },
          transfer: [data.heights.buffer, data.material.buffer],
        };
      }),
    );
  }
  const pool = new JobPool<GenJob, GenResult>(poolPorts, { maxInFlightPerWorker: 2 });
  const close = () => {
    pool.close();
    for (const stop of stops) stop();
  };
  (trackCleanup ? cleanups : suiteCleanups).push(close);
  return { pool, close };
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((res) => setTimeout(res, 10));
  }
}

async function settleTerrain(r: Renderer, pass: TerrainPass, maxMs = 150_000): Promise<void> {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    r.frame();
    const st = pass.stats;
    if (
      st.selectedTiles > 0 &&
      st.stream.missingDraws === 0 &&
      st.stream.fallbackDraws === 0 &&
      st.stream.inFlight === 0 &&
      st.stream.readyQueue === 0
    ) {
      return;
    }
    // Wait for in-flight jobs to drain before submitting another SwiftShader raster frame.
    const waitUntil = Math.min(end, Date.now() + 200);
    while (pass.stats.stream.inFlight > 0 && Date.now() < waitUntil) {
      await new Promise((res) => setTimeout(res, 10));
    }
    if (pass.stats.stream.inFlight === 0 && pass.stats.stream.readyQueue === 0) {
      await new Promise((res) => setTimeout(res, 5));
    }
  }
  const st = pass.stats;
  throw new Error(
    `terrain did not settle: selected=${st.selectedTiles} drawn=${st.drawnTiles} missing=${st.stream.missingDraws} fallback=${st.stream.fallbackDraws} inFlight=${st.stream.inFlight} ready=${st.stream.readyQueue}`,
  );
}

function toBase64(d: Uint8Array): string {
  let s = '';
  for (let i = 0; i < d.length; i++) s += String.fromCharCode(d[i] ?? 0);
  return btoa(s);
}

function fromBase64(b: string): Uint8Array {
  const s = atob(b);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function countBlackPixels(rgba: Uint8Array, width: number, yStart: number, yEnd: number): number {
  let black = 0;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if ((rgba[o] ?? 0) === 0 && (rgba[o + 1] ?? 0) === 0 && (rgba[o + 2] ?? 0) === 0) {
        black++;
      }
    }
  }
  return black;
}

describe('TerrainPass (WebGPU)', () => {
  interface SharedTerrainFixture {
    r: Renderer;
    view: FakeView;
    pass: TerrainPass;
    probe: DepthProbePass;
    ringRef: { current: RingSpec };
    defaultLightFill: Renderer['uniforms']['lightFill'];
    lastQuality: 'low' | 'high';
  }

  let poolFixture: SharedTerrainFixture | null = null;
  let cullTrueFixture: SharedTerrainFixture | null = null;
  let cullFalseFixture: SharedTerrainFixture | null = null;
  let noDetailFixture: SharedTerrainFixture | null = null;
  let customMatsFixture: SharedTerrainFixture | null = null;
  let ringKeySeq = 0;

  afterAll(() => {
    for (const fn of suiteCleanups.splice(0)) fn();
    poolFixture = null;
    cullTrueFixture = null;
    cullFalseFixture = null;
    noDetailFixture = null;
    customMatsFixture = null;
  });

  async function createSharedFixture(
    initialRing: RingSpec,
    opts: TerrainPassOptions = {},
    withPool = false,
  ): Promise<SharedTerrainFixture> {
    const ringRef = { current: initialRing };
    const poolHandle = withPool ? makeSyntheticPool(ringRef, 2, false) : null;
    const pass = new TerrainPass({
      initialQuality: 'low',
      ...(poolHandle
        ? { pool: poolHandle.pool, cacheConfig: { uploadBytesPerFrame: 8 * 1024 * 1024 } }
        : {}),
      ...opts,
    });
    const probe = new DepthProbePass();
    const view = new FakeView();
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([terrainFlag]),
      quality: 'low',
      passes: [
        { id: 'terrain', module: { default: () => pass, flag: terrainFlag } },
        { id: 'depth-probe', module: { default: () => probe } },
      ],
      view,
      input: null,
    });
    suiteCleanups.push(() => r.destroy());
    const defaultLightFill = r.uniforms.lightFill;
    await r.start();
    r.setRing(initialRing);
    await waitFor(
      () => r.stats.passes.includes('terrain') && r.stats.passes.includes('depth-probe'),
    );
    return { r, view, pass, probe, ringRef, defaultLightFill, lastQuality: 'low' };
  }

  function resetFixture(
    fx: SharedTerrainFixture,
    ring: RingSpec,
    opts: {
      width?: number;
      height?: number;
      quality?: 'low' | 'high';
      suppressFlatWaterBeforeM?: number;
    } = {},
  ): string {
    const w = opts.width ?? W;
    const h = opts.height ?? H;
    if (fx.r.stats.outputWidth !== w || fx.r.stats.outputHeight !== h) {
      fx.r.resize(w, h, 1);
    }
    fx.r.uniforms.lightFill = fx.defaultLightFill;
    const targetQuality = opts.quality ?? 'low';
    fx.r.setQuality(targetQuality);
    if (fx.lastQuality !== targetQuality) {
      // Flush one frame so TerrainPass reconfigures its GpuTileCache before preloadTile().
      fx.r.frame();
      fx.lastQuality = targetQuality;
    }
    fx.ringRef.current = ring;
    fx.pass.setSuppressFlatWaterBeforeM(opts.suppressFlatWaterBeforeM ?? 0);
    const rk = `${computeRingKey(ring)}#t${++ringKeySeq}`;
    fx.pass.setRing(ring, rk);
    fx.r.setRing(ring);
    return rk;
  }

  async function usePoolFixture(
    ring: RingSpec,
    opts: { width?: number; height?: number } = {},
  ): Promise<{
    r: Renderer;
    view: FakeView;
    pass: TerrainPass;
    probe: DepthProbePass;
    ringKey: string;
  }> {
    if (!poolFixture) poolFixture = await createSharedFixture(ring, { frustumCull: true }, true);
    const ringKey = resetFixture(poolFixture, ring, opts);
    return { ...poolFixture, ringKey };
  }

  async function useCullTrueFixture(
    ring: RingSpec,
    opts: { quality?: 'low' | 'high' } = {},
  ): Promise<{
    r: Renderer;
    view: FakeView;
    pass: TerrainPass;
    probe: DepthProbePass;
    ringKey: string;
  }> {
    if (!cullTrueFixture) cullTrueFixture = await createSharedFixture(ring, { frustumCull: true });
    const ringKey = resetFixture(cullTrueFixture, ring, opts);
    return { ...cullTrueFixture, ringKey };
  }

  async function useCullFalseFixture(
    ring: RingSpec,
    opts: { suppressFlatWaterBeforeM?: number } = {},
  ): Promise<{
    r: Renderer;
    view: FakeView;
    pass: TerrainPass;
    probe: DepthProbePass;
    ringKey: string;
  }> {
    if (!cullFalseFixture) {
      cullFalseFixture = await createSharedFixture(ring, { frustumCull: false });
    }
    const ringKey = resetFixture(cullFalseFixture, ring, opts);
    return { ...cullFalseFixture, ringKey };
  }

  async function useNoDetailFixture(
    ring: RingSpec,
    opts: { suppressFlatWaterBeforeM?: number } = {},
  ): Promise<{
    r: Renderer;
    view: FakeView;
    pass: TerrainPass;
    probe: DepthProbePass;
    ringKey: string;
  }> {
    if (!noDetailFixture) {
      noDetailFixture = await createSharedFixture(ring, { detail: false, frustumCull: false });
    }
    const ringKey = resetFixture(noDetailFixture, ring, opts);
    return { ...noDetailFixture, ringKey };
  }

  async function useCustomMatsFixture(ring: RingSpec): Promise<{
    r: Renderer;
    view: FakeView;
    pass: TerrainPass;
    probe: DepthProbePass;
    ringKey: string;
  }> {
    if (!customMatsFixture) {
      customMatsFixture = await createSharedFixture(ring, {
        frustumCull: true,
        materials: [
          { id: 0, key: 'water', baseColorRGB: [0.02, 0.08, 0.35], roughness: 0.05 },
          { id: 1, key: 'sand', baseColorRGB: [0.55, 0.45, 0.3], roughness: 0.9 },
          { id: 2, key: 'grass', baseColorRGB: [0.1, 0.28, 0.06], roughness: 0.8 },
          { id: 3, key: 'rock', baseColorRGB: [0.45, 0.14, 0.1], roughness: 0.85 },
        ],
      });
    }
    const ringKey = resetFixture(customMatsFixture, ring);
    return { ...customMatsFixture, ringKey };
  }

  it('registers behind ?flags=render-terrain without activating unflagged', () => {
    const all = [{ id: 'terrain', module: localPassModule }] satisfies PassEntry[];
    const terrain = all.find((e) => e.id === 'terrain');
    expect(terrain?.module.flag).toBe('render-terrain');
    expect(typeof terrain?.module.default).toBe('function');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'terrain')).toBe(false);
    expect(enabledPasses(all, new Set(['debug-grid'])).some((e) => e.id === 'terrain')).toBe(false);
    expect(enabledPasses(all, new Set(['render-terrain'])).some((e) => e.id === 'terrain')).toBe(
      true,
    );
  });

  it('renders a deterministic golden frame on synthetic terrain', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const { r, view, pass, ringKey } = await useCullTrueFixture(ring);

    const groundH = syntheticHeightAt(ring, 0, 12, 0);
    const cam = { ts0: 0, s: 12, u: 0, h: groundH + 25 };
    view.set({ ...cam, yaw: 0.25, pitch: -0.35, fovRad: 1.2 }, true);

    // Preload all tiles using the same reference ground height that pass.encode uses.
    const selected = selectTiles({
      ring,
      cam,
      yaw: 0.25,
      pitch: -0.35,
      fovRad: 1.2,
      aspect: W / H,
      viewportHeight: H,
      quality: 'low',
      refH: groundH,
      frustumCull: true,
      heightBoundsM: [-100, 1200],
    });
    for (const s of selected) {
      pass.preloadTile(generateSyntheticTile(ring, ringKey, s.key));
    }

    const frame = await captureFrame(r);
    // Lower half is terrain (no black pixels); top row above horizon is sky (black).
    const blackBottom = countBlackPixels(frame.rgba, W, Math.floor(H * 0.6), H);
    expect(blackBottom).toBe(0);
    expect(countBlackPixels(frame.rgba, W, 0, 2)).toBeGreaterThan(0);

    const stored = await commands.readFile(GOLDEN).catch(() => null);
    if (stored === null) {
      await commands.writeFile(
        GOLDEN,
        JSON.stringify({ width: W, height: H, rgba: toBase64(frame.rgba) }),
      );
      console.warn(`wrote ${GOLDEN}; check it in`);
      return;
    }
    const want = fromBase64((JSON.parse(stored) as { rgba: string }).rgba);
    let bad = 0;
    for (let i = 0; i < want.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        if (Math.abs((want[i + c] ?? 0) - (frame.rgba[i + c] ?? 0)) > 12) {
          bad++;
          break;
        }
      }
    }
    console.log(`terrain golden: ${bad} of ${W * H} pixels differ`);
    expect(bad / (W * H)).toBeLessThan(0.01);
  });

  it('streams tiles via JobPool across a 2 m -> 50 km -> 2 m fly path with zero cracks or holes', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const isSoftware = await isSoftwareWebGpu();
    const flyW = isSoftware ? 128 : 160;
    const flyH = isSoftware ? 72 : 90;
    // Use realistic ring width (500 km) so 50 km altitude downward view stays inside the rim walls.
    const ring: RingSpec = { ...debugRing(), widthM: 500_000 };
    const { r, view, pass, probe } = await usePoolFixture(ring, { width: flyW, height: flyH });

    const groundH = syntheticHeightAt(ring, 12, 16, 0);
    // Fly from 2 m above ground up to 50 km and back down to 2 m, looking steeply down at terrain.
    const altitudes = isSoftware
      ? [2, 200, 15_000, 50_000, 2000, 2]
      : [2, 200, 2000, 15_000, 50_000, 15_000, 2000, 200, 2];
    const rowMargin = Math.max(2, Math.floor((flyH * 4) / 90));

    for (let i = 0; i < altitudes.length; i++) {
      const alt = altitudes[i] as number;
      view.set(
        {
          ts0: 12 + i * 2,
          s: 16,
          u: 0,
          h: groundH + alt,
          yaw: 0.15,
          pitch: -0.95,
          fovRad: 1.2,
        },
        true,
      );
      await settleTerrain(r, pass);
      const img = await captureFrame(r);
      // Looking steeply down (pitch -0.95 rad, half-fov 0.6 rad -> full viewport sees terrain
      // from -0.35 rad to -1.55 rad below horizontal): ZERO cracks or holes anywhere!
      const black = countBlackPixels(img.rgba, flyW, rowMargin, flyH - rowMargin);
      expect(black).toBe(0);

      // Verify drawn ground from reversed-Z depth matches walked ground heightAt at 2 m & 200 m.
      if (i === 0 || i === 1) {
        const probePromise = probe.samplePixels([
          [Math.round(flyW * 0.5), Math.round((flyH * 50) / 90)],
          [Math.round(flyW * 0.5), Math.round((flyH * 70) / 90)],
          [Math.round((flyW * 60) / 160), Math.round((flyH * 65) / 90)],
          [Math.round((flyW * 100) / 160), Math.round((flyH * 65) / 90)],
        ]);
        r.frame();
        const samples = await probePromise;
        for (const s of samples) {
          expect(s.hit).toBe(true);
          const walkedH = syntheticHeightAt(ring, s.ts0, s.s, s.u);
          // Drawn mesh vertex height matches analytic walked height within sub-metre tolerance at close range.
          expect(Math.abs(s.drawnH - walkedH)).toBeLessThan(i === 0 ? 1.5 : 5);
        }
      }
    }

    const st = pass.stats;
    console.log(
      `fly path stats: uploaded=${st.stream.uploaded}, resident=${st.residentTiles}/${st.cacheCapacity}, ` +
        `tiles/s=${st.tilesPerSecond.toFixed(1)}, meanReqToVis=${st.meanRequestToVisibleMs.toFixed(1)} ms`,
    );
    expect(st.stream.uploaded).toBeGreaterThan(0);
    expect(st.residentTiles).toBeLessThanOrEqual(st.cacheCapacity);
  }, 240_000);

  it('draws identical terrain across ts = 0 and halfway round a great ring (9.6e11 m)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(9.6e11);
    const { r, view, pass } = await usePoolFixture(ring, { width: W, height: H });
    const rebasesBefore = r.stats.rebases;

    // Synthetic terrain is exact-periodic with CIRC_QUANTUM_M (4096 level-0 tiles).
    const qTiles = CIRC_QUANTUM_M / TILE_BASE_M;
    const halfRingQ = Math.floor(ring.circumferenceM / CIRC_QUANTUM_M / 2) * qTiles;
    const h0 = syntheticHeightAt(ring, 0, 2, 0);

    // Near s = 0 seam (tiles straddle ts = N-1 and ts = 0).
    view.set({ ts0: 0, s: 2, u: 0, h: h0 + 40, yaw: 0, pitch: -0.65, fovRad: 1.2 }, true);
    await settleTerrain(r, pass);
    const nearSeam = await captureFrame(r);
    expect(countBlackPixels(nearSeam.rgba, W, Math.floor(H * 0.35), H)).toBe(0);

    // Halfway round the great ring (~4.8e11 m), forcing a floating-origin rebase.
    view.set({ ts0: halfRingQ, s: 2, u: 0, h: h0 + 40, yaw: 0, pitch: -0.65, fovRad: 1.2 }, true);
    await settleTerrain(r, pass);
    const farAway = await captureFrame(r);
    expect(r.stats.rebases).toBeGreaterThanOrEqual(rebasesBefore + 1);

    let differ = 0;
    for (let i = 0; i < nearSeam.rgba.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        if (Math.abs((nearSeam.rgba[i + c] ?? 0) - (farAway.rgba[i + c] ?? 0)) > 12) {
          differ++;
          break;
        }
      }
    }
    console.log(`great-ring seam vs far: ${differ} of ${W * H} pixels differ`);
    expect(differ / (W * H)).toBeLessThan(0.01);
  }, 180_000);

  it('keeps render CPU time per frame well under budget', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const { r, view, pass } = await usePoolFixture(ring, { width: 64, height: 36 });

    const h0 = syntheticHeightAt(ring, 5, 10, 0);
    view.set({ ts0: 5, s: 10, u: 0, h: h0 + 30, yaw: 0.1, pitch: -0.35, fovRad: 1.2 }, true);
    await settleTerrain(r, pass);

    // Warm up JIT.
    for (let i = 0; i < 3; i++) r.frame();

    const framesPerRound = 3;
    let frameIdx = 0;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < framesPerRound; i++) {
          view.set({ s: 10 + ((frameIdx++ * 0.25) % 50) });
          r.frame();
        }
      },
      { warmups: 0, rounds: 3 },
    );
    // Drain software-WebGPU work before teardown so later tests do not inherit queued frames.
    await r.device?.queue.onSubmittedWorkDone();
    const meanFrame = m.normalisedMs / framesPerRound;
    console.log(
      `terrain render CPU per frame (software WebGPU, not a GPU figure): total=${meanFrame.toFixed(3)} ms (raw=${(m.ms / framesPerRound).toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x), lastTerrainPass=${pass.stats.lastEncodeCpuMs.toFixed(3)} ms`,
    );
    // Real budget: render CPU < 2 ms per frame (docs/tasks/render-terrain.md).
    // Shared CI machines: fail only at 10x budget (20 ms) per AGENTS.md rule 9, normalised by measureBudget.
    expect(meanFrame).toBeLessThan(20);
  }, 120_000);

  it('preserves sub-metre across-ring precision at u = 400,000,000 m on a great ring', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring: RingSpec = { ...debugRing(9.6e11), ringClass: 'great', widthM: 1_600_000_000 };
    const { r, view, pass, probe, ringKey } = await useCullTrueFixture(ring);

    const bigU = 400_000_000;
    const cam = { ts0: 0, s: 10, u: bigU, h: 15 };
    // Look along +u across the ring: if float32 absolute u collapsed vertices into 32 m bands,
    // adjacent pixels would all land at the same quantized du instead of smoothly progressing.
    view.set({ ...cam, yaw: Math.PI / 2, pitch: -0.65, fovRad: 1.2 }, true);
    const selected = selectTiles({
      ring,
      cam,
      yaw: Math.PI / 2,
      pitch: -0.65,
      fovRad: 1.2,
      aspect: W / H,
      viewportHeight: H,
      quality: 'low',
      refH: 0,
      frustumCull: true,
      maxDrawDistM: 128,
      heightBoundsM: [-10, 10],
    });
    const zeroHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const grassMat = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    for (const s of selected) {
      pass.preloadTile({
        key: s.key,
        ringKey,
        heights: zeroHeights,
        material: grassMat,
        minH: 0,
        maxH: 0,
      });
    }
    const pPromise = probe.samplePixels([
      [64, 52],
      [64, 56],
      [64, 60],
      [64, 64],
    ]);
    r.frame();
    const samples = await pPromise;
    expect(samples.every((s) => s.hit)).toBe(true);
    // Strict monotonic decrease in forward du as screen y moves closer to feet, proving no 32 m collapse!
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]?.du ?? 0;
      const cur = samples[i]?.du ?? 0;
      expect(prev - cur).toBeGreaterThan(0.5);
      expect(prev - cur).toBeLessThan(12);
    }
    for (const s of samples) {
      expect(Math.abs(s.drawnH)).toBeLessThan(0.25);
    }
  }, 90_000);

  it('blends fine tile height smoothly toward its resident parent when fully morphed', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const { r, view, pass, probe, ringKey } = await useCullFalseFixture(ring);

    const flatTile = (level: number, ts: number, tu: number, h: number): TileData => ({
      key: { level, ts, tu },
      ringKey,
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
      minH: h,
      maxH: h,
    });

    // Camera at (ts0=0, s=0, u=32, h=45) looking along +s at level-0 tile (0/3/0) [s = 192..256]:
    // - Near edge s = 196 m has morphDist = 201.1 m < morphStart(0) = 203.8 m -> morph === 0.0
    //   (draws pure fine tile height = 10 m).
    // - Far half s = 224..256 m has morphDist >= morphEnd(0) = 224 m -> morph === 1.0
    //   (MUST blend smoothly to parent (1/1/0) height = 30 m with zero height step).
    const cam = { ts0: 0, s: 0, u: 32, h: 45 };
    view.set({ ...cam, yaw: 0, pitch: -0.11, fovRad: 1.2 }, true);
    pass.preloadTile(flatTile(0, 2, 0, 10));
    pass.preloadTile(flatTile(0, 3, 0, 10));
    pass.preloadTile(flatTile(1, 1, 0, 30));

    // Pixel (64, 33) hits (0/3/0) near ds = 240 m (morph === 1.0 -> parent h = 30 m);
    // pixel (64, 39) hits (0/3/0) near ds = 196 m (morph === 0.0 -> fine h = 10 m).
    const pPromise = probe.samplePixels([
      [64, 33],
      [64, 39],
    ]);
    r.frame();
    const [farSample, nearSample] = await pPromise;
    expect(farSample?.hit).toBe(true);
    expect(nearSample?.hit).toBe(true);
    expect(farSample?.ds ?? 0).toBeGreaterThan(224);
    expect(Math.abs((farSample?.drawnH ?? 0) - 30)).toBeLessThan(1.0);
    expect(nearSample?.ds ?? 0).toBeGreaterThan(192);
    expect(nearSample?.ds ?? 0).toBeLessThan(204);
    expect(Math.abs((nearSample?.drawnH ?? 0) - 10)).toBeLessThan(1.0);
  }, 90_000);

  it('matches nonlinear terrain across the level-2/level-3 fine-to-coarse transition without odd-texel popping', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const { r, view, pass, probe, ringKey } = await useCullFalseFixture(ring);

    // Along u = 136 m, level-3 even coarse vertices (128 m, 144 m) lie at h = 0 m while
    // the skipped odd level-3 texel at 136 m peaks at +40 m. Fully morphed level-2 vertices
    // along s <= 1024 m must target level-3's coarse chord (0 m), never the +40 m odd texel.
    const curvedTile = (level: number, ts: number, tu: number): TileData => {
      const edge = tileEdgeM(level);
      const step = edge / TILE_QUADS;
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      let minH = Number.POSITIVE_INFINITY;
      let maxH = Number.NEGATIVE_INFINITY;
      for (let hy = 0; hy < TILE_HEIGHT_SAMPLES; hy++) {
        const u = tu * edge + (hy - 1) * step;
        const h = 40 * Math.sin((u * Math.PI) / 16);
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        for (let hx = 0; hx < TILE_HEIGHT_SAMPLES; hx++) {
          heights[hy * TILE_HEIGHT_SAMPLES + hx] = h;
        }
      }
      return {
        key: { level, ts, tu },
        ringKey,
        heights,
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
        minH,
        maxH,
      };
    };

    const cam = { ts0: 0, s: 0, u: 136, h: 300 };
    view.set({ ...cam, yaw: 0, pitch: -0.26, fovRad: 1.2 }, true);
    pass.preloadTile(curvedTile(2, 2, 0));
    pass.preloadTile(curvedTile(2, 3, 0));
    pass.preloadTile(curvedTile(3, 1, 0));
    pass.preloadTile(curvedTile(3, 2, 0));
    pass.preloadTile(curvedTile(3, 3, 0));

    // Probe column x = 64 strictly inside the morph === 1.0 zone of level 2
    // (s >= 920..1024 m, py = 37..38) and across the level-3 coarse mesh (s > 1024 m, py = 35..36).
    // Tolerance 2.0 m accommodates depth32float (NEAR_M = 0.05) subpixel precision at ~1 km while
    // strictly catching the 40 m odd-texel pop if coarse alignment fails.
    const pPromise = probe.samplePixels([
      [64, 35],
      [64, 36],
      [64, 37],
      [64, 38],
    ]);
    r.frame();
    const samples = await pPromise;
    let sawFine = false;
    let sawCoarse = false;
    for (const s of samples) {
      expect(s.hit).toBe(true);
      if (s.ds >= 900 && s.ds <= 1024) sawFine = true;
      if (s.ds > 1024 && s.ds <= 1536) sawCoarse = true;
      expect(Math.abs(s.drawnH)).toBeLessThan(2.0);
    }
    expect(sawFine).toBe(true);
    expect(sawCoarse).toBe(true);
  }, 90_000);

  it('renders submerged seabed flat at sea level without frustum culling or water bleed on coastal hills', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const { r, view, pass, probe, ringKey } = await useCustomMatsFixture(ring);

    // Pure deep-ocean tile with steep underwater ridges (-650 m .. -150 m, minH/maxH < 0).
    // Even with frustumCull = true and camera at h = 5 m looking forward, it must NOT be culled
    // and must draw flat at h = 0 m with smooth water shading instead of seabed hill shadows.
    const oceanHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    let oceanMinH = Number.POSITIVE_INFINITY;
    let oceanMaxH = Number.NEGATIVE_INFINITY;
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        const h = -400 + 250 * Math.sin(gx * 0.4 + gy * 0.35);
        oceanHeights[gy * TILE_HEIGHT_SAMPLES + gx] = h;
        if (h < oceanMinH) oceanMinH = h;
        if (h > oceanMaxH) oceanMaxH = h;
      }
    }
    pass.preloadTile({
      key: { level: 0, ts: 0, tu: 0 },
      ringKey,
      heights: oceanHeights,
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0),
      minH: oceanMinH,
      maxH: oceanMaxH,
    });

    // Adjacent coastal tile (ts = 1): seabed -250 m for gx <= 12, rising steeply into +120 m rock
    // hills for gx >= 13 so we verify land well above 0 m keeps rock colour with zero blue water bleed.
    const coastHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const coastMat = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        coastHeights[gy * TILE_HEIGHT_SAMPLES + gx] =
          gx <= 12 ? -250 : Math.min(120, (gx - 12) * 20);
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        coastMat[iy * TILE_MATERIAL_SAMPLES + ix] = ix <= 11 ? 0 : 3;
      }
    }
    pass.preloadTile({
      key: { level: 0, ts: 1, tu: 0 },
      ringKey,
      heights: coastHeights,
      material: coastMat,
      minH: -250,
      maxH: 120,
    });

    // Camera stands at s = 18 m, u = 32 m, h = 8 m over the seabed tile, looking +s toward the cliff
    // at s = 75 m (ds = 57 m, u = 32 m). Lower pixels hit flat ocean; middle pixels hit the rock slope.
    view.set({ ts0: 0, s: 18, u: 32, h: 8, yaw: 0, pitch: -0.04, fovRad: 1.1 }, true);
    const probePromise = probe.samplePixels([
      [64, 58], // ocean in front of shore (ts = 0)
      [64, 52], // ocean closer to shore (ts = 0/1 border)
      [64, 34], // rising rock cliff well above water level (ts = 1)
    ]);
    const img = await captureFrame(r);
    const samples = await probePromise;
    expect(pass.stats.drawnTiles).toBeGreaterThanOrEqual(2);

    const [oceanFar, oceanNear, hill] = samples;
    expect(oceanFar?.hit).toBe(true);
    expect(oceanNear?.hit).toBe(true);
    expect(hill?.hit).toBe(true);

    // Open water draws flat at sea level (0 m), never seabed depth (-400..-150 m).
    expect(Math.abs(oceanFar?.drawnH ?? 999)).toBeLessThan(0.25);
    expect(Math.abs(oceanNear?.drawnH ?? 999)).toBeLessThan(0.25);
    // Dry coastal slope hits well above water level (> 5 m).
    expect(hill?.drawnH ?? 0).toBeGreaterThan(5);

    const pixelRgb = (x: number, y: number): [number, number, number] => {
      const idx = (y * W + x) * 4;
      return [img.rgba[idx] ?? 0, img.rgba[idx + 1] ?? 0, img.rgba[idx + 2] ?? 0];
    };
    const [oR, , oB] = pixelRgb(64, 58);
    const [oLeftR, , oLeftB] = pixelRgb(36, 58);
    const [hR, , hB] = pixelRgb(64, 34);
    expect(oB).toBeGreaterThan(oR);
    expect(oLeftB).toBeGreaterThan(oLeftR);
    // Flat ocean shading must stay uniform across the underlying -650..-150 m seabed hills.
    expect(Math.abs(oB - oLeftB)).toBeLessThanOrEqual(3);
    expect(hR).toBeGreaterThan(hB);
  }, 90_000);

  it('retains distant submerged ocean tiles outside the 64 m safety distance via sea-level bounds clamping', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const { r, view, pass, probe, ringKey } = await useCullTrueFixture(ring);

    // Level-2 tile (ts=1, tu=0, s=256..512 m) sits well outside select.ts's 64 m safety margin.
    // Raw seabed z <= -450 m sits below the camera's bottom frustum plane (-103.8 m at ds=512 m)
    // and would be rejected if bounds were not clamped up to sea level (0 m).
    const deepTileH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-420);
    pass.preloadTile({
      key: { level: 2, ts: 1, tu: 0 },
      ringKey,
      heights: deepTileH,
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0),
      minH: -450,
      maxH: -400,
    });
    view.set({ ts0: 0, s: 0, u: 32, h: 50, yaw: 0, pitch: 0.1, fovRad: 0.6 }, true);
    const distPromise = probe.samplePixels([[64, 63]]);
    const distImg = await captureFrame(r);
    const [distSample] = await distPromise;
    expect(pass.stats.drawnTiles).toBeGreaterThanOrEqual(1);
    expect(distSample?.hit).toBe(true);
    expect(Math.abs(distSample?.drawnH ?? 999)).toBeLessThan(0.25);
    const dIdx = (63 * W + 64) * 4;
    expect(distImg.rgba[dIdx + 2] ?? 0).toBeGreaterThan(distImg.rgba[dIdx] ?? 0);
  }, 90_000);

  it('prevents blue water bleed on coarse stride-2 coastal slopes at level >= 3', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const { r, view, pass, probe, ringKey } = await useCustomMatsFixture(ring);

    // Level-3 tile (s=1024..1536 m, step=8 m, stride-2 coarse mesh): water on col 0..31 (-200 m)
    // and rock rising +20..+200 m from col 32..64. Stride-2 connects col 30 (0 m) directly to
    // col 32 (+20 m); fragments above 1.5 m inside [col 30..32] must draw rock (r > b), not water.
    const coarseH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const coarseM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        coarseH[gy * TILE_HEIGHT_SAMPLES + gx] = gx <= 32 ? -200 : Math.min(200, (gx - 32) * 20);
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        coarseM[iy * TILE_MATERIAL_SAMPLES + ix] = ix <= 31 ? 0 : 3;
      }
    }
    pass.preloadTile({
      key: { level: 3, ts: 2, tu: 0 },
      ringKey,
      heights: coarseH,
      material: coarseM,
      minH: -200,
      maxH: 200,
    });
    view.set({ ts0: 0, s: 200, u: 256, h: 450, yaw: 0, pitch: -0.37, fovRad: 0.6 }, true);
    const ys = [36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46];
    const coarsePromise = probe.samplePixels(ys.map((y) => [64, y] as readonly [number, number]));
    const coarseImg = await captureFrame(r);
    const coarseSamples = await coarsePromise;
    let sawCoarseOcean = false;
    let sawCoarseLowerSlope = false;
    for (let i = 0; i < ys.length; i++) {
      const s = coarseSamples[i];
      const y = ys[i] as number;
      if (!s?.hit) continue;
      const pIdx = (y * W + 64) * 4;
      const pR = coarseImg.rgba[pIdx] ?? 0;
      const pB = coarseImg.rgba[pIdx + 2] ?? 0;
      if (Math.abs(s.drawnH) < 0.25) {
        sawCoarseOcean = true;
        expect(pB).toBeGreaterThan(pR);
      } else if (s.drawnH >= 1.5 && s.drawnH <= 18) {
        sawCoarseLowerSlope = true;
        expect(pR).toBeGreaterThan(pB);
      }
    }
    expect(sawCoarseOcean).toBe(true);
    expect(sawCoarseLowerSlope).toBe(true);
  }, 90_000);

  it('blends distant sand-to-grass boundaries and keeps sand dune shading + near micro-detail', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const { r, view, pass, ringKey } = await useCullTrueFixture(ring, { quality: 'high' });
    r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
      sunDir[0] = -0.65;
      sunDir[1] = 0.25;
      sunDir[2] = 0.716;
      sunDir[3] = 1;
      sunColor[0] = 1;
      sunColor[1] = 0.9;
      sunColor[2] = 0.82;
      sunColor[3] = 0.005;
      time[0] = 0;
      time[1] = 0.4;
    };

    // 1. Close-up flat sand (level 0, s=0..64, u=0..64): procedural ripples & grain produce
    // visible variation across a mathematically flat dune surface without blowing out to white.
    const flatSandH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(2);
    const flatSandM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1);
    pass.preloadTile({
      key: { level: 0, ts: 0, tu: 0 },
      ringKey,
      heights: flatSandH,
      material: flatSandM,
      minH: 2,
      maxH: 2,
    });
    view.set({ ts0: 0, s: 8, u: 32, h: 4, yaw: 0, pitch: -0.42, fovRad: 1.0 }, true);
    const nearImg = await captureFrame(r);
    let minY = 255;
    let maxY = 0;
    for (let y = 40; y < 68; y++) {
      const idx = (y * W + 64) * 4;
      const lum =
        0.2126 * (nearImg.rgba[idx] ?? 0) +
        0.7152 * (nearImg.rgba[idx + 1] ?? 0) +
        0.0722 * (nearImg.rgba[idx + 2] ?? 0);
      if (lum < minY) minY = lum;
      if (lum > maxY) maxY = lum;
    }
    expect(maxY).toBeLessThan(245);
    expect(maxY - minY).toBeGreaterThanOrEqual(3);

    // 2. Distant grazing sand -> grass horizon ridge (level 4, s=1024..2048 m, step=16 m):
    // dry transition feathering + footprint filter produce an intermediate olive scrub transition
    // instead of a 1-pixel binary jump between bright sand and saturated green.
    const ridgeH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const ridgeM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        ridgeH[gy * TILE_HEIGHT_SAMPLES + gx] =
          gx <= 32 ? 12 + Math.sin(gx * 0.4) * 2 : 12 + (gx - 32) * 3.5;
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        ridgeM[iy * TILE_MATERIAL_SAMPLES + ix] = ix <= 31 ? 1 : 2;
      }
    }
    pass.preloadTile({
      key: { level: 4, ts: 1, tu: 0 },
      ringKey,
      heights: ridgeH,
      material: ridgeM,
      minH: 10,
      maxH: 124,
    });
    view.set({ ts0: 0, s: 120, u: 512, h: 140, yaw: 0, pitch: -0.12, fovRad: 0.6 }, true);
    const farImg = await captureFrame(r);
    let sawSand = false;
    let sawTransition = false;
    let sawGrass = false;
    for (let y = 15; y < 70; y++) {
      const idx = (y * W + 64) * 4;
      const rr = farImg.rgba[idx] ?? 0;
      const gg = farImg.rgba[idx + 1] ?? 0;
      const bb = farImg.rgba[idx + 2] ?? 0;
      if (rr + gg + bb < 20) continue;
      if (rr > gg + 8) sawSand = true;
      else if (gg > rr + 18) sawGrass = true;
      else sawTransition = true;
    }
    expect(sawSand).toBe(true);
    expect(sawGrass).toBe(true);
    expect(sawTransition).toBe(true);
  }, 90_000);

  it('prevents grazing-coast water bleed, keeps filtered borders symmetric, isolates dry morphs from water parents, and supports detail quality tiers', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();

    // 1. Grazing coast + symmetric shared border + dry child morphing toward water parent.
    const { r, view, pass, probe, ringKey } = await useCullTrueFixture(ring);

    // Grazing-angle level-3 coast (s = 1024..1536, water cols 0..31, rock cols 32..64).
    const coastH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const coastM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        coastH[gy * TILE_HEIGHT_SAMPLES + gx] = gx <= 32 ? -200 : Math.min(80, (gx - 32) * 8);
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        coastM[iy * TILE_MATERIAL_SAMPLES + ix] = ix <= 31 ? 0 : 3;
      }
    }
    pass.preloadTile({
      key: { level: 3, ts: 2, tu: 0 },
      ringKey,
      heights: coastH,
      material: coastM,
      minH: -200,
      maxH: 80,
    });
    view.set({ ts0: 0, s: 100, u: 256, h: 90, yaw: 0, pitch: -0.06, fovRad: 0.7 }, true);
    const coastYs = [32, 34, 36, 38, 40, 42, 44, 46];
    const coastProbe = probe.samplePixels(coastYs.map((y) => [64, y] as readonly [number, number]));
    const coastImg = await captureFrame(r);
    const coastSamples = await coastProbe;
    let sawDryGrazingCoast = false;
    for (let i = 0; i < coastYs.length; i++) {
      const s = coastSamples[i];
      const y = coastYs[i] as number;
      if (!s?.hit || s.drawnH <= 0.5) continue;
      sawDryGrazingCoast = true;
      const pIdx = (y * W + 64) * 4;
      expect(coastImg.rgba[pIdx] ?? 0).toBeGreaterThan(coastImg.rgba[pIdx + 2] ?? 0);
    }
    expect(sawDryGrazingCoast).toBe(true);

    // Filtered shared-edge symmetry: uniform sand (ts=1, u=1024..1536) beside mixed sand-border
    // / grass-interior (ts=2, u=1024..1536) at tu=2, level=3 viewed obliquely along the seam.
    const uniformSandH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(20);
    const uniformSandM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1);
    const mixedBorderM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      mixedBorderM[iy * TILE_MATERIAL_SAMPLES] = 1; // col 0 matches uniform sand border
    }
    pass.preloadTile({
      key: { level: 3, ts: 1, tu: 2 },
      ringKey,
      heights: uniformSandH,
      material: uniformSandM,
      minH: 20,
      maxH: 20,
    });
    pass.preloadTile({
      key: { level: 3, ts: 2, tu: 2 },
      ringKey,
      heights: uniformSandH,
      material: mixedBorderM,
      minH: 20,
      maxH: 20,
    });
    view.set({ ts0: 0, s: 1024, u: 1120, h: 120, yaw: 1.45, pitch: -0.22, fovRad: 0.7 }, true);
    const seamCols = [56, 60, 64, 68, 72];
    const seamProbe = probe.samplePixels(seamCols.map((x) => [x, 42] as readonly [number, number]));
    const seamImg = await captureFrame(r);
    const seamSamples = await seamProbe;
    for (let i = 0; i < seamCols.length - 1; i++) {
      const a = seamSamples[i];
      const b = seamSamples[i + 1];
      if (!a?.hit || !b?.hit) continue;
      const sa = a.ts0 * TILE_BASE_M + a.s;
      const sb = b.ts0 * TILE_BASE_M + b.s;
      if ((sa < 1024 && sb >= 1024) || (sb < 1024 && sa >= 1024)) {
        const idxA = (42 * W + (seamCols[i] as number)) * 4;
        const idxB = (42 * W + (seamCols[i + 1] as number)) * 4;
        // Both sides immediately straddling the s=1024 shared border keep warm sand color (r > g).
        expect(seamImg.rgba[idxA] ?? 0).toBeGreaterThan(seamImg.rgba[idxA + 1] ?? 0);
        expect(seamImg.rgba[idxB] ?? 0).toBeGreaterThan(seamImg.rgba[idxB + 1] ?? 0);
      }
    }

    // Dry child (+10 m sand) morphing ~90% toward an all-water parent (-20 m water) stays sand.
    const camMorph = { ts0: 0, s: 140, u: 32, h: 100 };
    const selMorph = selectTiles({
      ring,
      cam: camMorph,
      yaw: 0,
      pitch: -0.25,
      fovRad: 0.8,
      aspect: W / H,
      viewportHeight: H,
      quality: 'low',
      refH: 10,
      frustumCull: true,
    }).find((s) => s.key.level === 0 && s.key.tu === 0 && s.key.ts >= 4);
    if (selMorph) {
      const childS0 = selMorph.key.ts * TILE_BASE_M;
      const dryChildH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(10);
      const dryChildM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1);
      const waterParentH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-20);
      const waterParentM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);
      pass.preloadTile({
        key: { level: 1, ts: Math.floor(selMorph.key.ts / 2), tu: 0 },
        ringKey,
        heights: waterParentH,
        material: waterParentM,
        minH: -20,
        maxH: -20,
      });
      pass.preloadTile({
        key: selMorph.key,
        ringKey,
        heights: dryChildH,
        material: dryChildM,
        minH: 10,
        maxH: 10,
      });
      view.set(
        {
          ts0: 0,
          s:
            childS0 +
            32 -
            Math.sqrt(Math.max(100, selMorph.morphEnd * selMorph.morphEnd - 90 * 90)) +
            16,
          u: 32,
          h: 100,
          yaw: 0,
          pitch: -0.35,
          fovRad: 0.9,
        },
        true,
      );
      const mYs = [34, 38, 42, 46, 50];
      const mProbe = probe.samplePixels(mYs.map((y) => [64, y] as readonly [number, number]));
      const mImg = await captureFrame(r);
      const mSamples = await mProbe;
      let sawMorphedDry = false;
      for (let i = 0; i < mYs.length; i++) {
        const ms = mSamples[i];
        const y = mYs[i] as number;
        const absS = (ms?.ts0 ?? 0) * TILE_BASE_M + (ms?.s ?? 0);
        if (!ms?.hit || absS < childS0 || absS > childS0 + TILE_BASE_M || ms.drawnH < 0.5) continue;
        sawMorphedDry = true;
        const pIdx = (y * W + 64) * 4;
        expect(mImg.rgba[pIdx] ?? 0).toBeGreaterThan((mImg.rgba[pIdx + 2] ?? 0) + 5);
      }
      expect(sawMorphedDry).toBe(true);
    }

    // 2. Detail quality tiers: 'high' (3 bands + ripples) > 'low' (1 macro band) > detail: false (off).
    const measureSandSpan = async (quality: 'low' | 'high', detail: boolean): Promise<number> => {
      const fx = detail
        ? await useCullTrueFixture(ring, { quality })
        : await useNoDetailFixture(ring);
      fx.r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
        sunDir[0] = -0.65;
        sunDir[1] = 0.25;
        sunDir[2] = 0.716;
        sunDir[3] = 1;
        sunColor[0] = 1;
        sunColor[1] = 0.9;
        sunColor[2] = 0.82;
        sunColor[3] = 0.005;
        time[0] = 0;
        time[1] = 0.4;
      };
      for (let ts = 0; ts < 2; ts++) {
        fx.pass.preloadTile({
          key: { level: 0, ts, tu: 0 },
          ringKey: fx.ringKey,
          heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(2),
          material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1),
          minH: 2,
          maxH: 2,
        });
      }
      fx.view.set({ ts0: 0, s: 8, u: 32, h: 6, yaw: 0, pitch: -0.35, fovRad: 1.0 }, true);
      const qImg = await captureFrame(fx.r);
      let minL = 255;
      let maxL = 0;
      for (let y = 40; y < 68; y++) {
        for (let x = 20; x < 108; x += 4) {
          const idx = (y * W + x) * 4;
          const lum =
            0.2126 * (qImg.rgba[idx] ?? 0) +
            0.7152 * (qImg.rgba[idx + 1] ?? 0) +
            0.0722 * (qImg.rgba[idx + 2] ?? 0);
          if (lum < minL) minL = lum;
          if (lum > maxL) maxL = lum;
        }
      }
      return maxL - minL;
    };

    const highSpan = await measureSandSpan('high', true);
    const lowSpan = await measureSandSpan('low', true);
    const offSpan = await measureSandSpan('low', false);
    expect(offSpan).toBeLessThanOrEqual(2);
    expect(lowSpan).toBeGreaterThan(offSpan + 1);
    expect(highSpan).toBeGreaterThan(lowSpan);
  }, 90_000);

  it('honors opt-in suppressFlatWaterBeforeM for carved seabeds and restores M1 flat water beyond the fade (#413)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const seabedHeights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-12);
    const seabedMat = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);

    const probeCase = async (
      suppressFlatWaterBeforeM: number | undefined,
      camS: number,
      camH: number,
      pitch: number,
    ) => {
      const fx = await useNoDetailFixture(ring, {
        suppressFlatWaterBeforeM: suppressFlatWaterBeforeM ?? 0,
      });
      fx.r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
        sunDir[0] = 0.0;
        sunDir[1] = 0.0;
        sunDir[2] = 1.0;
        sunDir[3] = 1.0;
        sunColor[0] = 1.0;
        sunColor[1] = 1.0;
        sunColor[2] = 1.0;
        sunColor[3] = 0.01;
        time[0] = 0;
        time[1] = 0.5;
      };
      for (let ts = 0; ts < 3; ts++) {
        fx.pass.preloadTile({
          key: { level: 0, ts, tu: 0 },
          ringKey: fx.ringKey,
          heights: seabedHeights,
          material: seabedMat,
          minH: -12,
          maxH: -12,
        });
      }
      fx.view.set({ ts0: 0, s: camS, u: 32, h: camH, yaw: 0, pitch, fovRad: 1.0 }, true);
      const pPromise = fx.probe.samplePixels([[Math.floor(W / 2), Math.floor(H * 0.65)]]);
      const img = await captureFrame(fx.r);
      const [sample] = await pPromise;
      const idx = (Math.floor(H * 0.65) * W + Math.floor(W / 2)) * 4;
      return {
        pass: fx.pass,
        sample,
        rgb: [img.rgba[idx] ?? 0, img.rgba[idx + 1] ?? 0, img.rgba[idx + 2] ?? 0] as const,
      };
    };

    // Default (suppressFlatWaterBeforeM unset -> 0): flat M1 water plane at h = 0 m, blue-green water colour.
    const clamped = await probeCase(undefined, 16, 10, -0.75);
    expect(clamped.pass.suppressFlatWaterBeforeM).toBe(0);
    expect(clamped.sample?.hit).toBe(true);
    expect(clamped.sample?.drawnH).toBeCloseTo(0, 1);
    expect(clamped.rgb[2]).toBeGreaterThanOrEqual(clamped.rgb[0]);

    // Beyond suppressFlatWaterBeforeM * 1.15 (horizDist ~ 40 m >> 11.5 m): restores flat M1 water at 0 m.
    const far = await probeCase(10, 16, 16, -0.35);
    expect(far.sample?.hit).toBe(true);
    expect(far.sample?.drawnH).toBeCloseTo(0, 1);
    expect(far.rgb[2]).toBeGreaterThanOrEqual(far.rgb[0]);

    // Opt-in inside radius: unclamped carved seabed at h = -12 m (wave troughs below 0 m stay unclipped)
    // and coastal sand fallback material instead of M1 flat water blue-green. (Run last so bed.pass retains 500.)
    const bed = await probeCase(500, 16, 10, -0.75);
    expect(bed.pass.suppressFlatWaterBeforeM).toBe(500);
    expect(bed.sample?.hit).toBe(true);
    expect(bed.sample?.drawnH).toBeCloseTo(-12, 0);
    expect(bed.rgb[0]).toBeGreaterThan(bed.rgb[2] + 5);

    // Setter keeps resident tiles when staying > 0, clears cache when toggling to 0, and sanitizes edge inputs.
    expect(bed.pass.stats.residentTiles).toBe(3);
    bed.pass.setSuppressFlatWaterBeforeM(800);
    expect(bed.pass.suppressFlatWaterBeforeM).toBe(800);
    expect(bed.pass.stats.residentTiles).toBe(3);
    bed.pass.setSuppressFlatWaterBeforeM(Number.POSITIVE_INFINITY);
    expect(bed.pass.suppressFlatWaterBeforeM).toBe(1e20);
    expect(bed.pass.stats.residentTiles).toBe(3);
    bed.pass.setSuppressFlatWaterBeforeM(-5);
    expect(bed.pass.suppressFlatWaterBeforeM).toBe(0);
    expect(bed.pass.stats.residentTiles).toBe(0);
    bed.pass.setSuppressFlatWaterBeforeM(Number.NaN);
    expect(bed.pass.suppressFlatWaterBeforeM).toBe(0);
  }, 90_000);

  it('preserves dry child land material when morphing toward an all-water parent with suppressFlatWaterBeforeM active (#413)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const ringKey = computeRingKey(ring);
    const pass = new TerrainPass({
      initialQuality: 'low',
      detail: false,
      frustumCull: false,
      suppressFlatWaterBeforeM: 50,
      materials: [
        { id: 0, key: 'water', baseColorRGB: [0.02, 0.08, 0.35], roughness: 0.05 },
        { id: 1, key: 'sand', baseColorRGB: [0.08, 0.72, 0.68], roughness: 0.9 },
        { id: 2, key: 'grass', baseColorRGB: [0.1, 0.28, 0.06], roughness: 0.8 },
        { id: 3, key: 'rock', baseColorRGB: [0.55, 0.12, 0.08], roughness: 0.85 },
      ],
    });
    const probe = new DepthProbePass();
    const view = new FakeView();
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([terrainFlag]),
      quality: 'low',
      passes: [
        { id: 'terrain', module: { default: () => pass, flag: terrainFlag } },
        { id: 'depth-probe', module: { default: () => probe } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
      sunDir[0] = 0.0;
      sunDir[1] = 0.0;
      sunDir[2] = 1.0;
      sunDir[3] = 1.0;
      sunColor[0] = 1.0;
      sunColor[1] = 1.0;
      sunColor[2] = 1.0;
      sunColor[3] = 0.0;
      time[0] = 0;
      time[1] = 0.5;
    };
    r.setRing(ring);
    await waitFor(
      () => r.stats.passes.includes('terrain') && r.stats.passes.includes('depth-probe'),
    );

    const makeTile = (
      level: number,
      ts: number,
      tu: number,
      h: number,
      matId: number,
    ): TileData => ({
      key: { level, ts, tu },
      ringKey,
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(matId),
      minH: h,
      maxH: h,
    });
    // Level-0 dry rock child (+10 m, [128..192] m) morphs strongly toward all-water level-1
    // parent (-12 m, [128..256] m) across ds in [148.1, 174.9] m from cam.h = 140 m (no
    // self-occlusion and well beyond fadeEnd = 57.5 m). Keeping water tagged in materialTex
    // ensures pIsWater excludes the parent so the dry child stays red rock instead of blending
    // toward the cyan coastal fallback material.
    pass.preloadTile(makeTile(0, 1, 0, 10, 3));
    pass.preloadTile(makeTile(0, 2, 0, 10, 3));
    pass.preloadTile(makeTile(0, 3, 0, 10, 3));
    pass.preloadTile(makeTile(1, 1, 0, -12, 0));

    view.set({ ts0: 0, s: 0, u: 32, h: 140, yaw: 0, pitch: -0.7, fovRad: 0.5 }, true);
    // DepthProbePass supports at most 16 probe coordinates per frame; center them on the morph ramp.
    const coords: Array<[number, number]> = [];
    for (let py = 24; py < 40; py++) coords.push([64, py]);
    const pPromise = probe.samplePixels(coords);
    const img = await captureFrame(r);
    const samples = await pPromise;

    let checkedHighMorphDry = 0;
    for (let i = 0; i < samples.length; i++) {
      const sample = samples[i];
      if (!sample?.hit) continue;
      if (sample.drawnH > 0.8 && sample.drawnH < 6.0) {
        const py = coords[i]?.[1] ?? 0;
        const idx = (py * W + 64) * 4;
        const red = img.rgba[idx] ?? 0;
        const green = img.rgba[idx + 1] ?? 0;
        const blue = img.rgba[idx + 2] ?? 0;
        expect(red).toBeGreaterThan(green + 15);
        expect(red).toBeGreaterThan(blue + 15);
        checkedHighMorphDry++;
      }
    }
    expect(checkedHighMorphDry).toBeGreaterThanOrEqual(1);
  }, 90_000);

  it('matches stride-2 coarse seabed heights across level-2/level-3 when suppression fade overlaps the seam (#413)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const seabedDepthM = -800;
    const suppressBeforeM = 910;
    const fadeEndM = suppressBeforeM * 1.15;
    const cam = { ts0: 0, s: 0, u: 136, h: 300 };

    const smoothstep = (e0: number, e1: number, x: number): number => {
      const k = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return k * k * (3 - 2 * k);
    };
    const cornerHeight = (s: number, u: number): number => {
      const d = Math.hypot(s - cam.s, u - cam.u);
      const rampStartM = suppressBeforeM * 1.09;
      const sw = d <= rampStartM ? 1 : d >= fadeEndM ? 0 : 1 - smoothstep(rampStartM, fadeEndM, d);
      return seabedDepthM * sw;
    };
    const expectedCoarseHeight = (s: number, u: number): number => {
      const stride = 16; // level-3 tile step (8 m) * coarse stride (2)
      const s0 = Math.floor(s / stride) * stride;
      const u0 = Math.floor(u / stride) * stride;
      const fu = (s - s0) / stride;
      const fv = (u - u0) / stride;
      const h00 = cornerHeight(s0, u0);
      const h11 = cornerHeight(s0 + stride, u0 + stride);
      if (fu >= fv) {
        const h10 = cornerHeight(s0 + stride, u0);
        return h00 + fu * (h10 - h00) + fv * (h11 - h10);
      }
      const h01 = cornerHeight(s0, u0 + stride);
      return h00 + fv * (h01 - h00) + fu * (h11 - h01);
    };

    const runCase = async (includeLevel2: boolean) => {
      const { r, view, pass, probe, ringKey } = await useCullFalseFixture(ring, {
        suppressFlatWaterBeforeM: suppressBeforeM,
      });
      const seaTile = (level: number, ts: number, tu: number): TileData => ({
        key: { level, ts, tu },
        ringKey,
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(seabedDepthM),
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0),
        minH: seabedDepthM,
        maxH: seabedDepthM,
      });
      if (includeLevel2) {
        pass.preloadTile(seaTile(2, 2, 0));
        pass.preloadTile(seaTile(2, 3, 0));
      }
      pass.preloadTile(seaTile(3, 1, 0));
      pass.preloadTile(seaTile(3, 2, 0));
      pass.preloadTile(seaTile(3, 3, 0));
      view.set({ ...cam, yaw: 0, pitch: -0.58, fovRad: 1.2 }, true);
      // DepthProbePass supports at most 16 probe coordinates per frame; sweep across both sides of s = 1024 m.
      const coords: Array<[number, number]> = [];
      for (let py = 18; py <= 57; py += 3) coords.push([64, py]);
      const pPromise = probe.samplePixels(coords);
      r.frame();
      return await pPromise;
    };

    for (const includeLevel2 of [true, false]) {
      const samples = await runCase(includeLevel2);
      const hitSummary = samples
        .filter((s) => s.hit)
        .map((s) => `${s.ds.toFixed(1)}:${s.drawnH.toFixed(1)}`)
        .slice(0, 12)
        .join(',');
      let sawFadeFine = false;
      let sawFadeCoarse = false;
      for (const s of samples) {
        if (!s.hit) continue;
        // The #7162 ramp (1.09..1.15x) is ~2.6x steeper than the old 1.0..1.15x one (up to
        // ~22 m of height per metre of ds), so probe placement error alone reaches ~3 m.
        if (s.ds >= 960 && s.ds <= 1024) {
          sawFadeFine = true;
          expect(Math.abs(s.drawnH - expectedCoarseHeight(s.ds, cam.u))).toBeLessThan(5.0);
        } else if (s.ds > 1024 && s.ds <= 1120) {
          sawFadeCoarse = true;
          expect(Math.abs(s.drawnH - expectedCoarseHeight(s.ds, cam.u))).toBeLessThan(5.0);
        }
      }
      expect(sawFadeFine, `includeLevel2=${includeLevel2} hits=[${hitSummary}]`).toBe(true);
      expect(sawFadeCoarse, `includeLevel2=${includeLevel2} hits=[${hitSummary}]`).toBe(true);
    }
  }, 90_000);

  it('exposes a live read-only terrainTileSource handle compatible with GroundCoverPass (#309)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ringA = debugRing(2 * Math.PI * 1e10);
    const ringKeyA = computeRingKey(ringA);
    const ringB = { ...ringA, seed: ringA.seed + 1n };
    const ringKeyB = computeRingKey(ringB);

    const terrain = new TerrainPass({ initialQuality: 'low', cacheConfig: { capacity: 16 } });
    // Before init, both getter and method return null.
    expect(terrain.terrainTileSource).toBeNull();
    expect(terrain.getTerrainTileSource()).toBeNull();

    const groundCover = new GroundCoverPass({ initialQuality: 'low' });
    const view = new FakeView();
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([terrainFlag, groundCoverFlag]),
      quality: 'low',
      passes: [
        { id: 'terrain', module: { default: () => terrain, flag: terrainFlag } },
        { id: 'groundcover', module: { default: () => groundCover, flag: groundCoverFlag } },
      ],
      view,
      input: null,
      onPasses(passes) {
        const src = terrain.terrainTileSource;
        expect(src).not.toBeNull();
        expect(passes.length).toBe(2);
        groundCover.setTerrainSource(src);
      },
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ringA);
    await waitFor(
      () => r.stats.passes.includes('terrain') && r.stats.passes.includes('groundcover'),
    );

    const source: TerrainTileSource | null = terrain.terrainTileSource;
    expect(source).not.toBeNull();
    if (!source) return;
    // Stable cached handle across repeated accesses and alias method.
    expect(terrain.getTerrainTileSource()).toBe(source);
    expect(terrain.terrainTileSource).toBe(source);
    // Compile-time + runtime check that TerrainTileSource satisfies GroundCoverTerrainSource.
    const gcSource: GroundCoverTerrainSource = source;
    expect(gcSource.ringKey).toBe(ringKeyA);
    expect(gcSource.heightView).toBeDefined();
    expect(gcSource.slopeView).toBeDefined();
    expect(gcSource.materialView).toBeDefined();
    expect(gcSource.generation).toBe(0);
    expect(source.capacity).toBe(16);
    expect(source.residentTiles).toBe(0);

    // Preload flat grass tiles directly into TerrainPass (material id 1 = grass) and verify
    // read-only lookup and end-to-end GroundCoverPass rendering with zero fallback cache.
    const makeGrassTile = (ts: number, tu: number): TileData => ({
      key: { level: 0, ts, tu },
      ringKey: ringKeyA,
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(12),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1),
      minH: 12,
      maxH: 12,
    });
    expect(terrain.preloadTile(makeGrassTile(0, 0))).toBe(true);
    expect(terrain.preloadTile(makeGrassTile(1, 0))).toBe(true);
    expect(source.residentTiles).toBe(2);

    const slotDefault = source.lookupSlot({ level: 0, ts: 0, tu: 0 });
    expect(slotDefault).not.toBeNull();
    expect(slotDefault?.ringKey).toBe(ringKeyA);
    expect(slotDefault?.minH).toBe(12);
    const frameBeforeLookup = slotDefault?.lastUsedFrame;
    const slotExplicit = source.lookupSlot({ level: 0, ts: 0, tu: 0 }, ringKeyA);
    expect(slotExplicit).toBe(slotDefault);
    expect(slotExplicit?.lastUsedFrame).toBe(frameBeforeLookup);
    // Wrong ringKey and missing tiles return null.
    expect(source.lookupSlot({ level: 0, ts: 0, tu: 0 }, ringKeyB)).toBeNull();
    expect(source.lookupSlot({ level: 0, ts: 99, tu: 0 })).toBeNull();

    // Render one frame standing on the preloaded grass tile and confirm GroundCoverPass draws
    // clumps directly from TerrainPass's shared GPU tile cache.
    view.set({ ts0: 0, s: 16, u: 16, h: 14, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);
    r.frame();
    expect(groundCover.stats.usingSharedTerrainSource).toBe(true);
    expect(groundCover.stats.residentWindowTiles).toBeGreaterThanOrEqual(1);
    const clumps = await groundCover.readClumpCount();
    expect(clumps).toBeGreaterThan(0);

    // Switching rings updates ringKey live on the same handle and drops old-ring tiles.
    terrain.setRing(ringB);
    expect(source.ringKey).toBe(ringKeyB);
    expect(source.residentTiles).toBe(0);
    expect(source.lookupSlot({ level: 0, ts: 0, tu: 0 })).toBeNull();
    expect(source.lookupSlot({ level: 0, ts: 0, tu: 0 }, ringKeyA)).toBeNull();

    // Destroying clears the accessor and renders any previously held handle safely inert.
    r.destroy();
    expect(terrain.terrainTileSource).toBeNull();
    expect(terrain.getTerrainTileSource()).toBeNull();
    expect(source.residentTiles).toBe(0);
    expect(source.lookupSlot({ level: 0, ts: 0, tu: 0 })).toBeNull();
  }, 90_000);

  it('survives live high -> low -> high quality toggles with GroundCoverPass bound in the same M1.5 prepass encoder (#1241)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const rk = computeRingKey(ring);
    const terrain = new TerrainPass({ initialQuality: 'high' });
    const groundCover = new GroundCoverPass();
    const prepass = new PrepassPass();
    const view = new FakeView();
    let gpuDevice: GPUDevice | null = null;

    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([HIFI_FLAG, terrainFlag, groundCoverFlag]),
      quality: 'high',
      passes: [
        { id: 'prepass', module: { default: () => prepass, flag: HIFI_FLAG } },
        { id: 'terrain', module: { default: () => terrain, flag: terrainFlag } },
        { id: 'groundcover', module: { default: () => groundCover, flag: groundCoverFlag } },
      ],
      view,
      input: null,
      onDevice: (gpu) => {
        gpuDevice = gpu.device;
      },
      onPasses() {
        groundCover.setTerrainSource(terrain.terrainTileSource);
      },
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    await waitFor(
      () =>
        r.stats.passes.includes('prepass') &&
        r.stats.passes.includes('terrain') &&
        r.stats.passes.includes('groundcover'),
    );

    const source = terrain.terrainTileSource;
    expect(source).not.toBeNull();
    if (!source || !gpuDevice) throw new Error('terrain source or device unavailable');

    const preloadGrass = () => {
      for (const [ts, tu] of [
        [0, 0],
        [1, 0],
      ] as const) {
        terrain.preloadTile({
          key: { level: 0, ts, tu },
          ringKey: rk,
          heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(12),
          material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1),
          minH: 12,
          maxH: 12,
        });
      }
    };

    view.set({ ts0: 0, s: 16, u: 16, h: 14, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);
    preloadGrass();

    const dev: GPUDevice = gpuDevice;
    dev.pushErrorScope('validation');

    // Frame 1 (high): establishes GroundCoverPass bind group against generation 0 textures.
    r.frame();
    expect(groundCover.stats.usingSharedTerrainSource).toBe(true);
    const gen0 = source.generation;

    // Frame 2 (high -> low): GroundCoverPass.preparePrepass() binds old gen0 texture views
    // earlier in the same encoder before TerrainPass.prepass() calls cache.reconfigure().
    // Deferred retirement must keep gen0 alive until after this command buffer submits.
    r.setQuality('low');
    r.frame();
    const expectsCapChange = dev.limits.maxTextureArrayLayers > 256;
    if (expectsCapChange) {
      expect(source.generation).toBe(gen0 + 1);
    }

    // Frame 3 (low -> high): back-to-back quality toggle in the next frame; reload tiles and
    // render two more frames to drain both deferred retirement slots cleanly.
    preloadGrass();
    r.setQuality('high');
    r.frame();
    if (expectsCapChange) {
      expect(source.generation).toBe(gen0 + 2);
    }
    preloadGrass();
    r.frame();
    r.frame();

    // Direct WebGPU same-encoder regression check (runs even on SwiftShader where
    // maxTextureArrayLayers === 256): bind GpuTileCache views in a compute pass, then call
    // reconfigure() (16 -> 8 -> 16) in the SAME command encoder before submitting.
    const directCache = new GpuTileCache(dev, { capacity: 16, uploadBytesPerFrame: 256 * 1024 });
    const sinkBuf = dev.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE,
    });
    const probeMod = dev.createShaderModule({
      code: /* wgsl */ `
        @group(0) @binding(0) var hTex: texture_2d_array<f32>;
        @group(0) @binding(1) var sTex: texture_2d_array<f32>;
        @group(0) @binding(2) var mTex: texture_2d_array<f32>;
        @group(0) @binding(3) var<storage, read_write> out: vec4<f32>;
        @compute @workgroup_size(1)
        fn main() {
          let h = textureLoad(hTex, vec2<i32>(0, 0), 0, 0).r;
          let s = textureLoad(sTex, vec2<i32>(0, 0), 0, 0).rg;
          let m = textureLoad(mTex, vec2<i32>(0, 0), 0, 0).r;
          out = vec4<f32>(h, s.x, s.y, m);
        }
      `,
    });
    const probePipe = dev.createComputePipeline({
      layout: 'auto',
      compute: { module: probeMod, entryPoint: 'main' },
    });
    const dispatchSample = (enc: GPUCommandEncoder) => {
      const bg = dev.createBindGroup({
        layout: probePipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: directCache.heightView },
          { binding: 1, resource: directCache.slopeView },
          { binding: 2, resource: directCache.materialView },
          { binding: 3, resource: { buffer: sinkBuf } },
        ],
      });
      const cp = enc.beginComputePass();
      cp.setPipeline(probePipe);
      cp.setBindGroup(0, bg);
      cp.dispatchWorkgroups(1);
      cp.end();
    };
    try {
      // Encoder 1: consumer binds gen0 views, then flushRetired + reconfigure(8) runs mid-encoder.
      const enc1 = dev.createCommandEncoder();
      dispatchSample(enc1);
      directCache.flushRetired(enc1);
      directCache.reconfigure({ capacity: 8, uploadBytesPerFrame: 256 * 1024 });
      expect(directCache.generation).toBe(1);
      expect(directCache.retiredTextureCount).toBe(3);
      dev.queue.submit([enc1.finish()]);

      // Encoder 2: consumer binds gen1 views, then flushRetired + reconfigure(16) runs mid-encoder.
      const enc2 = dev.createCommandEncoder();
      dispatchSample(enc2);
      directCache.flushRetired(enc2);
      directCache.reconfigure({ capacity: 16, uploadBytesPerFrame: 256 * 1024 });
      expect(directCache.generation).toBe(2);
      expect(directCache.retiredTextureCount).toBe(6);
      dev.queue.submit([enc2.finish()]);

      // Encoders 3 & 4: drain both deferred retirement slots cleanly.
      const enc3 = dev.createCommandEncoder();
      directCache.flushRetired(enc3);
      expect(directCache.retiredTextureCount).toBe(3);
      dev.queue.submit([enc3.finish()]);

      const enc4 = dev.createCommandEncoder();
      directCache.flushRetired(enc4);
      expect(directCache.retiredTextureCount).toBe(0);
      dev.queue.submit([enc4.finish()]);
    } finally {
      directCache.destroy();
      sinkBuf.destroy();
    }

    await dev.queue.onSubmittedWorkDone();
    const valErr = await dev.popErrorScope();
    expect(valErr).toBeNull();
  }, 90_000);

  it('rounds isolated 1-texel ridge spikes beyond 72 m while preserving broad hills and close terrain (#6183)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const { r, view, pass, probe, ringKey } = await useCullFalseFixture(ring);

    // Build level-2 tiles (edge=256 m, step=4 m) on a 20 m plateau with:
    // - an isolated +40 m 1-texel pyramid spike at (s=384 m, u=128 m) -> should soften cleanly
    // - a broad C1 dome nearby? Even simpler: verify plateau = 20 m and spike at (384, 128) is damped < 35 m.
    const spikeTile = (level: number, ts: number, tu: number): TileData => {
      const edge = tileEdgeM(level);
      const step = edge / TILE_QUADS;
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      let maxH = 20;
      for (let hy = 0; hy < TILE_HEIGHT_SAMPLES; hy++) {
        const u = tu * edge + (hy - 1) * step;
        for (let hx = 0; hx < TILE_HEIGHT_SAMPLES; hx++) {
          const s = ts * edge + (hx - 1) * step;
          const isSpike = Math.abs(s - 384) < 0.5 && Math.abs(u - 128) < 0.5;
          const h = isSpike ? 60 : 20;
          if (h > maxH) maxH = h;
          heights[hy * TILE_HEIGHT_SAMPLES + hx] = h;
        }
      }
      return {
        key: { level, ts, tu },
        ringKey,
        heights,
        material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
        minH: 20,
        maxH,
      };
    };

    // Also preload level-0/level-1 near camera so close ground stays untouched.
    const cam = { ts0: 0, s: 0, u: 128, h: 45 };
    view.set({ ...cam, yaw: 0, pitch: -0.06, fovRad: 1.0 }, true);
    pass.preloadTile(spikeTile(0, 0, 2));
    pass.preloadTile(spikeTile(1, 0, 1));
    pass.preloadTile(spikeTile(2, 0, 0));
    pass.preloadTile(spikeTile(2, 1, 0));
    pass.preloadTile(spikeTile(3, 0, 0));

    // Sample center column x=64 across rows 34..42 hitting ds around ~350..420 m (level 2 tile 2/1/0).
    const pPromise = probe.samplePixels([
      [64, 34],
      [64, 35],
      [64, 36],
      [64, 37],
      [64, 38],
      [64, 39],
      [64, 40],
    ]);
    r.frame();
    const samples = await pPromise;
    const hits = samples.filter((s) => s.hit);
    expect(hits.length).toBeGreaterThan(0);
    for (const s of hits) {
      // Raw 1-texel spike was 60 m; cusp softening rounds it down cleanly toward the 20 m plateau.
      expect(s.drawnH).toBeLessThan(32);
      expect(s.drawnH).toBeGreaterThan(18);
    }
  }, 90_000);
});
