import {
  type GenJob,
  type GenResult,
  type RingSpec,
  TILE_BASE_M,
  type TileData,
} from '@arcward/core';
import { JobPool, serveJobs } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';
import { TerrainPass, flag as terrainFlag } from './pass.ts';
import { generateSyntheticTile } from './synthetic.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

function makeSyntheticPool(ringRef: { current: RingSpec }) {
  const ports: MessagePort[] = [];
  const allPorts: MessagePort[] = [];
  const stops: (() => void)[] = [];
  for (let i = 0; i < 2; i++) {
    const ch = new MessageChannel();
    ports.push(ch.port1);
    allPorts.push(ch.port1, ch.port2);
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
  const pool = new JobPool<GenJob, GenResult>(ports, { maxInFlightPerWorker: 2 });
  cleanups.push(() => {
    pool.close();
    for (const stop of stops) stop();
    for (const p of allPorts) p.close();
  });
  return pool;
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for pass');
    await new Promise((res) => setTimeout(res, 10));
  }
}

async function settleTerrain(r: Renderer, pass: TerrainPass, maxMs = 45_000): Promise<void> {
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
    await new Promise((res) => setTimeout(res, 10));
  }
  const st = pass.stats;
  throw new Error(
    `terrain did not settle: sel=${st.selectedTiles} miss=${st.stream.missingDraws} inFlight=${st.stream.inFlight}`,
  );
}

describe('terrain priority queue & look-ahead browser integration (#212)', () => {
  it('ignores <= 50 m/s drift and teleports, then prefetches 1,000 m/s flight across s = 0 wrap without holes', async ({
    skip,
  }) => {
    if (!(await hasWebGpu())) skip();

    const ring = debugRing();
    const ringRef = { current: ring };
    const pool = makeSyntheticPool(ringRef);
    const pass = new TerrainPass({ pool, initialQuality: 'low' });
    const view = new FakeView();
    const entry: PassEntry = {
      id: 'terrain',
      module: { default: () => pass, flag: terrainFlag },
    };
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([terrainFlag]),
      quality: 'low',
      passes: [entry],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());

    const nTiles0 = Math.round(ring.circumferenceM / TILE_BASE_M);
    let ts0 = nTiles0 - 4;
    let s = 16;
    let timeS = 1;
    view.set({ ts0, s, u: 0, h: 200, yaw: 0, pitch: -0.35, timeS }, true);
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('terrain'));
    await settleTerrain(r, pass);

    // 1. Slow 20 m/s motion (<= 50 m/s) triggers zero look-ahead prefetch.
    for (let i = 0; i < 4; i++) {
      s += 20 * 0.05;
      timeS += 0.05;
      view.set({ ts0, s, u: 0, h: 200, yaw: 0, pitch: -0.35, timeS }, false);
      r.frame();
    }
    expect(pass.stats.stream.prefetchRequested).toBe(0);

    // 2. Single-frame teleport (> 50 km) resets velocity without triggering prefetch.
    ts0 = (ts0 + 1000) % nTiles0;
    timeS += 0.05;
    view.set({ ts0, s, u: 0, h: 200, yaw: 0, pitch: -0.35, timeS }, true);
    r.frame();
    expect(pass.stats.stream.prefetchRequested).toBe(0);
    await settleTerrain(r, pass);

    // 3. Continuous 1,000 m/s flight across the s = 0 seam + yaw whips:
    //    must trigger look-ahead prefetch, cancel stale offscreen jobs, and show 0 holes.
    ts0 = nTiles0 - 2;
    s = 16;
    timeS += 1;
    view.set({ ts0, s, u: 0, h: 200, yaw: 0, pitch: -0.35, timeS }, true);
    await settleTerrain(r, pass);

    const cancelledBefore = pass.stats.stream.cancelled;
    const stepM = 50; // 1,000 m/s at dt = 0.05 s
    // Warm the initial 1,000 m/s surround roots over the first few frames before snapping yaw.
    let maxMissingAfterWarmup = 0;
    for (let i = 0; i < 65; i++) {
      s += stepM;
      while (s >= TILE_BASE_M) {
        s -= TILE_BASE_M;
        ts0 = (ts0 + 1) % nTiles0;
      }
      timeS += 0.05;
      const yaw = i >= 20 && i < 30 ? 1.57 : i >= 30 && i < 40 ? -1.57 : 0;
      view.set({ ts0, s, u: 0, h: 200, yaw, pitch: -0.35, timeS }, false);
      r.frame();
      if (i >= 15) {
        maxMissingAfterWarmup = Math.max(maxMissingAfterWarmup, pass.stats.stream.missingDraws);
      }
      await new Promise((res) => setTimeout(res, 12));
    }

    expect(maxMissingAfterWarmup).toBe(0);
    expect(pass.stats.stream.prefetchRequested).toBeGreaterThan(0);
    expect(pass.stats.stream.cancelled).toBeGreaterThan(cancelledBefore);
    expect(pass.stats.stream.requestToVisibleP95Ms).toBeGreaterThanOrEqual(0);
  });
});
