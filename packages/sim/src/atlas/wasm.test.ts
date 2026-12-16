import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Feature, type FeatureKind, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { MAX_ARRIVAL_ALTITUDE_M, SIM_ATLAS_FLAG } from './atlas.ts';
import { SURVEY_SNAP_RAD, snapFeatureOnRay } from './snap.ts';
import { getWorldAtlas, setWorldFeatureSource, stepAtlas } from './state.ts';
import { SIM_ATLAS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  ATLAS_KERNEL_MAX_BATCH,
  ATLAS_KERNEL_WASM_BYTE_LENGTH,
  ATLAS_WASM_IDLE_MS,
  createAtlasFeatureBuffer,
  decodeBase64Pure,
  disposeAtlasWasmInstance,
  getAtlasWasmMemoryBytes,
  hypot2,
  hypot3,
  isAtlasWasmActive,
  isAtlasWasmAvailable,
  resetAtlasWasmRuntimeForTest,
  scanCachedAtlasArrivals,
  setAtlasWasmEnabled,
  snapFeaturesOnRayBatch,
} from './wasm/runtime.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS: readonly FeatureKind[] = [
  'peak',
  'ridge',
  'canyon',
  'basin',
  'vista',
  'shore',
  'waterfall',
];

function makeFeature(
  id: number,
  ts0: number,
  s: number,
  u: number,
  h: number,
  sizeM: number,
  score: number,
): Feature {
  return {
    id,
    kind: KINDS[id % KINDS.length] as FeatureKind,
    pos: { ts0, s, u, h },
    score,
    sizeM,
    nameSeed: (id * 7919) >>> 0,
  };
}

