// Real WebGPU browser regression test for watertight, detailed rim-edge rendering (#5487):
// verifies zero shader validation errors across all rim-edge shaders and non-hollow lit outer
// wall & underside keel geometry when viewing the ring edge from outside/beside u = +widthM/2.
import type { GenJob, GenResult, RingSpec, TileData } from '@arcward/core';
import { JobPool, serveJobs } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { OVERVIEW_SKIRT_SHADER_WGSL } from '../horizon-skirt/pass.ts';
import { HULL_SHADER_WGSL } from '../hull/pass.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { TerrainPass, flag as terrainFlag } from './pass.ts';
import { computeRimSlabDepthM, RIM_EDGE_SHADER_WGSL } from './rim-edge.ts';
import { generateSyntheticTile } from './synthetic.ts';

const W = 160;
const H = 90;
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return (await navigator.gpu?.requestAdapter()) != null;
}

function makeSyntheticPool(ringRef: { current: RingSpec }) {
  const ch = new MessageChannel();
  const stop = serveJobs<GenJob, GenResult>(ch.port2, (job) => {
    if (job.kind !== 'genTile') throw new Error(`unexpected job ${job.kind}`);
    const data: TileData = generateSyntheticTile(ringRef.current, job.ringKey, job.key);
    return {
      result: { kind: 'tile', data },
      transfer: [data.heights.buffer, data.material.buffer],
    };
  });
  const pool = new JobPool<GenJob, GenResult>([ch.port1], { maxInFlightPerWorker: 2 });
  const close = () => {
    pool.close();
    stop();
  };
  cleanups.push(close);
  return { pool, close };
}

describe('rim-edge megastructure solidity (WebGPU)', () => {
  it('renders a solid, lit, non-hollow outer rim wall and 3D keel fascia with zero WGSL errors', async () => {
    if (!(await hasWebGpu())) return;

    const ring: RingSpec = { ...debugRing(), widthM: 120_000, rimWallHeightM: 20_000 };
    const halfW = ring.widthM * 0.5;
    const slabDepthM = computeRimSlabDepthM(ring.widthM);
    const ringRef = { current: ring };
    const { pool } = makeSyntheticPool(ringRef);

    const terrain = new TerrainPass({
      pool,
      initialQuality: 'high',
      detail: true,
      surfaces: false,
      cacheConfig: { capacity: 192, uploadBytesPerFrame: 8 * 1024 * 1024 },
    });
    const prepass = new PrepassPass();
    const view = new FakeView();
    // Position just outside +W/2 looking slightly inward & along +s across the rim wall & 3D fascia.
    view.set({ ts0: 0, s: 0, u: halfW + 260, h: 120, yaw: -0.45, pitch: -0.08 }, true);

    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([terrainFlag]),
      quality: 'high',
      passes: [
        { id: 'prepass', module: { default: () => prepass } },
        { id: 'terrain', module: { default: () => terrain, flag: terrainFlag } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    const waitReadyEnd = Date.now() + 15_000;
    while (!r.stats.passes.includes('terrain') && Date.now() < waitReadyEnd) {
      await new Promise((res) => setTimeout(res, 15));
    }
    expect(r.stats.passes).toContain('terrain');

    const device = r.device;
    expect(device).not.toBeNull();
    if (!device) return;

    // Compile all modified rim-edge WGSL modules on the live WebGPU device with zero errors.
    for (const [label, code] of [
      ['rim-edge', RIM_EDGE_SHADER_WGSL],
      ['horizon-skirt', OVERVIEW_SKIRT_SHADER_WGSL],
      ['hull', HULL_SHADER_WGSL],
    ] as const) {
      const mod = device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errors = info.messages.filter((m) => m.type === 'error');
      expect(errors, `${label} WGSL errors: ${errors.map((e) => e.message).join('; ')}`).toEqual(
        [],
      );
    }

    // Stream rim tiles and render settled frame.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      r.frame();
      await device.queue.onSubmittedWorkDone();
      const st = terrain.stats;
      if (st.drawnTiles >= 4 && st.stream.inFlight === 0 && st.stream.readyQueue === 0) break;
      await new Promise((res) => setTimeout(res, 25));
    }
    expect(terrain.stats.drawnTiles).toBeGreaterThan(0);

    const frameWall = await captureFrame(r);
    let litRimPixels = 0;
    let lumaSum = 0;
    let lumaSqSum = 0;
    for (let i = 0; i < frameWall.rgba.length; i += 4) {
      const rr = frameWall.rgba[i] ?? 0;
      const gg = frameWall.rgba[i + 1] ?? 0;
      const bb = frameWall.rgba[i + 2] ?? 0;
      expect(Number.isFinite(rr) && Number.isFinite(gg) && Number.isFinite(bb)).toBe(true);
      const luma = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      if (luma > 3) {
        litRimPixels++;
        lumaSum += luma;
        lumaSqSum += luma * luma;
      }
    }
    // Wall & 3D fascia must occupy a substantial solid portion of the frame with tonal detail variance.
    expect(litRimPixels).toBeGreaterThan(W * H * 0.25);
    const mean = lumaSum / Math.max(litRimPixels, 1);
    const std = Math.sqrt(Math.max(0, lumaSqSum / Math.max(litRimPixels, 1) - mean * mean));
    expect(std).toBeGreaterThan(4);

    // Move underneath the foundation keel looking upward to verify solid bottom closure (zero hollow gap).
    view.set(
      { ts0: 0, s: 0, u: halfW + 180, h: -slabDepthM - 160, yaw: -0.65, pitch: 0.42 },
      true,
    );
    r.frame();
    await device.queue.onSubmittedWorkDone();
    const frameUnder = await captureFrame(r);
    let solidUnderPixels = 0;
    for (let i = 0; i < frameUnder.rgba.length; i += 4) {
      const luma =
        0.2126 * (frameUnder.rgba[i] ?? 0) +
        0.7152 * (frameUnder.rgba[i + 1] ?? 0) +
        0.0722 * (frameUnder.rgba[i + 2] ?? 0);
      if (luma > 2) solidUnderPixels++;
    }
    expect(solidUnderPixels).toBeGreaterThan(W * H * 0.15);
  }, 60_000);
});
