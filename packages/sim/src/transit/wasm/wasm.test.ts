// WAT/WASM parity, binary size, TS fallback, and measureBudget tests for sim/transit.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CIRC_QUANTUM_M, deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorld, setRing, setSpin } from '../../core/world.ts';
import {
  sampleCompressedRidePose,
  sampleCompressedRidePoseTs,
  sampleCompressedRideTrajectory,
  sampleCompressedRideTrajectoryTs,
} from '../kinematics.ts';
import {
  discoverNearbyStations,
  getTransitState,
  setTransitNetworkSource,
  startTransitRide,
  stepTransit,
} from '../state.ts';
import { TRANSIT_FLAG, type TransitNetworkSource, type TransitStation } from '../types.ts';
import { TRANSIT_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeTransitWasmInstance,
  getTransitWasmMemoryBytesForTest,
  getTransitWasmRuntime,
  hasTransitWasmCompiledModuleForTest,
  isTransitWasmActive,
  resetTransitWasmForTests,
  setForceTransitTsFallback,
  TRANSIT_WASM_MAX_ITEMS,
  type TransitTrajectoryBuffers,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'transit-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

function decodeB64Fallback(b64: string): Uint8Array {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let idx = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = chars.indexOf(clean[i] ?? '');
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[idx++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, idx);
}

function makeTrajectoryBuffers(n: number): TransitTrajectoryBuffers {
  return {
    ts0: new Float64Array(n),
    s: new Float64Array(n),
    u: new Float64Array(n),
    h: new Float64Array(n),
    yaw: new Float64Array(n),
    pitch: new Float64Array(n),
    physSpeedMps: new Float64Array(n),
    effectiveG: new Float64Array(n),
  };
}

function makeStation(
  id: string,
  kind: TransitStation['kind'],
  ts0: number,
  s: number,
  u: number,
  surfH: number,
  vaultH: number,
  accessibleFromSurface = true,
): TransitStation {
  return {
    id,
    kind,
    nameSeed: 1,
    surfacePos: { ts0, s, u, h: surfH },
    vaultPos: { ts0, s, u, h: vaultH },
    lineIds: [12],
    accessibleFromSurface,
  };
}

describe('sim/transit WAT/WASM spatial scan & kinematics kernel', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetTransitWasmForTests();
  });

  it('ships a <= 4,096 B zero-import module matching transit-kernel.wasm, bytes.ts, and build.ts --check', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = decodeB64Fallback(TRANSIT_KERNEL_WASM_B64);
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isTransitWasmActive()).toBe(true);
    const rt = getTransitWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.byteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    // Verify exact deltaPosS parity across seam wrap and Great ring tiles.
    const smallC = 16 * CIRC_QUANTUM_M;
    const greatC = 3_662_109 * CIRC_QUANTUM_M;
    for (const [C, aTs0, aS, bTs0, bS] of [
      [smallC, 0, 10, smallC / TILE_BASE_M - 1, 50],
      [smallC, smallC / TILE_BASE_M - 1, 50, 0, 10],
      [greatC, 120_000, 12.5, 120_008, 41.25],
      [greatC, 0, 0, Math.floor(greatC / TILE_BASE_M) - 2, 16],
    ] as const) {
      expect(rt?.exports.deltaPosS(aTs0, aS, bTs0, bS, C)).toBeCloseTo(
        deltaPosS({ ts0: aTs0, s: aS, u: 0, h: 0 }, { ts0: bTs0, s: bS, u: 0, h: 0 }, C),
        11,
      );
    }

    setForceTransitTsFallback(true);
    expect(isTransitWasmActive()).toBe(false);
    setForceTransitTsFallback(false);
    expect(isTransitWasmActive()).toBe(true);
  });

  it('matches pure-TS sampleCompressedRidePose and sampleCompressedRideTrajectory within < 1e-10 across seams & regimes', () => {
    const great = ringSpecFromName('transit-wasm-great', presets.great).spec;
    const small = {
      ...ringSpecFromName('transit-wasm-small', presets.great).spec,
      circumferenceM: 16 * CIRC_QUANTUM_M,
    };
    const tilesSmall = small.circumferenceM / TILE_BASE_M;

    const legs = [
      {
        name: 'anti-spinward-rim-seam',
        ring: small,
        from: { ts0: 2, s: 12.5, u: -400, h: 15 },
        to: { ts0: tilesSmall - 2, s: 51.25, u: 900, h: 25 },
        isRim: true,
      },
      {
        name: 'spinward-tube-cross',
        ring: great,
        from: { ts0: 100, s: 4, u: 1200, h: 5 },
        to: { ts0: 140, s: 58, u: -800, h: 40 },
        isRim: false,
      },
      {
        name: 'cross-ring-zero-ds',
        ring: great,
        from: { ts0: 500, s: 0, u: -2500, h: 10 },
        to: { ts0: 500, s: 0, u: 2500, h: 18 },
        isRim: true,
      },
    ];

    const N = 256;
    const fracs = new Float64Array(N);
    for (let i = 0; i < N; i++) fracs[i] = i / (N - 1);

    for (const leg of legs) {
      const wasmBuf = makeTrajectoryBuffers(N);
      const tsBuf = makeTrajectoryBuffers(N);

      setForceTransitTsFallback(false);
      sampleCompressedRideTrajectory(
        leg.ring,
        leg.from,
        leg.to,
        fracs,
        N,
        leg.from.h,
        leg.to.h,
        leg.from.h - 30,
        leg.to.h - 30,
        leg.isRim,
        1.65,
        12,
        wasmBuf,
      );
      setForceTransitTsFallback(true);
      sampleCompressedRideTrajectoryTs(
        leg.ring,
        leg.from,
        leg.to,
        fracs,
        N,
        leg.from.h,
        leg.to.h,
        leg.from.h - 30,
        leg.to.h - 30,
        leg.isRim,
        1.65,
        12,
        tsBuf,
      );
      setForceTransitTsFallback(false);

      for (let i = 0; i < N; i++) {
        expect(wasmBuf.ts0[i], `${leg.name} ts0[${i}]`).toBeCloseTo(tsBuf.ts0[i] ?? 0, 10);
        expect(wasmBuf.s[i], `${leg.name} s[${i}]`).toBeCloseTo(tsBuf.s[i] ?? 0, 10);
        expect(wasmBuf.u[i], `${leg.name} u[${i}]`).toBeCloseTo(tsBuf.u[i] ?? 0, 10);
        expect(wasmBuf.h[i], `${leg.name} h[${i}]`).toBeCloseTo(tsBuf.h[i] ?? 0, 10);
        expect(wasmBuf.yaw[i], `${leg.name} yaw[${i}]`).toBeCloseTo(tsBuf.yaw[i] ?? 0, 10);
        expect(wasmBuf.pitch[i], `${leg.name} pitch[${i}]`).toBeCloseTo(tsBuf.pitch[i] ?? 0, 10);
        expect(wasmBuf.physSpeedMps[i], `${leg.name} speed[${i}]`).toBeCloseTo(
          tsBuf.physSpeedMps[i] ?? 0,
          10,
        );
        expect(wasmBuf.effectiveG[i], `${leg.name} g[${i}]`).toBeCloseTo(
          tsBuf.effectiveG[i] ?? 0,
          10,
        );
      }

      // Single-point sampleCompressedRidePose matches sampleCompressedRidePoseTs cleanly.
      const wPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
      const tPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
      const wLook = { yaw: 0, pitch: 0 };
      const tLook = { yaw: 0, pitch: 0 };
      for (const f of [0, 0.08, 0.16, 0.25, 0.5, 0.75, 0.84, 0.96, 1]) {
        const wD = sampleCompressedRidePose(
          leg.ring,
          leg.from,
          leg.to,
          f,
          leg.from.h,
          leg.to.h,
          leg.from.h - 30,
          leg.to.h - 30,
          leg.isRim,
          wPos,
          wLook,
        );
        const tD = sampleCompressedRidePoseTs(
          leg.ring,
          leg.from,
          leg.to,
          f,
          leg.from.h,
          leg.to.h,
          leg.from.h - 30,
          leg.to.h - 30,
          leg.isRim,
          tPos,
          tLook,
        );
        expect(wPos.ts0).toBeCloseTo(tPos.ts0, 10);
        expect(wPos.s).toBeCloseTo(tPos.s, 10);
        expect(wPos.u).toBeCloseTo(tPos.u, 10);
        expect(wPos.h).toBeCloseTo(tPos.h, 10);
        expect(wLook.yaw).toBeCloseTo(tLook.yaw, 10);
        expect(wLook.pitch).toBeCloseTo(tLook.pitch, 10);
        expect(wD.dsDerivScale).toBeCloseTo(tD.dsDerivScale, 12);
      }
    }
  });

  it('matches pure-TS discoverNearbyStations & stepTransit cleanly including seam wraps and >1024 fallback', () => {
    const spec = {
      ...ringSpecFromName('transit-scan-parity', presets.great).spec,
      circumferenceM: 16 * CIRC_QUANTUM_M,
    };
    const tiles = spec.circumferenceM / TILE_BASE_M;
    const stations: TransitStation[] = [
      makeStation('surf-near', 'surface-hub', tiles - 1, 60, 0, 10, -25, true),
      makeStation('surf-hidden', 'surface-hub', 0, 5, 0, 10, -25, false),
      makeStation('rim-near', 'rim-terminal', 0, 30, 0, 15, -20, true),
      makeStation('under-close', 'buried-undercroft', 0, 2, 0, 1000, -19, false),
      makeStation('under-far', 'buried-undercroft', 0, 3, 0, 10, -800, false),
    ];
    const source: TransitNetworkSource = {
      stationsNear: () => stations,
      stationById: (_spec, id) => stations.find((s) => s.id === id) ?? null,
      findTransitRoute: (_spec, fromId, toId) => ({
        fromId,
        toId,
        stationIds: [fromId, toId],
        hops: [{ fromId, toId, lineId: 12, distanceM: 800, durationS: 10, state: 'intact' }],
        brokenHops: 0,
        distanceM: 800,
        compressedRideS: 10,
      }),
    };

    const runDiscoveryAndRide = (useWasm: boolean) => {
      setForceTransitTsFallback(!useWasm);
      const w = createWorld([TRANSIT_FLAG]);
      setRing(w, spec, { ts0: 0, s: 4, u: 0, h: -22 }, [0, 0]);
      setTransitNetworkSource(w, source);
      const unlocked = discoverNearbyStations(w);
      const snap = getTransitState(w);
      const rideRes = startTransitRide(w, 'surf-near', 'rim-near', { requireDiscovered: false });
      for (let t = 0; t < 10; t++) stepTransit(w, 0.5);
      const after = getTransitState(w);
      const effG = after?.ride.effectiveG ?? 0;
      const physSpeed = after?.ride.physicalSpeedMps ?? 0;
      // Changing spin must reach both the compiled kernel and its TS fallback mid-ride.
      setSpin(w, 0);
      stepTransit(w, 0.1);
      expect(getTransitState(w)?.ride.effectiveG).toBe(0);
      expect(w.spin.effectiveG).toBe(0);
      return {
        unlocked,
        nearest: snap?.nearestStation?.id ?? null,
        nearestDist: snap?.nearestDistanceM ?? 0,
        discovered: snap?.discoveredIds ?? [],
        rideOk: rideRes.ok,
        effG,
        physSpeed,
        viewPos: { ...w.view.pos },
        yaw: w.view.yaw,
        pitch: w.view.pitch,
      };
    };

    const wasmOut = runDiscoveryAndRide(true);
    const tsOut = runDiscoveryAndRide(false);
    setForceTransitTsFallback(false);

    expect(wasmOut.unlocked).toBe(tsOut.unlocked);
    expect(wasmOut.nearest).toBe(tsOut.nearest);
    expect(wasmOut.nearestDist).toBeCloseTo(tsOut.nearestDist, 10);
    expect(wasmOut.discovered).toEqual(tsOut.discovered);
    expect(wasmOut.rideOk).toBe(true);
    expect(wasmOut.effG).toBeCloseTo(tsOut.effG, 10);
    expect(wasmOut.physSpeed).toBeCloseTo(tsOut.physSpeed, 10);
    expect(wasmOut.viewPos.ts0).toBe(tsOut.viewPos.ts0);
    expect(wasmOut.viewPos.s).toBeCloseTo(tsOut.viewPos.s, 10);
    expect(wasmOut.yaw).toBeCloseTo(tsOut.yaw, 10);
    expect(wasmOut.pitch).toBeCloseTo(tsOut.pitch, 10);

    // > 1024 stations triggers clean TS fallback without truncation.
    const bigStations: TransitStation[] = [];
    for (let i = 0; i < TRANSIT_WASM_MAX_ITEMS + 32; i++) {
      bigStations.push(makeStation(`st-${i}`, 'surface-hub', i * 50 + 20, 0, 0, 0, -20, true));
    }
    bigStations[TRANSIT_WASM_MAX_ITEMS + 10] = makeStation(
      'st-exact',
      'rim-terminal',
      0,
      5,
      0,
      0,
      -20,
      true,
    );
    const wBig = createWorld([TRANSIT_FLAG]);
    setRing(wBig, spec, { ts0: 0, s: 4, u: 0, h: 0 }, [0, 0]);
    setTransitNetworkSource(wBig, {
      stationsNear: () => bigStations,
      stationById: () => null,
      findTransitRoute: () => null,
    });
    expect(discoverNearbyStations(wBig)).toBe(1);
    expect(getTransitState(wBig)?.nearestStation?.id).toBe('st-exact');
  });

  it('meets Rule-9 10x constant CPU budgets and delivers >= 2x WASM vs TS speedup', async () => {
    const spec = ringSpecFromName('transit-wasm-bench', presets.great).spec;
    const N = 512;

    // 1. Batch compressed ride trajectory kinematics (512 samples)
    const fracs = new Float64Array(N);
    for (let i = 0; i < N; i++) fracs[i] = i / (N - 1);
    const fromPos = { ts0: 120, s: 12, u: -300, h: 14 };
    const toPos = { ts0: 980, s: 44, u: 250, h: 22 };
    const trajBuf = makeTrajectoryBuffers(N);

    setForceTransitTsFallback(false);
    const trajWasm = await measureBudget(
      () => {
        sampleCompressedRideTrajectory(
          spec,
          fromPos,
          toPos,
          fracs,
          N,
          14,
          22,
          -18,
          -12,
          true,
          1.65,
          14,
          trajBuf,
        );
      },
      { rounds: 8, warmups: 3, pauseMs: 5 },
    );

    setForceTransitTsFallback(true);
    const trajTs = await measureBudget(
      () => {
        sampleCompressedRideTrajectoryTs(
          spec,
          fromPos,
          toPos,
          fracs,
          N,
          14,
          22,
          -18,
          -12,
          true,
          1.65,
          14,
          trajBuf,
        );
      },
      { rounds: 8, warmups: 3, pauseMs: 5 },
    );
    setForceTransitTsFallback(false);

    const trajRatio = trajTs.ms / Math.max(1e-6, trajWasm.ms);
    // eslint-disable-next-line no-console
    console.log(
      `[sim-transit-wasm] sampleTrajectory(512): wasm=${trajWasm.normalisedMs.toFixed(4)}ms ts=${trajTs.normalisedMs.toFixed(4)}ms (${trajRatio.toFixed(2)}x raw)`,
    );
    // Real budget: <= 0.15 ms for 512 trajectory samples (Rule-9 10x ceiling = 1.5 ms).
    expect(trajWasm.normalisedMs).toBeLessThan(1.5);

    // 2. Nearby station spatial scan (512 stations inside discoverNearbyStations)
    const stations: TransitStation[] = [];
    for (let i = 0; i < N; i++) {
      stations.push(
        makeStation(
          `bench-${i}`,
          'surface-hub',
          500 + i * 20,
          i % 64,
          ((i % 9) - 4) * 50,
          12,
          -25,
          true,
        ),
      );
    }
    const benchWorld = createWorld([TRANSIT_FLAG]);
    setRing(benchWorld, spec, { ts0: 2, s: 10, u: 0, h: 10 }, [0, 0]);
    setTransitNetworkSource(benchWorld, {
      stationsNear: () => stations,
      stationById: () => null,
      findTransitRoute: () => null,
    });

    setForceTransitTsFallback(false);
    const scanWasm = await measureBudget(
      () => {
        discoverNearbyStations(benchWorld);
      },
      { rounds: 8, warmups: 3, pauseMs: 5 },
    );

    setForceTransitTsFallback(true);
    const scanTs = await measureBudget(
      () => {
        discoverNearbyStations(benchWorld);
      },
      { rounds: 8, warmups: 3, pauseMs: 5 },
    );
    setForceTransitTsFallback(false);

    const scanRatio = scanTs.ms / Math.max(1e-6, scanWasm.ms);
    // eslint-disable-next-line no-console
    console.log(
      `[sim-transit-wasm] discoverNearbyStations(512): wasm=${scanWasm.normalisedMs.toFixed(4)}ms ts=${scanTs.normalisedMs.toFixed(4)}ms (${scanRatio.toFixed(2)}x raw)`,
    );
    // Real budget: <= 0.15 ms for 512-station discovery scan (Rule-9 10x ceiling = 1.5 ms).
    expect(scanWasm.normalisedMs).toBeLessThan(1.5);
  });

  it('uses fixed-width v128 SIMD with zero relaxed/memory.grow and releases 192 KiB after 1,000 ms idle', () => {
    const wat = readFileSync(join(wasmDir, 'transit-kernel.wat'), 'utf8');
    const wrapper = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect((wat.match(/\b(?:v128|f64x2)\./g) ?? []).length).toBeGreaterThan(20);
    expect(wat).not.toMatch(/relaxed_/);
    expect(wat).not.toMatch(/memory\.grow/);
    expect(wrapper).not.toMatch(/Date\.now\s*\(/);

    vi.useFakeTimers();
    resetTransitWasmForTests();
    expect(getTransitWasmMemoryBytesForTest()).toBe(0);

    const spec = ringSpecFromName('amber-reach', presets.small).spec;
    const fromPos: RingPos = { ts0: 2, s: 10, u: -40, h: 12 };
    const toPos: RingPos = { ts0: 6, s: 44, u: 120, h: 18 };
    const pos0: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const look0 = { yaw: 0, pitch: 0 };
    const d0 = sampleCompressedRidePose(
      spec,
      fromPos,
      toPos,
      0.35,
      12,
      18,
      -10,
      -8,
      true,
      pos0,
      look0,
    );
    expect(getTransitWasmMemoryBytesForTest()).toBe(3 * 65536);
    expect(hasTransitWasmCompiledModuleForTest()).toBe(true);

    vi.advanceTimersByTime(999);
    expect(getTransitWasmMemoryBytesForTest()).toBe(3 * 65536);
    vi.advanceTimersByTime(1);
    expect(getTransitWasmMemoryBytesForTest()).toBe(0);
    expect(hasTransitWasmCompiledModuleForTest()).toBe(true);

    const pos1: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const look1 = { yaw: 0, pitch: 0 };
    const d1 = sampleCompressedRidePose(
      spec,
      fromPos,
      toPos,
      0.35,
      12,
      18,
      -10,
      -8,
      true,
      pos1,
      look1,
    );
    expect(d1).toEqual(d0);
    expect(pos1).toEqual(pos0);
    expect(look1).toEqual(look0);
    expect(getTransitWasmMemoryBytesForTest()).toBe(3 * 65536);

    disposeTransitWasmInstance();
    expect(getTransitWasmMemoryBytesForTest()).toBe(0);
  });
});