describe('sim/atlas WAT/WASM kernel', () => {
  afterEach(() => {
    viRestoreGlobals();
    resetAtlasWasmRuntimeForTest();
  });

  const savedWebAssembly = globalThis.WebAssembly;
  function viRestoreGlobals(): void {
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: savedWebAssembly,
      configurable: true,
      writable: true,
    });
  }

  it('compiles synchronously under <= 4,096 B with zero host imports and static 1-page memory', () => {
    const wasmDir = join(dirname(fileURLToPath(import.meta.url)), 'wasm');
    const diskBytes = new Uint8Array(readFileSync(join(wasmDir, 'atlas-kernel.wasm')));
    const b64Bytes = decodeBase64Pure(SIM_ATLAS_KERNEL_WASM_B64);

    expect(diskBytes.byteLength).toBeGreaterThan(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(ATLAS_KERNEL_WASM_BYTE_LENGTH).toBe(diskBytes.byteLength);
    expect(b64Bytes).toEqual(diskBytes);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toEqual(expect.arrayContaining(['memory', 'scan_arrivals', 'snap_ray']));

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.memory as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(65_536);

    // Ensure the WAT source defines no executable memory.grow instructions.
    const watCode = readFileSync(join(wasmDir, 'atlas-kernel.wat'), 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith(';;'))
      .join('\n');
    expect(watCode).not.toContain('memory.grow');

    resetAtlasWasmRuntimeForTest();
    expect(isAtlasWasmAvailable()).toBe(true);
    expect(isAtlasWasmActive()).toBe(true);
    setAtlasWasmEnabled(false);
    expect(isAtlasWasmActive()).toBe(false);
    expect(isAtlasWasmAvailable()).toBe(true);
  });

  it('degrades transparently to pure-TS when WebAssembly is missing or compilation throws', () => {
    const { spec } = ringSpecFromName('atlas-wasm-fallback', { ringClass: 'small' });
    const origin = { ts0: 10, s: 120, u: 50, h: 100 };
    const candidates: Feature[] = [];
    for (let i = 0; i < 40; i++) {
      candidates.push(makeFeature(i + 1, 10, 120 + 80 + i * 2, 50, 100, 120, (i % 5) * 0.2));
    }

    setAtlasWasmEnabled(false);
    const tsWinner = snapFeatureOnRay(spec, origin, [1, 0, 0], candidates, 500);
    expect(tsWinner).not.toBeNull();

    // Missing WebAssembly global.
    resetAtlasWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(isAtlasWasmAvailable()).toBe(false);
    expect(isAtlasWasmActive()).toBe(false);
    const missingWinner = snapFeatureOnRay(spec, origin, [1, 0, 0], candidates, 500);
    expect(missingWinner?.id).toBe(tsWinner?.id);

    // Throwing WebAssembly.Module constructor.
    resetAtlasWasmRuntimeForTest();
    Object.defineProperty(globalThis, 'WebAssembly', {
      value: {
        Module: () => {
          throw new Error('blocked by CSP');
        },
        Instance: savedWebAssembly.Instance,
        Memory: savedWebAssembly.Memory,
      },
      configurable: true,
      writable: true,
    });
    expect(isAtlasWasmAvailable()).toBe(false);
    const blockedWinner = snapFeatureOnRay(spec, origin, [1, 0, 0], candidates, 500);
    expect(blockedWinner?.id).toBe(tsWinner?.id);
  });

  it('matches pure-TS at 0-ULP Object.is parity on hypot, seam-wrapped arrivals (>512), and ray snapping', () => {
    const finiteEdges = [0, -0, 1, -1, 1e-308, 1e308, 3.5, -91.25];
    for (const a of finiteEdges) {
      for (const b of finiteEdges) {
        expect(Object.is(hypot2(a, b), Math.hypot(a, b))).toBe(true);
      }
      expect(Object.is(hypot2(a, Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY)).toBe(true);
      expect(Object.is(hypot2(Number.NEGATIVE_INFINITY, a), Number.POSITIVE_INFINITY)).toBe(true);
      expect(Number.isNaN(hypot2(a, Number.NaN))).toBe(true);
    }
    expect(Object.is(hypot3(3, 4, 12), 13)).toBe(true);
    expect(Object.is(hypot3(0, -0, 0), 0)).toBe(true);
    expect(Object.is(hypot3(1e308, 1e308, 1e308), Math.hypot(1e308, 1e308, 1e308))).toBe(true);
    expect(Object.is(hypot3(1e308, 1e308, 1.5e308), Number.POSITIVE_INFINITY)).toBe(true);
    expect(Number.isNaN(hypot3(1, Number.NaN, 2))).toBe(true);

    const { spec } = ringSpecFromName('atlas-wasm-parity', { ringClass: 'small' });
    const C = spec.circumferenceM;
    const totalTiles = Math.round(C / TILE_BASE_M);
    const rand = mulberry32(0xa71a501);

    // 700 > ATLAS_KERNEL_MAX_BATCH (512) to exercise multi-chunk loops & remainder.
    const count = ATLAS_KERNEL_MAX_BATCH + 188;
    const buf = createAtlasFeatureBuffer(count);
    buf.count = count;
    buf.version = 1;

    const score = new Float64Array(count);
    const id = new Float64Array(count);
    const candidates: Feature[] = [];

    for (let i = 0; i < count; i++) {
      // Cluster near seam boundary (ts0 near 0 and near totalTiles - 1), plus NaNs and 0-size.
      const atSeam = i % 3 === 0;
      const ts0 = atSeam ? (i % 2 === 0 ? 0 : totalTiles - 1) : Math.floor(rand() * 4);
      const s = atSeam
        ? i % 2 === 0
          ? rand() * 350
          : TILE_BASE_M - rand() * 350
        : rand() * TILE_BASE_M;
      const u = (rand() - 0.5) * 400;
      const h =
        i === 17
          ? Number.NaN
          : i % 11 === 0
            ? 200 + (rand() - 0.5) * 120
            : 100 + (rand() - 0.5) * 50;
      const sizeM = i === 19 ? 0 : i === 23 ? -10 : 12 + rand() * 160;
      const sc = i === 29 ? Number.NaN : Math.floor(rand() * 10) / 10;

      buf.ts0[i] = ts0;
      buf.s[i] = s;
      buf.u[i] = u;
      buf.h[i] = h;
      buf.sizeM[i] = sizeM;
      score[i] = sc;
      id[i] = i + 1;

      candidates.push(makeFeature(i + 1, ts0, s, u, h, sizeM, sc));
    }

    // Exact score/cosAngle/dist/id tie-breaker pair right inside the cone.
    const tieA = makeFeature(4001, 0, 260, 0, 100, 50, 0.99);
    const tieB = makeFeature(4000, 0, 260, 0, 100, 50, 0.99);
    candidates[100] = tieA;
    candidates[200] = tieB;
    buf.ts0[100] = tieA.pos.ts0;
    buf.s[100] = tieA.pos.s;
    buf.u[100] = tieA.pos.u;
    buf.h[100] = tieA.pos.h;
    buf.sizeM[100] = tieA.sizeM;
    score[100] = tieA.score;
    id[100] = tieA.id;
    buf.ts0[200] = tieB.pos.ts0;
    buf.s[200] = tieB.pos.s;
    buf.u[200] = tieB.pos.u;
    buf.h[200] = tieB.pos.h;
    buf.sizeM[200] = tieB.sizeM;
    score[200] = tieB.score;
    id[200] = tieB.id;

    // Deterministic chunk-2 (>512) & seam-wrapping arrival hits across all test origins.
    const seamHit = makeFeature(4002, totalTiles - 1, TILE_BASE_M - 10, -10, 108, 45, 0.85);
    const chunk2Hit = makeFeature(4003, 1, 40, 40, 125, 30, 0.88);
    const homeHit = makeFeature(4004, 0, 25, 0, 100, 30, 0.87);
    const planted = [
      [550, seamHit],
      [600, chunk2Hit],
      [650, homeHit],
    ] as const;
    for (const [slot, feat] of planted) {
      candidates[slot] = feat;
      buf.ts0[slot] = feat.pos.ts0;
      buf.s[slot] = feat.pos.s;
      buf.u[slot] = feat.pos.u;
      buf.h[slot] = feat.pos.h;
      buf.sizeM[slot] = feat.sizeM;
      score[slot] = feat.score;
      id[slot] = feat.id;
    }

    // 1. Arrival scan parity across seam origins, vertical altitudes, and chunk-2 hits.
    const scanCases = [
      { ts0: 0, s: 25, u: 0, footH: 100 },
      { ts0: 0, s: 10, u: -12, footH: 108 }, // across seam to totalTiles - 1
      { ts0: 1, s: 45, u: 42, footH: 130 },
    ];
    for (const sc of scanCases) {
      setAtlasWasmEnabled(true);
      const wasmRes = scanCachedAtlasArrivals(
        buf,
        sc.ts0,
        sc.s,
        sc.u,
        sc.footH,
        C,
        MAX_ARRIVAL_ALTITUDE_M,
      );
      const wasmIndices = Array.from(wasmRes.indices.subarray(0, wasmRes.count));

      setAtlasWasmEnabled(false);
      const tsRes = scanCachedAtlasArrivals(
        buf,
        sc.ts0,
        sc.s,
        sc.u,
        sc.footH,
        C,
        MAX_ARRIVAL_ALTITUDE_M,
      );
      const tsIndices = Array.from(tsRes.indices.subarray(0, tsRes.count));
      expect(wasmIndices).toEqual(tsIndices);
      expect(wasmRes.count).toBeGreaterThan(0);
    }

    // 2. Ray-cone snap parity (> 512 batch & high-level object snap above and below cutoff 24).
    const cosLimit = Math.cos(SURVEY_SNAP_RAD);
    const snapCases = [
      { ts0: 0, s: 10, u: 0, h: 100, dx: 1, dy: 0, dz: 0, hasHit: true, hitDist: 1_000 },
      {
        ts0: totalTiles - 1,
        s: TILE_BASE_M - 20,
        u: 0,
        h: 100,
        dx: 1,
        dy: 0,
        dz: 0,
        hasHit: false,
        hitDist: 0,
      },
    ];
    for (const sc of snapCases) {
      setAtlasWasmEnabled(true);
      const wasmSlot = snapFeaturesOnRayBatch(
        buf.ts0,
        buf.s,
        buf.u,
        buf.h,
        buf.sizeM,
        score,
        id,
        count,
        sc.ts0,
        sc.s,
        sc.u,
        sc.h,
        sc.dx,
        sc.dy,
        sc.dz,
        C,
        sc.hasHit,
        sc.hitDist,
        cosLimit,
      );
      const wasmObj = snapFeatureOnRay(
        spec,
        { ts0: sc.ts0, s: sc.s, u: sc.u, h: sc.h },
        [sc.dx, sc.dy, sc.dz],
        candidates,
        sc.hasHit ? sc.hitDist : undefined,
      );

      setAtlasWasmEnabled(false);
      const tsSlot = snapFeaturesOnRayBatch(
        buf.ts0,
        buf.s,
        buf.u,
        buf.h,
        buf.sizeM,
        score,
        id,
        count,
        sc.ts0,
        sc.s,
        sc.u,
        sc.h,
        sc.dx,
        sc.dy,
        sc.dz,
        C,
        sc.hasHit,
        sc.hitDist,
        cosLimit,
      );
      const tsObj = snapFeatureOnRay(
        spec,
        { ts0: sc.ts0, s: sc.s, u: sc.u, h: sc.h },
        [sc.dx, sc.dy, sc.dz],
        candidates,
        sc.hasHit ? sc.hitDist : undefined,
      );

      expect(wasmSlot).toBe(tsSlot);
      expect(wasmObj?.id).toBe(tsObj?.id);
    }

    // Small object slice (< 24 candidates) parity check too.
    const smallSlice = candidates.slice(0, 12);
    setAtlasWasmEnabled(true);
    const smallWasm = snapFeatureOnRay(
      spec,
      { ts0: 0, s: 10, u: 0, h: 100 },
      [1, 0, 0],
      smallSlice,
    );
    setAtlasWasmEnabled(false);
    const smallTs = snapFeatureOnRay(spec, { ts0: 0, s: 10, u: 0, h: 100 }, [1, 0, 0], smallSlice);
    expect(smallWasm?.id).toBe(smallTs?.id);
  });

  it('isolates cached WASM feature buffers across interleaved worlds and mid-stream toggles', () => {
    const { spec } = ringSpecFromName('atlas-wasm-multiworld', { ringClass: 'small' });
    const worldA = createWorld([SIM_ATLAS_FLAG]);
    const worldB = createWorld([SIM_ATLAS_FLAG]);
    setRing(worldA, spec, { ts0: 0, s: 100, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
    setRing(worldB, spec, { ts0: 0, s: 100, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);

    const featA = makeFeature(101, 0, 102, 0, 10, 40, 0.9);
    const featB = makeFeature(202, 0, 102, 0, 10, 40, 0.9);
    setWorldFeatureSource(worldA, { featuresNear: () => [featA] });
    setWorldFeatureSource(worldB, { featuresNear: () => [featB] });

    stepAtlas(worldA);
    expect(
      getWorldAtlas(worldA)
        ?.snapshot()
        .entries.map((d) => d.ref.id),
    ).toEqual([101]);

    // Step worldB immediately after worldA: cache owner must invalidate & load featB, not featA.
    stepAtlas(worldB);
    expect(
      getWorldAtlas(worldB)
        ?.snapshot()
        .entries.map((d) => d.ref.id),
    ).toEqual([202]);

    // Mid-stream toggle to pure-TS and back to WASM remains consistent.
    setAtlasWasmEnabled(false);
    const featA2 = makeFeature(102, 0, 104, 0, 10, 40, 0.95);
    setWorldFeatureSource(worldA, { featuresNear: () => [featA, featA2] });
    worldA.view.pos = { ts0: 1, s: 40, u: 0, h: 10 + EYE_HEIGHT_M };
    stepAtlas(worldA);
    setAtlasWasmEnabled(true);
    worldA.view.pos = { ts0: 0, s: 103, u: 0, h: 10 + EYE_HEIGHT_M };
    stepAtlas(worldA);
    expect(
      getWorldAtlas(worldA)
        ?.snapshot()
        .entries.map((d) => d.ref.id),
    ).toContain(102);
  });

  it('accelerates cached 60 Hz arrival scan and 512-candidate ray snap within Rule-9 10x ceilings', async () => {
    const { spec } = ringSpecFromName('atlas-wasm-bench', { ringClass: 'small' });
    const C = spec.circumferenceM;
    const count = 512;
    const rand = mulberry32(0xb34c401);

    const buf = createAtlasFeatureBuffer(count);
    buf.count = count;
    buf.version = 1;
    const score = new Float64Array(count);
    const id = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      buf.ts0[i] = i & 1;
      buf.s[i] = 200 + rand() * 800;
      buf.u[i] = (rand() - 0.5) * 400;
      buf.h[i] = 50 + (rand() - 0.5) * 80;
      buf.sizeM[i] = 15 + rand() * 60;
      score[i] = rand();
      id[i] = i + 1;
    }

    // 1. Cached arrival scan (warm steady-state 60 Hz player tick over 512 buffered features)
    const arrivalIters = 2_000;
    let arrivalSink = 0;
    setAtlasWasmEnabled(true);
    scanCachedAtlasArrivals(buf, 0, 50, 0, 50, C, MAX_ARRIVAL_ALTITUDE_M);
    const mArrWasm = await measureBudget(
      () => {
        for (let k = 0; k < arrivalIters; k++) {
          const res = scanCachedAtlasArrivals(
            buf,
            0,
            50 + (k & 7),
            0,
            50,
            C,
            MAX_ARRIVAL_ALTITUDE_M,
          );
          arrivalSink += res.count;
        }
      },
      { warmups: 2, rounds: 8 },
    );

    setAtlasWasmEnabled(false);
    const mArrTs = await measureBudget(
      () => {
        for (let k = 0; k < arrivalIters; k++) {
          const res = scanCachedAtlasArrivals(
            buf,
            0,
            50 + (k & 7),
            0,
            50,
            C,
            MAX_ARRIVAL_ALTITUDE_M,
          );
          arrivalSink += res.count;
        }
      },
      { warmups: 2, rounds: 8 },
    );
    expect(arrivalSink).toBeGreaterThanOrEqual(0);

    const arrUsWasm = (mArrWasm.normalisedMs * 1000) / arrivalIters;
    const arrUsTs = (mArrTs.normalisedMs * 1000) / arrivalIters;
    console.info(
      `[sim/atlas-wasm] 512-feature cached arrival scan: WASM=${arrUsWasm.toFixed(3)} us vs TS=${arrUsTs.toFixed(3)} us (${(arrUsTs / arrUsWasm).toFixed(2)}x)`,
    );
    // Real cached 512-feature arrival scan budget: < 12 us; 10x CI cap 120 us (AGENTS.md Rule 9)
    expect(arrUsWasm).toBeLessThan(120);

    // 2. 60 Hz stepAtlas tick with 512 nearby features on World
    const world = createWorld([SIM_ATLAS_FLAG]);
    setRing(world, spec, { ts0: 0, s: 50, u: 0, h: 150 + EYE_HEIGHT_M }, [0, 0]);
    const denseFeatures: Feature[] = [];
    for (let i = 0; i < count; i++) {
      denseFeatures.push(
        makeFeature(
          i + 1,
          buf.ts0[i] as number,
          buf.s[i] as number,
          buf.u[i] as number,
          buf.h[i] as number,
          buf.sizeM[i] as number,
          score[i] as number,
        ),
      );
    }
    setWorldFeatureSource(world, { featuresNear: () => denseFeatures });
    setAtlasWasmEnabled(true);
    stepAtlas(world);

    const stepIters = 2_000;
    const mStepWasm = await measureBudget(
      () => {
        for (let k = 0; k < stepIters; k++) {
          world.view.pos.s = 50 + (k & 7);
          stepAtlas(world);
        }
      },
      { warmups: 2, rounds: 8 },
    );
    setAtlasWasmEnabled(false);
    const mStepTs = await measureBudget(
      () => {
        for (let k = 0; k < stepIters; k++) {
          world.view.pos.s = 50 + (k & 7);
          stepAtlas(world);
        }
      },
      { warmups: 2, rounds: 8 },
    );
    const stepUsWasm = (mStepWasm.normalisedMs * 1000) / stepIters;
    const stepUsTs = (mStepTs.normalisedMs * 1000) / stepIters;
    console.info(
      `[sim/atlas-wasm] 60Hz stepAtlas (512 cached features): WASM=${stepUsWasm.toFixed(3)} us vs TS=${stepUsTs.toFixed(3)} us (${(stepUsTs / stepUsWasm).toFixed(2)}x)`,
    );
    // Real stepAtlas cached tick budget: < 15 us; 10x CI cap 150 us (AGENTS.md Rule 9)
    expect(stepUsWasm).toBeLessThan(150);

    // 3. 512-candidate batched ray-cone snap
    const snapIters = 1_000;
    const cosLimit = Math.cos(SURVEY_SNAP_RAD);
    let snapSink = 0;
    setAtlasWasmEnabled(true);
    const mSnapWasm = await measureBudget(
      () => {
        for (let k = 0; k < snapIters; k++) {
          snapSink += snapFeaturesOnRayBatch(
            buf.ts0,
            buf.s,
            buf.u,
            buf.h,
            buf.sizeM,
            score,
            id,
            count,
            0,
            50,
            0,
            50,
            1,
            0,
            0,
            C,
            true,
            1_200,
            cosLimit,
          );
        }
      },
      { warmups: 2, rounds: 8 },
    );
    setAtlasWasmEnabled(false);
    const mSnapTs = await measureBudget(
      () => {
        for (let k = 0; k < snapIters; k++) {
          snapSink += snapFeaturesOnRayBatch(
            buf.ts0,
            buf.s,
            buf.u,
            buf.h,
            buf.sizeM,
            score,
            id,
            count,
            0,
            50,
            0,
            50,
            1,
            0,
            0,
            C,
            true,
            1_200,
            cosLimit,
          );
        }
      },
      { warmups: 2, rounds: 8 },
    );
    expect(Number.isFinite(snapSink)).toBe(true);

    const snapUsWasm = (mSnapWasm.normalisedMs * 1000) / snapIters;
    const snapUsTs = (mSnapTs.normalisedMs * 1000) / snapIters;
    console.info(
      `[sim/atlas-wasm] 512-candidate snapFeaturesOnRayBatch: WASM=${snapUsWasm.toFixed(3)} us vs TS=${snapUsTs.toFixed(3)} us (${(snapUsTs / snapUsWasm).toFixed(2)}x)`,
    );
    // Real 512-candidate ray-snap budget: < 15 us; 10x CI cap 150 us (AGENTS.md Rule 9)
    expect(snapUsWasm).toBeLessThan(150);
  });

  it('disposes live WASM memory after 1000 ms idle, retains compiled Module, and resyncs buffer on re-entry', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetAtlasWasmRuntimeForTest();
      expect(getAtlasWasmMemoryBytes()).toBe(0);

      const buf = createAtlasFeatureBuffer(16);
      buf.count = 2;
      buf.version = 7;
      buf.ts0[0] = 0;
      buf.s[0] = 50;
      buf.u[0] = 0;
      buf.h[0] = 10;
      buf.sizeM[0] = 12;
      buf.ts0[1] = 0;
      buf.s[1] = 90;
      buf.u[1] = 0;
      buf.h[1] = 10;
      buf.sizeM[1] = 12;

      const first = scanCachedAtlasArrivals(buf, 0, 51, 0, 10, 100_000, MAX_ARRIVAL_ALTITUDE_M);
      expect(Array.from(first.indices.subarray(0, first.count))).toEqual([0]);
      expect(getAtlasWasmMemoryBytes()).toBe(65_536);
      expect(modSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(ATLAS_WASM_IDLE_MS - 1);
      expect(getAtlasWasmMemoryBytes()).toBe(65_536);

      // Touching resets idle deadline; 1 ms later does not dispose yet.
      scanCachedAtlasArrivals(buf, 0, 51, 0, 10, 100_000, MAX_ARRIVAL_ALTITUDE_M);
      vi.advanceTimersByTime(2);
      expect(getAtlasWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(ATLAS_WASM_IDLE_MS + 1);
      expect(getAtlasWasmMemoryBytes()).toBe(0);

      // Same buf.version must still resync cleanly into fresh zeroed linear memory without recompiling Module.
      const afterIdle = scanCachedAtlasArrivals(buf, 0, 51, 0, 10, 100_000, MAX_ARRIVAL_ALTITUDE_M);
      expect(Array.from(afterIdle.indices.subarray(0, afterIdle.count))).toEqual([0]);
      expect(getAtlasWasmMemoryBytes()).toBe(65_536);
      expect(modSpy).toHaveBeenCalledTimes(1);

      disposeAtlasWasmInstance();
      expect(getAtlasWasmMemoryBytes()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      modSpy.mockRestore();
      vi.useRealTimers();
      resetAtlasWasmRuntimeForTest();
    }
  });
});
